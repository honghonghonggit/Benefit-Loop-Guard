import type { Analysis } from '../src/analyze.ts';
import { expand, rewardPerTx } from '../src/catalog.ts';
import type { Catalog, Scenario, Step, Tx } from '../src/types.ts';

/** 화면에 그리는 한 바퀴: 결제, 받은 것, 현금으로 바꾼 것, 혜택 */
export interface Lap {
  pay: number;
  payWith: string;
  got: { asset: string; amount: number };
  sold: { how: string; amount: number };
  gifts: { names: string[]; amount: number };
  back: number;
}

export type Values = Map<string, number>;

const short = (s: string) => s.replace(/\(.*?\)/g, '').trim();

/** 자산 1단위가 현금 얼마가 되는지. 실제 거래가 있으면 실제로 바꾼 비율을, 없으면 가장 유리한 길을 쓴다. */
export function cashValues(c: Catalog, plan: Tx[]): Values {
  const steps = new Map(c.steps.map((s) => [s.id, s]));
  const used = new Map<string, { step: Step; units: number; times: number }[]>();
  for (const t of plan) {
    const step = steps.get(t.step)!;
    if (step.from === c.cash) continue;
    const list = used.get(step.from) ?? [];
    const same = list.find((x) => x.step === step);
    if (same) [same.units, same.times] = [same.units + t.units, same.times + 1];
    else list.push({ step, units: t.units, times: 1 });
    used.set(step.from, list);
  }
  const value = (asset: string, seen: string[]): number => {
    if (asset === c.cash) return 1;
    if (seen.includes(asset)) return 0;
    const out = (x: { step: Step; units: number; times: number }) => (x.units * x.step.outLot - x.times * (x.step.feePerTx ?? 0)) * value(x.step.to, [...seen, asset]);
    const real = used.get(asset);
    if (real) return real.reduce((s, x) => s + out(x), 0) / real.reduce((s, x) => s + x.units * x.step.inLot, 0);
    return Math.max(0, ...c.steps.filter((s) => s.from === asset).map((step) => out({ step, units: step.maxUnits, times: 1 }) / (step.maxUnits * step.inLot)));
  };
  return new Map(c.assets.map((a) => [a.id, value(a.id, [])]));
}

/** 가장 자주 한 구매로 한 바퀴를 만든다. 실제 거래가 없으면 한 바퀴에 가장 덜 손해인 구매를 쓴다. */
export function typical(c: Catalog, s: Scenario, plan: Tx[], v: Values): Tx | null {
  const buys = plan.filter((t) => c.steps.find((x) => x.id === t.step)!.from === c.cash);
  if (buys.length) {
    const key = (t: Tx) => [t.step, t.instrument, t.units, ...t.claims].join('/');
    const count = new Map<string, number>();
    for (const t of buys) count.set(key(t), (count.get(key(t)) ?? 0) + 1);
    return buys.reduce((a, b) => (count.get(key(b))! > count.get(key(a))! ? b : a));
  }
  let best: { tx: Tx; gain: number } | null = null;
  for (const a of expand(c, s)) {
    if (a.step.from !== c.cash || a.step.to === c.cash) continue;
    for (const units of new Set([a.minUnits, a.step.maxUnits])) {
      const tx: Tx = { day: 0, step: a.step.id, instrument: a.instrument?.id ?? null, units, claims: [] };
      const l = lap(c, s, tx, v);
      const gain = (l.back - l.pay) / l.pay;
      if (!best || gain > best.gain) best = { tx, gain };
    }
  }
  return best?.tx ?? null;
}

/** 이 구매를 지금 규칙으로 한 번 하면 얼마가 돌아오는지. 전월 실적은 채웠다고 본다. */
export function lap(c: Catalog, s: Scenario, tx: Tx, v: Values): Lap {
  const a = expand(c, s).find((x) => x.step.id === tx.step && (x.instrument?.id ?? null) === tx.instrument)!;
  const pay = tx.units * a.step.inLot;
  const amount = tx.units * a.step.outLot - (a.step.feePerTx ?? 0);
  const all = a.benefits.map((b) => ({ b, worth: rewardPerTx(b, pay) * v.get(b.payAsset)! })).filter((x) => x.worth > 0).sort((x, y) => y.worth - x.worth);
  const groups = new Set<string>();
  const taken = all.filter(({ b }) => {
    if (!b.stackGroup) return true;
    if (groups.has(b.stackGroup)) return false;
    groups.add(b.stackGroup);
    return true;
  });
  const names: string[] = [];
  for (let at = a.step.to, hop = 0; at !== c.cash && hop < 4; hop++) {
    const next = c.steps.filter((x) => x.from === at).sort((x, y) => (y.outLot / y.inLot) * v.get(y.to)! - (x.outLot / x.inLot) * v.get(x.to)!)[0];
    if (!next) break;
    names.push(short(next.name));
    at = next.to;
  }
  const sold = Math.floor(amount * v.get(a.step.to)! + 1e-6);
  const gifts = taken.reduce((sum, x) => sum + Math.round(x.worth), 0);
  return {
    pay, payWith: a.instrument?.name ?? '현금', got: { asset: short(c.assets.find((x) => x.id === a.step.to)!.name), amount },
    sold: { how: names.join(' → '), amount: sold }, gifts: { names: taken.map((x) => short(x.b.name)), amount: gifts }, back: sold + gifts,
  };
}

/** 날짜별로 그날까지 번 돈. 아직 안 바꾼 상품권과 포인트는 나중에 실제로 바꾼 값으로 친다. */
export function earned(c: Catalog, s: Scenario, a: Analysis, v: Values): number[] {
  const out = new Array<number>(s.days).fill(0);
  for (const e of a.result.entries) out[e.day] += e.amount * v.get(e.asset)!;
  for (let d = 1; d < s.days; d++) out[d] += out[d - 1];
  // 남은 자투리 때문에 몇 원 다를 수 있어 마지막 거래 뒤는 장부의 값을 그대로 쓰고 그 값을 넘기지 않는다.
  const last = Math.max(0, ...a.plan.map((t) => t.day));
  return out.map((x, d) => (d >= last ? a.lower : Math.min(a.lower, Math.round(x))));
}
