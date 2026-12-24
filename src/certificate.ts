import type { Model } from './model.ts';

/**
 * 이익 상한 증명.
 * 각 제약에 곱할 수(쌍대값)를 정수로 저장한다. 검산은 BigInt 곱셈과 덧셈만 쓰므로 솔버를 믿을 필요가 없다.
 * 어떤 쌍대값을 넣어도 계산된 값은 올바른 상한이다. 나쁜 쌍대값은 상한을 느슨하게 만들 뿐 틀리게 만들지 못한다.
 */
export const SCALE_BITS = 50;
const SCALE = 2 ** SCALE_BITS;

/** 0이 아닌 쌍대값만. [행 번호, 값 × 2^50] */
export type Duals = [number, bigint][];

/**
 * 증명은 나무 모양이다. 갈림길에서는 정수 변수 하나를 "at 이하"와 "at+1 이상"으로 나눈다.
 * 정수라면 둘 중 하나에 반드시 속하므로 빠지는 경우가 없고, 잎마다 상한을 증명하면 전체가 증명된다.
 */
export type Proof = { duals: Duals } | { split: number; at: number; low: Proof; high: Proof };

/** 갈림길을 지나며 좁아진 변수 범위. [하한, 상한] */
export type Bounds = Map<number, [number, number]>;

export function narrow(model: Model, bounds: Bounds, j: number, side: 'low' | 'high', at: number): Bounds {
  const [lo, hi] = bounds.get(j) ?? [model.lower[j], model.upper[j]];
  return new Map(bounds).set(j, side === 'low' ? [lo, Math.min(hi, at)] : [Math.max(lo, at + 1), hi]);
}

export function toDuals(model: Model, dual: ArrayLike<number>): Duals {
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
  const duals: Duals = [];
  y.forEach((v, i) => v !== 0n && duals.push([i, v]));
  return duals;
}

function cashAsset(model: Model): string {
  const last = model.rows[model.finalRow].idx[1];
  for (const [asset, rows] of model.balanceRows) if (model.rows[rows[rows.length - 1]].idx[0] === last) return asset;
  throw new Error('현금 잔액 행을 찾지 못했습니다');
}

/** 잎 하나의 이익 상한(원, 내림). 증명하지 못하면 Infinity */
export function leafBound(model: Model, duals: Duals, bounds: Bounds = new Map()): number {
  const reduced: bigint[] = new Array(model.names.length).fill(0n);
  reduced[model.final] = 1n << BigInt(SCALE_BITS);
  let total = 0n;
  for (const [i, y] of duals) {
    const r = model.rows[i];
    if (!r || (!r.eq && y < 0n)) return Infinity;
    total += y * BigInt(r.b);
    for (let k = 0; k < r.idx.length; k++) reduced[r.idx[k]] -= y * BigInt(r.coef[k]);
  }
  for (const [lo, hi] of bounds.values()) if (lo > hi) return -Infinity;
  for (let j = 0; j < reduced.length; j++) {
    const rc = reduced[j];
    if (rc === 0n) continue;
    const [lo, hi] = bounds.get(j) ?? [model.lower[j], model.upper[j]];
    const worst = rc > 0n ? hi : lo;
    if (!Number.isFinite(worst)) return Infinity;
    total += rc * BigInt(worst);
  }
  // 실제 이익은 정수이므로 내림해도 상한이다.
  return Number(total >> BigInt(SCALE_BITS)) - model.capital;
}

/** 증명 나무 전체를 처음부터 다시 계산한 이익 상한 */
export function verify(model: Model, proof: Proof, bounds: Bounds = new Map()): number {
  if ('duals' in proof) return leafBound(model, proof.duals, bounds);
  const { split, at } = proof;
  if (!model.integer[split] || !Number.isSafeInteger(at)) return Infinity;
  return Math.max(
    verify(model, proof.low, narrow(model, bounds, split, 'low', at)),
    verify(model, proof.high, narrow(model, bounds, split, 'high', at)),
  );
}

export function countLeaves(proof: Proof): number {
  return 'duals' in proof ? 1 : countLeaves(proof.low) + countLeaves(proof.high);
}
