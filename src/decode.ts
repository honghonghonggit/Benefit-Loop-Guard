import type { Action } from './catalog.ts';
import type { Model } from './model.ts';
import { Simulator } from './simulate.ts';
import type { SimResult } from './simulate.ts';
import { DAYS_PER_MONTH } from './types.ts';
import type { Catalog, Scenario, Tx } from './types.ts';

/** 한 거래에 넣을 만한 수량: 최소·최대, 혜택 조건을 막 넘는 지점, 거래당 한도에 닿는 지점, 잔돈이 가장 큰 지점 */
export function breakpoints(a: Action): number[] {
  const { inLot, maxUnits } = a.step;
  const points = new Set([a.minUnits, maxUnits]);
  for (const b of a.benefits) {
    const atMin = Math.max(a.minUnits, Math.ceil((b.minAmount ?? 0) / inLot));
    points.add(atMin);
    if (b.perTxCap !== undefined && b.reward.kind === 'rate' && b.reward.bp > 0) points.add(Math.ceil((b.perTxCap * 10000) / b.reward.bp / inLot));
    if (b.reward.kind === 'remainder') {
      let best = atMin;
      // 나머지는 modulus/inLot 주기로 반복되므로 한 주기만 보면 된다.
      for (let u = atMin; u <= Math.min(maxUnits, atMin + b.reward.modulus); u++) {
        if ((u * inLot) % b.reward.modulus > (best * inLot) % b.reward.modulus) best = u;
      }
      points.add(best);
    }
  }
  return [...points].filter((u) => u >= a.minUnits && u <= maxUnits).sort((x, y) => x - y);
}

/** 붙일 수 있는 혜택 중 가장 큰 것부터 고른다. */
export function bestClaims(sim: Simulator, a: Action, units: number, allowed?: Set<string>): { ids: string[]; value: number } {
  const amount = units * a.step.inLot;
  const options = a.benefits
    .filter((b) => !allowed || allowed.has(b.id))
    .map((b) => ({ b, value: sim.claimable(a, b.id, amount) }))
    .filter((x) => x.value > 0)
    .sort((x, y) => y.value - x.value);
  const groups = new Set<string>();
  const ids: string[] = [];
  let value = 0;
  for (const { b, value: v } of options) {
    if (b.stackGroup) {
      if (groups.has(b.stackGroup)) continue;
      groups.add(b.stackGroup);
    }
    ids.push(b.id);
    value += v;
  }
  return { ids, value };
}

interface Order {
  action: Action;
  units: number;
}

export interface Style {
  /** 구매 수량을 이만큼 줄인다. 상한식은 현금을 끝까지 쓰므로 그대로 옮기면 카드 대금 날에 몇 원이 모자라 전체가 실패한다. */
  scale: number;
  /** 거래 크기를 혜택 조건 지점에 맞출지 */
  snap: boolean;
  /** 남은 상품권과 포인트를 매일 끝까지 넘길지 */
  sweep: boolean;
  /** 돈이 모자란 구매를 버리지 않고 되는 만큼 산 뒤 다음 날로 넘길지 */
  retry: boolean;
}

export interface Decoded {
  plan: Tx[];
  result: SimResult;
}

const SCALES = [1, 0.98, 0.95, 0.9, 0.8, 0.65, 0.5];

/** 솔버의 하루 합계를 실제 거래 목록으로 나눈다. 여러 방법으로 나눠 실행해 보고 실제 이익이 가장 큰 것을 쓴다. */
export function decode(catalog: Catalog, scenario: Scenario, model: Model, value: ArrayLike<number>): Decoded {
  let best: Decoded = { plan: [], result: new Simulator(catalog, scenario).finish() };
  const flags = [true, false];
  for (const snap of flags) for (const sweep of flags) for (const retry of flags) {
    let misses = 0;
    for (const scale of SCALES) {
      const attempt = run(catalog, scenario, model, value, { scale, snap, sweep, retry });
      if (attempt.result.ok && attempt.result.profit > best.result.profit) best = attempt;
      else if (attempt.result.ok && ++misses === 2) break;
    }
  }
  return best;
}

