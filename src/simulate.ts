import { actionKey, expand, rewardPerTx, validate } from './catalog.ts';
import type { Action } from './catalog.ts';
import { monthLength } from './types.ts';
import type { Catalog, Scenario, Tx } from './types.ts';

export interface Entry {
  day: number;
  /** 실제로 들어오거나 나가는 날 */
  settleDay: number;
  asset: string;
  amount: number;
  /** 이 돈의 상대방 회사 */
  party: string;
  rule: string;
  tx: number;
}

export interface SimResult {
  ok: boolean;
  error?: string;
  /** 최종 현금(확정된 미래 입금과 청구 포함)에서 시작 자본을 뺀 값 */
  profit: number;
  entries: Entry[];
  balances: Record<string, number>;
  /** 회사별 손익(액면가 기준). 양수면 회사가 번 돈 */
  parties: Record<string, number>;
}

/**
 * 규칙을 1원 단위로 그대로 실행하는 장부. 탐지 엔진이 무엇을 주장하든 여기서 실제로 돈이 남아야 인정한다.
 * 최적화 모델과 코드를 일부러 따로 쓴다. 같은 코드를 쓰면 모델이 틀렸을 때 검산도 같이 틀린다.
 */
export class Simulator {
  readonly actions: Map<string, Action>;
  readonly entries: Entry[] = [];
  day = 0;
  private catalog: Catalog;
  private scenario: Scenario;
  private balance = new Map<string, number>();
  private due = new Map<number, { asset: string; amount: number }[]>();
  // 한도 계산은 수백만 번 불린다. 날짜와 달을 글자열 열쇠에 넣지 않고, 날이나 달이 바뀔 때 비운다.
  private today = new Map<string, number>();
  private thisMonth = { units: new Map<string, number>(), count: new Map<string, number>(), reward: new Map<string, number>(), group: new Map<string, number>() };
  /** 카드별 [지난달 실적, 이번 달 실적] */
  private spend = new Map<string, [number, number]>();
  /** 카드별 날짜별 결제액 */
  private paid = new Map<string, number[]>();
  private groupCap: Map<string, number>;
  private txCount = 0;

  constructor(catalog: Catalog, scenario: Scenario) {
    validate(catalog);
    this.catalog = catalog;
    this.scenario = scenario;
    this.actions = new Map(expand(catalog, scenario).map((a) => [a.key, a]));
    for (const a of catalog.assets) this.balance.set(a.id, 0);
    this.balance.set(catalog.cash, scenario.capital);
    this.groupCap = new Map((catalog.capGroups ?? []).map((g) => [g.id, g.monthlyCap]));
    for (const i of catalog.instruments) {
      this.spend.set(i.id, [scenario.priorSpend?.[i.id] ?? 0, 0]);
      this.paid.set(i.id, []);
    }
  }

  /** 여러 갈래를 시험할 때 쓰는 복사본. 거래 내역은 빼고 잔액과 한도만 복사한다. */
  fork(): Simulator {
    const f: Simulator = Object.create(Simulator.prototype);
    Object.assign(f, this, {
      entries: [], balance: new Map(this.balance), today: new Map(this.today),
      thisMonth: { units: new Map(this.thisMonth.units), count: new Map(this.thisMonth.count), reward: new Map(this.thisMonth.reward), group: new Map(this.thisMonth.group) },
      spend: new Map([...this.spend].map(([k, v]) => [k, [...v]])), paid: new Map([...this.paid].map(([k, v]) => [k, [...v]])),
      due: new Map([...this.due].map(([d, list]) => [d, [...list]])),
    });
    return f;
  }

  /** 앞으로의 결과가 같은 상태는 같은 글자열이 된다. */
  stateKey(): string {
    const due = [...this.due].filter(([d]) => d >= this.day).sort((a, b) => a[0] - b[0]).map(([d, l]) => `${d}:${l.map((x) => `${x.asset}${x.amount}`).sort().join('+')}`);
    const flat = (m: Map<string, number>) => [...m].filter(([, v]) => v !== 0).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join(',');
    const { units, count, reward, group } = this.thisMonth;
    const cards = [...this.spend].map(([k, v]) => `${k}=${v}/${this.outstanding(k)}`);
    return [this.day, ...this.balance.values(), ...due, flat(this.today), flat(units), flat(count), flat(reward), flat(group), ...cards].join('|');
  }

