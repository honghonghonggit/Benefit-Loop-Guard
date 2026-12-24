import { bestClaims, breakpoints } from './decode.ts';
import type { Decoded } from './decode.ts';
import type { Action } from './catalog.ts';
import type { Model } from './model.ts';
import { rng } from './rng.ts';
import type { Rng } from './rng.ts';
import { Simulator } from './simulate.ts';
import type { Catalog, Scenario, Tx } from './types.ts';

/** 현금으로 사는 일 한 묶음: from일부터 to일까지 하루 perDay번, 한 번에 units만큼 */
interface Block {
  action: Action;
  units: number;
  perDay: number;
  from: number;
  to: number;
}

/** 산 것을 현금으로 되돌리는 방식 */
interface Policy {
  /** 자산마다 어느 출구를 먼저 쓸지 */
  exits: Map<string, Action[]>;
  /** 고정 수수료의 몇 배가 모이면 출금할지 */
  patience: number;
}

interface Plan {
  blocks: Block[];
  policy: Policy;
}

/**
 * 상한 해에서 옮긴 계획을 조금씩 바꿔 가며 실제 장부에서 더 버는 쪽으로 고친다.
 * 상한 해는 수수료와 묶음을 평균으로 다뤄서, 그대로 옮기면 이익이 작은 고리는 끝수에 묻혀 사라진다.
 * 난수 시드와 시도 횟수를 고정해서 컴퓨터 속도와 상관없이 같은 결과가 나온다.
 */
export function improve(catalog: Catalog, scenario: Scenario, model: Model, starts: Decoded[], hint: ArrayLike<number>, tries: number, upper: number): Decoded {
  const r = rng(20261224);
  const cash = catalog.cash;
  const buys = model.actions.filter((a) => a.step.from === cash && a.step.to !== cash);
  const exits = new Map<string, Action[]>();
  for (const a of model.actions) if (a.step.from !== cash) exits.set(a.step.from, [...(exits.get(a.step.from) ?? []), a]);
  let best: Decoded = { plan: [], result: new Simulator(catalog, scenario).finish() };
  for (const s of starts) if (s.result.profit > best.result.profit) best = s;
  if (!buys.length) return best;

  // 상한 해가 많이 쓴 구매일수록 자주 시도한다. 전혀 안 쓴 구매도 조금은 본다.
  const weight = buys.map((a) => 0.05 + Math.min(1, model.day.reduce((s, d) => s + (hint[d.get(a.key)!.tx] ?? 0), 0) / 5));
  const total = weight.reduce((s, w) => s + w, 0);
  const pickBuy = (): Action => {
    let x = r.next() * total;
    return buys[Math.max(0, weight.findIndex((w) => (x -= w) <= 0))];
  };
  const points = new Map(buys.map((a) => [a, breakpoints(a)]));
  const last = scenario.days - 1;
  const fresh = (): Block => {
    const action = pickBuy();
    const from = r.chance(0.5) ? r.int(0, last) : r.pick([0, monthStart(r, scenario)]);
    return { action, units: r.pick(points.get(action)!), perDay: r.int(1, action.maxTxPerDay), from, to: r.chance(0.4) ? from : r.int(from, last) };
  };

  const evaluate = ({ blocks, policy }: Plan): Decoded => {
    const sim = new Simulator(catalog, scenario);
    const plan: Tx[] = [];
    const act = (a: Action, units: number): boolean => {
      const tx: Tx = { day: sim.day, step: a.step.id, instrument: a.instrument?.id ?? null, units, claims: bestClaims(sim, a, units).ids };
      if (sim.execute(tx)) return false;
      plan.push(tx);
      return true;
    };
    for (let day = 0; day <= last; day++) {
      if (sim.advanceTo(day)) break;
      // 산 것을 바로 되돌려 같은 날 다시 살 수 있으므로 두 바퀴 돈다.
      for (let lap = 0; lap < 2; lap++) {
        for (const b of blocks) {
          if (day < b.from || day > b.to) continue;
          for (let k = lap ? sim.used(`tx/${b.action.step.id}/${day}`) : 0; k < b.perDay; k++) {
            const u = Math.min(b.units, sim.maxUnitsNow(b.action));
            if (u < b.action.minUnits || (u < b.units && u * 2 < b.units) || !act(b.action, u)) break;
          }
        }
        for (let hop = 0; hop < 3; hop++) {
          for (const list of policy.exits.values()) for (const a of list) {
            for (let k = 0; k < a.maxTxPerDay; k++) {
              const u = sim.maxUnitsNow(a);
              const fee = a.step.feePerTx ?? 0;
              if (u < a.minUnits || u * a.step.outLot <= fee) break;
              // 기간이 끝날 때는 조금 남은 것도 턴다.
              if (u * a.step.outLot < fee * policy.patience && day < last - 1) break;
              if (!act(a, u)) break;
            }
          }
        }
      }
    }
    return { plan, result: sim.finish() };
  };

  const seeds: Plan[] = starts.filter((s) => s.plan.length).map((s) => ({ blocks: toBlocks(s.plan, model.actions, cash), policy: { exits: order(exits, s.plan), patience: 50 } }));
  const base: Policy = { exits, patience: 50 };
  const rounds = Math.max(4, seeds.length + 2);
  for (let round = 0; round < rounds; round++) {
    let now: Plan = seeds[round] ?? { blocks: [fresh()], policy: { exits: shuffle(r, base.exits), patience: r.pick([10, 50, 200]) } };
    let value = profit(evaluate(now));
    for (let k = 0; k < tries / rounds; k++) {
      if (best.result.profit >= upper * 0.995) return best;
      const next: Plan = { blocks: now.blocks.map((b) => ({ ...b })), policy: now.policy };
      for (let edits = r.chance(0.3) ? 2 : 1; edits > 0; edits--) mutate(next);
      const d = evaluate(next);
      const v = profit(d);
      if (v > best.result.profit) best = d;
      if (v >= value) [now, value] = [next, v];
    }
  }
  return best;

  function mutate(p: Plan): void {
    const { blocks } = p;
    const w = r.int(0, Math.max(0, blocks.length - 1));
    const b = blocks[w];
    const move = r.next();
    if (!b || (move < 0.22 && blocks.length < 40)) blocks.push(fresh());
    else if (move < 0.32) blocks.splice(w, 1);
    else if (move < 0.45) b.units = r.chance(0.7) ? r.pick(points.get(b.action)!) : r.int(b.action.minUnits, b.action.step.maxUnits);
    else if (move < 0.55) b.perDay = r.int(1, b.action.maxTxPerDay);
    else if (move < 0.68) b.from = r.chance(0.5) ? r.int(0, b.to) : Math.max(0, Math.min(b.to, b.from + r.int(-3, 3)));
    else if (move < 0.8) b.to = r.chance(0.5) ? r.int(b.from, last) : Math.max(b.from, Math.min(last, b.to + r.int(-3, 3)));
    else if (move < 0.88) {
      const shift = Math.max(-b.from, Math.min(last - b.to, r.int(-10, 10)));
      b.from += shift;
      b.to += shift;
    } else if (move < 0.93) blocks.unshift(...blocks.splice(w, 1));
    else if (move < 0.97) p.policy = { ...p.policy, exits: shuffle(r, p.policy.exits) };
    else p.policy = { ...p.policy, patience: r.pick([1, 10, 30, 50, 100, 300, 1000]) };
  }
}