/** 소수로 나온 거래 횟수를 날짜를 넘겨 모았다가 1이 되면 거래 하나로 만든다. */
class Rounder {
  private left = new Map<string, number>();
  take(key: string, amount: number): number {
    const total = (this.left.get(key) ?? 0) + amount;
    const whole = Math.floor(total + 1e-6);
    this.left.set(key, total - whole);
    return whole;
  }
}

function run(catalog: Catalog, scenario: Scenario, model: Model, value: ArrayLike<number>, style: Style): Decoded {
  const sim = new Simulator(catalog, scenario);
  const plan: Tx[] = [];
  const rounder = new Rounder();
  const at = (j: number) => Math.max(0, value[j] ?? 0);
  const exits = exitOrder(catalog, model, at);

  const goals = spendGoals(model, at);

  const push = (a: Action, units: number) => {
    const tx: Tx = { day: sim.day, step: a.step.id, instrument: a.instrument?.id ?? null, units, claims: bestClaims(sim, a, units).ids };
    if (!sim.execute(tx)) plan.push(tx);
  };

  let carry: Order[] = [];
  for (let day = 0; day < scenario.days; day++) {
    if (sim.advanceTo(day)) break;
    let pending = carry;
    for (const action of model.actions) {
      const v = model.day[day].get(action.key)!;
      const scale = action.step.from === catalog.cash ? style.scale : 1;
      const units = at(v.units) * scale;
      const tx = at(v.tx) * scale;
      if (units < 1e-6) continue;
      const main = [...v.claims.entries()].map(([id, c]) => ({ id, reward: at(c.reward), tx: at(c.tx) * scale, units: at(c.units) * scale })).sort((x, y) => y.reward - x.reward)[0];
      if (main && main.reward > 1e-6 && main.tx > 1e-6) {
        const size = main.units / main.tx;
        for (let k = rounder.take(`${action.key}/${main.id}`, main.tx); k > 0; k--) pending.push({ action, units: fit(action, size, style.snap) });
        const restTx = tx - main.tx;
        const rest = units - main.units;
        if (rest > 1e-6 && restTx > 1e-6) for (let k = rounder.take(action.key, restTx); k > 0; k--) pending.push({ action, units: fit(action, rest / restTx, false) });
      } else {
        const whole = rounder.take(`${action.key}/units`, units);
        const n = Math.max(1, Math.ceil(whole / action.step.maxUnits), Math.round(tx));
        for (let k = 0, left = whole; k < n && left >= action.minUnits; k++) {
          const size = Math.min(action.step.maxUnits, Math.max(action.minUnits, Math.ceil(left / (n - k))));
          pending.push({ action, units: Math.min(size, left) });
          left -= size;
        }
      }
    }
    // 하루 안에서는 앞 단계가 끝나야 뒤 단계를 할 수 있으므로 더 진행되지 않을 때까지 돈다.
    for (let moved = true; moved && pending.length; ) {
      moved = false;
      const next: Order[] = [];
      for (const o of pending) {
        if (sim.maxUnitsNow(o.action) >= o.units) {
          push(o.action, o.units);
          moved = true;
        } else next.push(o);
      }
      pending = next;
    }
    for (const goal of goals) topUp(sim, goal, day, push);
    carry = [];
    for (const o of pending) {
      const buying = o.action.step.from === catalog.cash;
      if (buying && !style.retry) continue;
      const u = Math.min(o.units, sim.maxUnitsNow(o.action));
      if (u >= o.action.minUnits) push(o.action, u);
      if (o.units - Math.max(0, u) >= o.action.minUnits) carry.push({ action: o.action, units: o.units - Math.max(0, u) });
    }
    if (style.sweep) sweep(sim, exits, push);
    if (style.sweep) carry = carry.filter((o) => o.action.step.from === catalog.cash);
  }
  return { plan, result: sim.finish() };
}