  holding(asset: string): number {
    return this.balance.get(asset) ?? 0;
  }

  /** 이 단계를 오늘 몇 번 했는지 */
  timesToday(step: string): number {
    return this.today.get(step) ?? 0;
  }

  /** 이번 달(0) 또는 지난달(-1)의 실적. 평소 쓰는 금액 포함 */
  spent(instrument: string, when: 0 | -1): number {
    return this.spend.get(instrument)![when + 1] + (this.scenario.everydaySpend?.[instrument] ?? 0);
  }

  get month(): number {
    return Math.floor(this.day / monthLength(this.scenario));
  }

  private post(delay: number, asset: string, amount: number, party: string, rule: string): void {
    if (amount === 0) return;
    const settleDay = this.day + delay;
    this.entries.push({ day: this.day, settleDay, asset, amount, party, rule, tx: this.txCount });
    if (delay === 0) this.balance.set(asset, this.holding(asset) + amount);
    else {
      const list = this.due.get(settleDay);
      if (list) list.push({ asset, amount });
      else this.due.set(settleDay, [{ asset, amount }]);
    }
  }

  /** 하루를 넘긴다. 입금이 먼저, 카드 대금은 하루가 끝날 때 빠진다. */
  advanceTo(day: number): string | null {
    while (this.day < day) {
      const err = this.closeDay();
      if (err) return err;
      this.day++;
      this.today.clear();
      if (this.day % monthLength(this.scenario) === 0) {
        for (const m of Object.values(this.thisMonth)) m.clear();
        for (const v of this.spend.values()) [v[0], v[1]] = [v[1], 0];
      }
      for (const d of this.due.get(this.day) ?? []) if (d.amount > 0) this.balance.set(d.asset, this.holding(d.asset) + d.amount);
    }
    return null;
  }

  private closeDay(): string | null {
    for (const d of this.due.get(this.day) ?? []) if (d.amount < 0) this.balance.set(d.asset, this.holding(d.asset) + d.amount);
    const cash = this.holding(this.catalog.cash);
    return cash < 0 ? `${this.day}일째 카드 대금 ${-cash}원이 부족합니다` : null;
  }

  /** 오늘 이 행동으로 한 거래에 넣을 수 있는 최대 묶음 수 */
  maxUnitsNow(a: Action): number {
    const { step, instrument } = a;
    if (this.timesToday(step.id) >= a.maxTxPerDay) return 0;
    let u = step.maxUnits;
    if (step.maxUnitsPerMonth !== undefined) u = Math.min(u, step.maxUnitsPerMonth - (this.thisMonth.units.get(step.id) ?? 0));
    if (instrument?.creditLimit !== undefined) u = Math.min(u, Math.floor((instrument.creditLimit - this.outstanding(instrument.id)) / step.inLot));
    if (!instrument?.floatDays) u = Math.min(u, Math.floor(this.holding(step.from) / step.inLot));
    return u < a.minUnits ? 0 : u;
  }

  private outstanding(instrument: string): number {
    const float = this.catalog.instruments.find((i) => i.id === instrument)?.floatDays ?? 0;
    const paid = this.paid.get(instrument)!;
    let sum = 0;
    for (let d = Math.max(0, this.day - Math.max(float, 1) + 1); d <= this.day; d++) sum += paid[d] ?? 0;
    return sum;
  }

  /** 지금 이 거래에서 이 혜택으로 실제로 받을 수 있는 금액 */
  claimable(a: Action, benefitId: string, amount: number): number {
    const b = a.benefits.find((x) => x.id === benefitId);
    if (!b) return 0;
    if (b.requiresSpend && this.spent(b.requiresSpend.instrument, -1) < b.requiresSpend.amount) return 0;
    if (b.monthlyCount !== undefined && (this.thisMonth.count.get(b.id) ?? 0) >= b.monthlyCount) return 0;
    const left = b.monthlyCap === undefined ? Infinity : b.monthlyCap - (this.thisMonth.reward.get(b.id) ?? 0);
    return Math.min(rewardPerTx(b, amount), left, b.capGroup ? this.groupLeft(b.capGroup) : Infinity);
  }

