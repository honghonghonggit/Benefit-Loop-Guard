import { bestClaims, breakpoints } from '../src/decode.ts';
import type { Model } from '../src/model.ts';
import { Simulator } from '../src/simulate.ts';
import type { SimResult } from '../src/simulate.ts';
import { monthLength } from '../src/types.ts';
import type { Catalog, Scenario, Tx } from '../src/types.ts';
import type { Rng } from '../bench/generate.ts';

/** 규칙을 어기지 않는 거래를 아무렇게나 골라 만든 계획 */
export function randomPlan(catalog: Catalog, scenario: Scenario, r: Rng, density = 0.5): { plan: Tx[]; result: SimResult } {
  const sim = new Simulator(catalog, scenario);
  const actions = [...sim.actions.values()];
  const plan: Tx[] = [];
  for (let day = 0; day < scenario.days; day++) {
    if (sim.advanceTo(day)) break;
    for (let k = 0; k < 12; k++) {
      if (!r.chance(density)) continue;
      const a = r.pick(actions);
      const room = sim.maxUnitsNow(a);
      if (room < a.minUnits) continue;
      const units = Math.min(room, r.chance(0.5) ? r.pick(breakpoints(a)) : r.int(a.minUnits, room));
      const claims = bestClaims(sim, a, units).ids.filter(() => r.chance(0.9));
      const tx = { day, step: a.step.id, instrument: a.instrument?.id ?? null, units, claims };
      if (!sim.execute(tx)) plan.push(tx);
    }
  }
  return { plan, result: sim.finish() };
}

/** 장부에서 실제로 일어난 일을 모델 변수 값으로 옮긴다. */
export function embed(model: Model, catalog: Catalog, scenario: Scenario, plan: Tx[], result: SimResult): number[] {
  const x = new Array<number>(model.names.length).fill(0);
  const spend = new Map<string, number>();
  for (const [id, v] of Object.entries(scenario.priorSpend ?? {})) spend.set(`${id}/-1`, v);
  plan.forEach((tx, i) => {
    const a = model.actions.find((q) => q.step.id === tx.step && (q.instrument?.id ?? null) === tx.instrument)!;
    const v = model.day[tx.day].get(a.key)!;
    x[v.units] += tx.units;
    x[v.tx] += 1;
    if (a.countsAsSpend) {
      const key = `${a.instrument!.id}/${Math.floor(tx.day / monthLength(scenario))}`;
      spend.set(key, (spend.get(key) ?? 0) + tx.units * a.step.inLot);
    }
    for (const e of result.entries) {
      const c = e.tx === i ? v.claims.get(e.rule) : undefined;
      if (!c) continue;
      x[c.reward] += e.amount;
      x[c.tx] += 1;
      x[c.units] += tx.units;
    }
  });
  for (const t of model.tiers) x[t.index] = (spend.get(`${t.instrument}/${t.month - 1}`) ?? 0) + (scenario.everydaySpend?.[t.instrument] ?? 0) >= t.amount ? 1 : 0;
  for (const [asset, rows] of model.balanceRows) {
    rows.forEach((row, day) => {
      const settled = result.entries.filter((e) => e.asset === asset && e.settleDay <= day).reduce((s, e) => s + e.amount, 0);
      x[model.rows[row].idx[0]] = settled + (asset === catalog.cash ? scenario.capital : 0);
    });
  }
  x[model.final] = scenario.capital + result.profit;
  return x;
}

export function violations(model: Model, x: number[]): string[] {
  const out: string[] = [];
  model.rows.forEach((r, i) => {
    const v = r.idx.reduce((s, j, k) => s + r.coef[k] * x[j], 0);
    if (r.eq ? v !== r.b : v > r.b) out.push(`행 ${i}: ${v} ${r.eq ? '≠' : '>'} ${r.b} (${r.idx.slice(0, 4).map((j) => model.names[j]).join(', ')})`);
  });
  x.forEach((v, j) => {
    if (v < model.lower[j] || v > model.upper[j]) out.push(`${model.names[j]} = ${v}, 상한 ${model.upper[j]}`);
  });
  return out;
}
