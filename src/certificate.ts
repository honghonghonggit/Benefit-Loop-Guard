import type { Model } from './model.ts';

/**
 * 이익 상한 증명.
 * 각 제약에 곱할 수(쌍대값)를 정수로 저장한다. 검산은 BigInt 곱셈과 덧셈만 쓰므로 솔버를 믿을 필요가 없다.
 * 어떤 쌍대값을 넣어도 계산된 값은 올바른 상한이다. 나쁜 쌍대값은 상한을 느슨하게 만들 뿐 틀리게 만들지 못한다.
 */
export const SCALE_BITS = 50;
const SCALE = 2 ** SCALE_BITS;

export interface Leaf {
  /** 전월 실적 달성 여부를 고정한 경우. 변수 번호와 값 */
  fixed: [number, 0 | 1][];
  /** 0이 아닌 쌍대값만. [행 번호, 값 × 2^50] */
  duals: [number, bigint][];
}

export function toLeaf(model: Model, dual: ArrayLike<number>, fixed: [number, 0 | 1][]): Leaf {
  const y = Array.from(dual, (v, i) => {
    const q = BigInt(Math.round(v * SCALE));
    return !model.rows[i].eq && q < 0n ? 0n : q;
  });
  // 잔액 변수에는 상한이 없어서 가격이 시간에 따라 오르면 상한이 무한대가 된다. 솔버 오차로 생긴 역전만 고친다.
  const one = 1n << BigInt(SCALE_BITS);
  if (y[model.finalRow] < one) y[model.finalRow] = one;
  for (const [asset, rows] of model.balanceRows) {
    let next = asset === cashAsset(model) ? y[model.finalRow] : 0n;
    for (let t = rows.length - 1; t >= 0; t--) {
      if (y[rows[t]] < next) y[rows[t]] = next;
      next = y[rows[t]];
    }
  }
  const duals: [number, bigint][] = [];
  y.forEach((v, i) => v !== 0n && duals.push([i, v]));
  return { fixed, duals };
}

function cashAsset(model: Model): string {
  const last = model.rows[model.finalRow].idx[1];
  for (const [asset, rows] of model.balanceRows) if (model.rows[rows[rows.length - 1]].idx[0] === last) return asset;
  throw new Error('현금 잔액 행을 찾지 못했습니다');
}

/** 잎 하나의 이익 상한(원, 내림). 상한을 증명하지 못하면 null */
export function leafBound(model: Model, leaf: Leaf): number | null {
  const reduced: bigint[] = new Array(model.names.length).fill(0n);
  reduced[model.final] = 1n << BigInt(SCALE_BITS);
  let total = 0n;
  for (const [i, y] of leaf.duals) {
    const r = model.rows[i];
    if (!r || (!r.eq && y < 0n)) return null;
    total += y * BigInt(r.b);
    for (let k = 0; k < r.idx.length; k++) reduced[r.idx[k]] -= y * BigInt(r.coef[k]);
  }
  const fixed = new Map(leaf.fixed);
  for (let j = 0; j < reduced.length; j++) {
    const rc = reduced[j];
    if (rc === 0n) continue;
    const at = fixed.get(j);
    if (at !== undefined) total += rc * BigInt(at);
    else if (rc > 0n) {
      if (!Number.isFinite(model.upper[j])) return null;
      total += rc * BigInt(model.upper[j]);
    }
  }
  // 실제 이익은 정수이므로 내림해도 상한이다.
  return Number(total >> BigInt(SCALE_BITS)) - model.capital;
}

/** 잎들이 전월 실적의 모든 경우를 빠짐없이 덮는지 확인한 뒤 가장 큰 상한을 돌려준다. */
export function verify(model: Model, leaves: Leaf[]): number | null {
  const tiers = new Set(model.tiers.map((t) => t.index));
  if (!covers(leaves.map((l) => l.fixed), tiers)) return null;
  let worst = -Infinity;
  for (const leaf of leaves) {
    const bound = leafBound(model, leaf);
    if (bound === null) return null;
    worst = Math.max(worst, bound);
  }
  return worst;
}

function covers(cases: [number, 0 | 1][][], tiers: Set<number>): boolean {
  if (cases.length === 0) return false;
  if (cases.some((c) => c.length === 0)) return true;
  const pivot = cases[0][0][0];
  if (!tiers.has(pivot)) return false;
  return ([0, 1] as const).every((side) => {
    const rest = cases
      .filter((c) => !c.some(([j, v]) => j === pivot && v !== side))
      .map((c) => c.filter(([j]) => j !== pivot));
    return covers(rest, tiers);
  });
}