  /** 통합 한도에서 이번 달에 남은 금액 */
  groupLeft(id: string): number {
    return this.groupCap.get(id)! - (this.thisMonth.group.get(id) ?? 0);
  }

  execute(tx: Tx): string | null {
    const a = this.actions.get(actionKey(tx.step, tx.instrument));
    if (!a) return `없는 행동 ${tx.step}`;
    if (tx.day < this.day) return '지난 날짜의 거래입니다';
    if (tx.day >= this.scenario.days) return '분석 기간이 끝난 뒤의 거래입니다';
    const err = this.advanceTo(tx.day);
    if (err) return err;
    const { step, instrument } = a;
    if (!Number.isSafeInteger(tx.units) || tx.units < a.minUnits) return `${step.id}: 최소 수량 미만`;
    if (tx.units > this.maxUnitsNow(a)) return `${step.id}: 한도나 잔액을 넘습니다`;
    const amount = tx.units * step.inLot;
    const groups = new Set<string>();
    const rewards: [string, number][] = [];
    const shared = new Map<string, number>();
    for (const id of new Set(tx.claims)) {
      const b = a.benefits.find((x) => x.id === id);
      if (!b) return `${id}: 이 거래에 붙지 않는 혜택입니다`;
      if (b.stackGroup) {
        if (groups.has(b.stackGroup)) return `${id}: 중복 적용할 수 없습니다`;
        groups.add(b.stackGroup);
      }
      let r = this.claimable(a, id, amount);
      if (b.capGroup) {
        // 한 거래에서 같은 통합 한도를 쓰는 혜택이 둘 이상이면 먼저 적힌 혜택부터 한도를 쓴다.
        r = Math.min(r, this.groupLeft(b.capGroup) - (shared.get(b.capGroup) ?? 0));
        shared.set(b.capGroup, (shared.get(b.capGroup) ?? 0) + r);
      }
      if (r > 0) rewards.push([id, r]);
    }
    const add = (m: Map<string, number>, key: string, v: number) => m.set(key, (m.get(key) ?? 0) + v);
    const party = step.operator;
    this.post(instrument?.floatDays ?? 0, step.from, -amount, party, step.id);
    this.post(step.delayDays ?? 0, step.to, tx.units * step.outLot - (step.feePerTx ?? 0), party, step.id);
    add(this.today, step.id, 1);
    add(this.thisMonth.units, step.id, tx.units);
    if (instrument) {
      const paid = this.paid.get(instrument.id)!;
      paid[this.day] = (paid[this.day] ?? 0) + amount;
      if (a.countsAsSpend) this.spend.get(instrument.id)![1] += amount;
    }
    for (const [id, r] of rewards) {
      const b = a.benefits.find((x) => x.id === id)!;
      this.post(b.delayDays ?? 0, b.payAsset, r, b.funder, b.id);
      add(this.thisMonth.count, id, 1);
      add(this.thisMonth.reward, id, r);
      if (b.capGroup) add(this.thisMonth.group, b.capGroup, r);
    }
    this.txCount++;
    return null;
  }

  finish(): SimResult {
    let error = this.advanceTo(this.scenario.days - 1) ?? this.closeDay() ?? undefined;
    let cash = this.holding(this.catalog.cash);
    for (const [day, list] of this.due) {
      if (day < this.scenario.days) continue;
      for (const d of list) if (d.asset === this.catalog.cash) cash += d.amount;
    }
    if (!error && cash < 0) error = '마지막에 갚지 못한 카드 대금이 남습니다';
    const face = new Map(this.catalog.assets.map((x) => [x.id, x.face ?? 1]));
    const parties: Record<string, number> = {};
    for (const e of this.entries) parties[e.party] = (parties[e.party] ?? 0) - e.amount * face.get(e.asset)!;
    return {
      ok: !error,
      error,
      profit: cash - this.scenario.capital,
      entries: this.entries,
      balances: Object.fromEntries(this.balance),
      parties,
    };
  }
}

export function replay(catalog: Catalog, scenario: Scenario, plan: Tx[]): SimResult {
  const sim = new Simulator(catalog, scenario);
  for (const tx of plan) {
    const err = sim.execute(tx);
    if (err) return { ...sim.finish(), ok: false, error: err };
  }
  return sim.finish();
}