const profit = (d: Decoded): number => (d.result.ok ? d.result.profit : -Infinity);

function monthStart(r: Rng, scenario: Scenario): number {
  const length = scenario.monthDays ?? 30;
  return length * r.int(0, Math.max(0, Math.ceil(scenario.days / length) - 1));
}

function shuffle(r: Rng, exits: Map<string, Action[]>): Map<string, Action[]> {
  return new Map([...exits].map(([k, list]) => [k, list.map((a) => ({ a, w: r.next() })).sort((x, y) => x.w - y.w).map((x) => x.a)]));
}

/** 이 계획에서 많이 쓴 출구가 앞에 오게 한다. */
function order(exits: Map<string, Action[]>, plan: Tx[]): Map<string, Action[]> {
  const used = new Map<string, number>();
  for (const t of plan) used.set(t.step, (used.get(t.step) ?? 0) + t.units);
  return new Map([...exits].map(([k, list]) => [k, [...list].sort((a, b) => (used.get(b.step.id) ?? 0) - (used.get(a.step.id) ?? 0))]));
}

/** 거래 목록을 묶음으로 줄인다. 같은 행동, 같은 수량이 날마다 같은 횟수로 이어지면 하나로 합친다. */
function toBlocks(plan: Tx[], actions: Action[], cash: string): Block[] {
  const find = (t: Tx) => actions.find((a) => a.step.id === t.step && (a.instrument?.id ?? null) === t.instrument)!;
  const daily = new Map<string, Block>();
  for (const t of plan) {
    const action = find(t);
    if (action.step.from !== cash) continue;
    const key = `${t.day}/${action.key}/${t.units}`;
    const b = daily.get(key);
    if (b) b.perDay++;
    else daily.set(key, { action, units: t.units, perDay: 1, from: t.day, to: t.day });
  }
  const out: Block[] = [];
  for (const b of daily.values()) {
    const prev = out.find((o) => o.action === b.action && o.units === b.units && o.perDay === b.perDay && o.to === b.from - 1);
    if (prev) prev.to = b.to;
    else out.push(b);
  }
  return out;
}
