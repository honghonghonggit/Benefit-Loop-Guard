import { decode } from './decode.ts';
import type { Decoded } from './decode.ts';
import { improve } from './improve.ts';
import { countLeaves, leafBound, narrow, toDuals, verify } from './certificate.ts';
import type { Bounds, Proof } from './certificate.ts';
import { buildModel } from './model.ts';
import type { Model } from './model.ts';
import { replay } from './simulate.ts';
import type { SimResult } from './simulate.ts';
import { solve } from './solver.ts';
import type { Catalog, Scenario, Tx } from './types.ts';

export type Verdict = 'loop' | 'safe' | 'undecided';

export interface Analysis {
  verdict: Verdict;
  /** 시뮬레이터에서 실제로 남긴 이익 */
  lower: number;
  /** 정수 검산을 통과한 이익 상한 */
  upper: number;
  plan: Tx[];
  result: SimResult;
  proof: Proof;
  stats: { variables: number; rows: number; solves: number; leaves: number; ms: number };
}

export interface Options {
  /** 이 금액까지는 의도한 혜택으로 보고 넘어간다. */
  allowance?: number;
  /** 상한만 필요할 때 쓴다. 수정안 탐색에서 여러 번 부르기 때문이다. */
  boundOnly?: boolean;
  mipSeconds?: number;
  proofSeconds?: number;
  /** 찾은 계획을 고쳐 보는 횟수 */
  tries?: number;
  maxLeaves?: number;
}

export async function analyze(catalog: Catalog, scenario: Scenario, opts: Options = {}): Promise<Analysis> {
  const started = performance.now();
  const allowance = opts.allowance ?? 0;
  const model = buildModel(catalog, scenario);
  let solves = 0;
  let plan: Tx[] = [];
  let result = replay(catalog, scenario, []);
  const starts: Decoded[] = [];
  const consider = (value: ArrayLike<number>) => {
    const d = decode(catalog, scenario, model, value);
    starts.push(d);
    if (d.result.ok && d.result.profit > result.profit) ({ plan, result } = d);
  };

  interface Node { bounds: Bounds; bound: number; value: Float64Array; proof: Proof }
  const relax = async (bounds: Bounds): Promise<Node> => {
    solves++;
    let best: Node | null = null;
    // 실적을 채울 수 없는 경우처럼 해가 없는 갈래는 어길 때마다 벌점을 매겨 푼다. 그 쌍대값이 "이 갈래에는 이익이 없다"는 증명이 된다.
    for (const elastic of [undefined, 100, 10000]) {
      const s = await solve(model, { integer: false, bounds, elastic });
      if (s.status !== 'optimal') continue;
      const duals = toDuals(model, s.dual);
      const bound = leafBound(model, duals, bounds);
      if (!best || bound < best.bound) best = { bounds, bound, value: s.value, proof: { duals } };
      if (!elastic || bound <= allowance) break;
    }
    return best ?? { bounds, bound: Infinity, value: new Float64Array(model.names.length), proof: { duals: [] } };
  };

  const root = await relax(new Map());
  const open = [root];
  const upperNow = () => Math.max(...open.map((n) => n.bound));
  if (root.bound > allowance && !opts.boundOnly) {
    consider(root.value);
    // 상한과 실제 이익이 2% 안으로 붙었으면 더 풀지 않는다.
    const seconds = opts.mipSeconds ?? 3;
    if (seconds > 0 && result.profit < root.bound * 0.98) {
      solves++;
      const s = await solve(model, { integer: true, timeLimit: seconds, off: unusedActions(model, root.value) });
      if (s.status !== 'failed') consider(s.value);
    }
    if (result.profit < root.bound * 0.98) {
      const d = improve(catalog, scenario, model, starts, root.value, opts.tries ?? 12000, root.bound);
      if (d.result.profit > result.profit) ({ plan, result } = d);
    }
  }
  const tiers = new Set(model.tiers.map((t) => t.index));
  const maxLeaves = opts.maxLeaves ?? (opts.boundOnly ? 16 : 2000);
  const deadline = performance.now() + (opts.proofSeconds ?? 5) * 1000;
  while (open.length < maxLeaves && performance.now() < deadline) {
    const top = open.reduce((a, b) => (b.bound > a.bound ? b : a));
    if (top.bound <= Math.max(allowance, result.profit)) break;
    // 고리를 이미 찾았으면 실적 조건만 나눠 상한을 다듬는다. 못 찾았으면 안전을 증명할 때까지 모든 정수 조건을 나눈다.
    const j = pickSplit(model, top.value, result.profit > allowance ? tiers : null, tiers);
    if (j < 0) break;
    const at = Math.floor(top.value[j] + 1e-9);
    const low = await relax(narrow(model, top.bounds, j, 'low', at));
    const high = await relax(narrow(model, top.bounds, j, 'high', at));
    // 자식의 증명을 부모 자리에 끼워 넣는다.
    Object.assign(top.proof, { split: j, at, low: low.proof, high: high.proof });
    delete (top.proof as { duals?: unknown }).duals;
    open.splice(open.indexOf(top), 1, low, high);
    if (!opts.boundOnly) for (const n of [high, low]) if (n.bound > result.profit) consider(n.value);
  }

  const upper = open.length === 1 ? upperNow() : verify(model, root.proof);
  const lower = result.profit;
  return {
    verdict: lower > allowance ? 'loop' : upper <= allowance ? 'safe' : 'undecided',
    lower,
    upper,
    plan,
    result,
    proof: root.proof,
    stats: { variables: model.names.length, rows: model.rows.length, solves, leaves: countLeaves(root.proof), ms: Math.round(performance.now() - started) },
  };
}