interface Goal {
  instrument: string;
  amount: number;
  month: number;
  /** 상한 해가 실적을 다 채우는 날. 이날부터 모자란 만큼 더 산다. */
  from: number;
  via: Action[];
}

/**
 * 상한 해는 실적 기준을 1원도 남기지 않고 딱 맞춘다. 묶음 단위로 내림하면 몇 천 원 차이로 실적을 놓쳐
 * 다음 달 혜택 전부가 사라지므로, 기준을 채우려던 달에는 모자란 만큼 한 번 더 산다.
 */
function spendGoals(model: Model, at: (j: number) => number): Goal[] {
  return model.tiers.filter((t) => at(t.index) > 0.5).map((t) => {
    const own = model.actions.filter((a) => a.countsAsSpend && a.instrument!.id === t.instrument);
    const total = new Map(own.map((a) => [a, 0]));
    const start = (t.month - 1) * DAYS_PER_MONTH;
    let sum = 0;
    let from = start + DAYS_PER_MONTH - 1;
    for (let d = start; d < start + DAYS_PER_MONTH; d++) {
      for (const a of own) {
        const amount = at(model.day[d].get(a.key)!.units) * a.step.inLot;
        total.set(a, total.get(a)! + amount);
        sum += amount;
      }
      if (sum >= t.amount * 0.999) {
        from = d;
        break;
      }
    }
    return { instrument: t.instrument, amount: t.amount, month: t.month - 1, from, via: own.filter((a) => total.get(a)! > 0).sort((x, y) => total.get(y)! - total.get(x)!) };
  });
}

function topUp(sim: Simulator, goal: Goal, day: number, push: (a: Action, units: number) => void): void {
  if (day < goal.from || sim.month !== goal.month) return;
  for (const a of goal.via) {
    for (let k = 0; k < a.maxTxPerDay; k++) {
      const short = goal.amount - sim.used(`spend/${goal.instrument}/${goal.month}`);
      if (short <= 0) return;
      const units = Math.min(sim.maxUnitsNow(a), Math.max(a.minUnits, Math.ceil(short / a.step.inLot)));
      if (units < a.minUnits) break;
      push(a, units);
    }
  }
}

function fit(a: Action, size: number, snap: boolean): number {
  let u = Math.min(a.step.maxUnits, Math.max(a.minUnits, Math.round(size)));
  if (snap) {
    const near = breakpoints(a).reduce((x, y) => (Math.abs(y - size) < Math.abs(x - size) ? y : x));
    if (Math.abs(near - size) <= Math.max(2, size * 0.1)) u = near;
  }
  return u;
}

/** 자산마다 상한 해가 가장 많이 쓴 출구부터 늘어놓는다. */
function exitOrder(catalog: Catalog, model: Model, at: (j: number) => number): Action[] {
  const used = new Map<Action, number>();
  for (const a of model.actions) {
    if (a.step.from === catalog.cash) continue;
    const total = model.day.reduce((sum, d) => sum + at(d.get(a.key)!.units), 0) * a.step.inLot;
    if (total > 1e-6) used.set(a, total);
  }
  return [...used.entries()].sort((x, y) => y[1] - x[1]).map(([a]) => a);
}

function sweep(sim: Simulator, exits: Action[], push: (a: Action, units: number) => void): void {
  for (let round = 0; round < 4; round++) {
    for (const a of exits) {
      const u = sim.maxUnitsNow(a);
      // 고정 수수료가 있으면 조금씩 자주 넘길수록 손해라서 수수료가 1% 아래가 될 때까지 모은다.
      if (u >= a.minUnits && u * a.step.outLot >= (a.step.feePerTx ?? 0) * 100) push(a, u);
    }
  }
}
