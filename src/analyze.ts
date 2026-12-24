import { decode } from './decode.ts';
import { leafBound, toLeaf, verify } from './certificate.ts';
import type { Leaf } from './certificate.ts';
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
  leaves: Leaf[];
  stats: { variables: number; rows: number; solves: number; ms: number };
}

export interface Options {
  /** 이 금액까지는 의도한 혜택으로 보고 넘어간다. */
  allowance?: number;
  /** 상한만 필요할 때 쓴다. 수정안 탐색에서 여러 번 부르기 때문이다. */
  boundOnly?: boolean;
  mipSeconds?: number;
  maxLeaves?: number;
}

export async function analyze(catalog: Catalog, scenario: Scenario, opts: Options = {}): Promise<Analysis> {
  const started = performance.now();
  const allowance = opts.allowance ?? 0;
  const model = buildModel(catalog, scenario);
  let solves = 0;
  let plan: Tx[] = [];
  let result = replay(catalog, scenario, []);
  const consider = (value: ArrayLike<number>) => {
    const d = decode(catalog, scenario, model, value);
    if (d.result.ok && d.result.profit > result.profit) ({ plan, result } = d);
  };

  type Node = { fixed: [number, 0 | 1][]; bound: number; leaf: Leaf; value: Float64Array };
  const relax = async (fixed: [number, 0 | 1][]): Promise<Node> => {
    solves++;
    let s = await solve(model, { integer: false, fixed });
    // 실적을 채울 수 없는 경우의 수는 해가 없다. 부족분에 벌점을 주고 풀면 그 쌍대값이 "이 경우는 이익이 없다"는 증명이 된다.
    if (s.status !== 'optimal') s = await solve(model, { integer: false, fixed, elastic: true });
    const leaf = toLeaf(model, s.dual, fixed);
    return { fixed, leaf, bound: leafBound(model, leaf) ?? Infinity, value: s.value };
  };

  const open: Node[] = [await relax([])];
  const upperNow = () => Math.max(...open.map((n) => n.bound));
  if (upperNow() > allowance && !opts.boundOnly) {
    consider(open[0].value);
    // 상한과 실제 이익이 2% 안으로 붙었으면 더 풀지 않는다.
    const seconds = opts.mipSeconds ?? 3;
    if (seconds > 0 && result.profit < upperNow() * 0.98) {
      solves++;
      const s = await solve(model, { integer: true, timeLimit: seconds, off: unusedActions(model, open[0].value) });
      if (s.status !== 'failed') consider(s.value);
    }
  }
  // 전월 실적을 반만 채우고 혜택도 반만 받는 가짜 해를 없애려고 달성/미달성을 나눠서 다시 증명한다.
  while (open.length < (opts.maxLeaves ?? 24)) {
    const top = open.reduce((a, b) => (b.bound > a.bound ? b : a));
    if (top.bound <= Math.max(allowance, result.profit)) break;
    const used = new Set(top.fixed.map(([j]) => j));
    const branch = model.tiers
      .filter((t) => !used.has(t.index))
      .map((t) => ({ t, frac: Math.min(top.value[t.index] ?? 0, 1 - (top.value[t.index] ?? 0)) }))
      .filter((x) => x.frac > 1e-6)
      .sort((a, b) => b.frac - a.frac)[0];
    if (!branch) break;
    open.splice(open.indexOf(top), 1);
    for (const side of [0, 1] as const) {
      const node = await relax([...top.fixed, [branch.t.index, side]]);
      open.push(node);
      if (!opts.boundOnly && node.bound > result.profit) consider(node.value);
    }
  }

  const leaves = open.map((n) => n.leaf);
  const upper = verify(model, leaves) ?? Infinity;
  const lower = result.profit;
  return {
    verdict: lower > allowance ? 'loop' : upper <= allowance ? 'safe' : 'undecided',
    lower,
    upper,
    plan,
    result,
    leaves,
    stats: { variables: model.names.length, rows: model.rows.length, solves, ms: Math.round(performance.now() - started) },
  };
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