/** 소수로 나온 정수 변수 중 나눌 것을 고른다. 전월 실적이 먼저, 그다음은 0.5에 가까운 거래 횟수. */
function pickSplit(model: Model, value: Float64Array, only: Set<number> | null, first: Set<number>): number {
  const rank = (j: number) => (model.names[j].startsWith('units/') ? 1 : 0);
  let best = -1;
  let score = 1e-6;
  for (let j = 0; j < model.names.length; j++) {
    if (!model.branch[j] || (only && !only.has(j))) continue;
    const f = value[j] - Math.floor(value[j]);
    const s = Math.min(f, 1 - f) + (Math.min(f, 1 - f) > 1e-6 ? first.has(j) ? 2 : rank(j) : 0);
    if (s > score) [best, score] = [j, s];
  }
  return best;
}

/** 상한 해가 한 번도 쓰지 않은 행동은 정수 탐색에서 뺀다. 이익이 줄 수는 있어도 상한에는 영향이 없다. */
function unusedActions(model: Model, value: Float64Array): number[] {
  const off: number[] = [];
  for (const a of model.actions) {
    const vars = model.day.map((d) => d.get(a.key)!);
    if (vars.every((v) => value[v.units] < 1e-6)) for (const v of vars) off.push(v.units, v.tx);
  }
  return off;
}

/**
 * 월 한도가 있는 혜택과 단계를 모두 뺀 뒤에도 고리가 남는지 본다.
 * 남으면 오래 돌릴수록 손실이 계속 커지고, 안 남으면 한 사람당 손실은 한 달 한도 안에서 멈춘다.
 */
export async function growsForever(catalog: Catalog, scenario: Scenario): Promise<boolean> {
  const open: Catalog = {
    ...catalog,
    steps: catalog.steps.filter((s) => s.maxUnitsPerMonth === undefined),
    benefits: catalog.benefits.filter((b) => b.monthlyCap === undefined && b.monthlyCount === undefined),
  };
  const kept = new Set(open.steps.map((s) => s.id));
  if (open.benefits.some((b) => b.match.steps?.some((s) => !kept.has(s)))) {
    open.benefits = open.benefits.map((b) => (b.match.steps ? { ...b, match: { ...b.match, steps: b.match.steps.filter((s) => kept.has(s)) } } : b));
  }
  return (await analyze(open, scenario, { mipSeconds: 1, proofSeconds: 1 })).verdict === 'loop';
}
