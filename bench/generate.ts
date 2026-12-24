import { expand, rewardPerTx } from '../src/catalog.ts';
import type { Action } from '../src/catalog.ts';
import { breakpoints, bestClaims } from '../src/decode.ts';
import { rng } from '../src/rng.ts';
import type { Rng } from '../src/rng.ts';
import { Simulator } from '../src/simulate.ts';
import type { Benefit, Catalog, Scenario, Step, Tx } from '../src/types.ts';

export { rng };
export type { Rng };

export interface Market {
  catalog: Catalog;
  scenario: Scenario;
  /** 자산별 숨은 가격(만분율). 이 가격으로는 어떤 거래도 이득이 아니다. */
  price: Record<string, number>;
}

/**
 * 이 거래가 숨은 가격 기준으로 이득인 수량이 하나라도 있는지 전부 세어 본다.
 * 모든 행동에서 이득이 없으면 어떤 순서로 섞어도 총 가치가 늘지 않으므로 고리가 없다는 증명이 된다.
 */
export function worstGain(a: Action, price: Record<string, number>): number {
  const { step } = a;
  let worst = -Infinity;
  for (let u = a.minUnits; u <= step.maxUnits; u++) {
    const amount = u * step.inLot;
    let gain = (u * step.outLot - (step.feePerTx ?? 0)) * price[step.to] - amount * price[step.from];
    const groups = new Map<string, number>();
    for (const b of a.benefits) {
      const v = rewardPerTx(b, amount) * price[b.payAsset];
      if (b.stackGroup) groups.set(b.stackGroup, Math.max(groups.get(b.stackGroup) ?? 0, v));
      else gain += v;
    }
    for (const v of groups.values()) gain += v;
    worst = Math.max(worst, gain);
  }
  return worst;
}

export function safeMarket(r: Rng, size: { gifts: number; points: number; cards: number }): Market {
  const assets = [{ id: 'KRW', name: '현금' }];
  const price: Record<string, number> = { KRW: 10000 };
  const gifts = Array.from({ length: size.gifts }, (_, i) => `gift${i + 1}`);
  const points = Array.from({ length: size.points }, (_, i) => `point${i + 1}`);
  for (const [i, id] of gifts.entries()) {
    assets.push({ id, name: `상품권 ${i + 1}` });
    price[id] = r.int(8800, 9900);
  }
  for (const [i, id] of points.entries()) {
    assets.push({ id, name: `포인트 ${i + 1}` });
    price[id] = r.int(9300, 9990);
  }
  const instruments = Array.from({ length: size.cards }, (_, i) => ({
    id: `card${i + 1}`,
    name: `카드 ${i + 1}`,
    issuer: `카드사 ${i + 1}`,
    floatDays: r.pick([0, 14, 20]),
    creditLimit: r.pick([1000000, 2000000, 3000000]),
    spendExcludeTags: r.chance(0.4) ? ['giftcard'] : [],
  }));
  const cards = instruments.map((i) => i.id);
  const steps: Step[] = [];
  // 받는 양은 숨은 가격에서 0~2% 손해가 나도록 정한다. 손해가 작을수록 겉보기에 고리처럼 보인다.
  const outOf = (inLot: number, from: string, to: string) => Math.floor((inLot * price[from] * (1 - r.next() * 0.02)) / price[to]);
  for (const [i, g] of gifts.entries()) {
    const inLot = r.pick([1000, 5000, 10000]);
    steps.push({
      id: `buy-${g}`, name: `상품권 ${i + 1} 구매`, operator: `몰 ${i + 1}`, from: 'KRW', to: g, inLot, outLot: outOf(inLot, 'KRW', g),
      maxUnits: Math.floor(r.pick([100000, 200000, 300000]) / inLot), maxTxPerDay: r.int(2, 5), tags: ['giftcard', `mall${i + 1}`],
      payWith: cards.filter(() => r.chance(0.8)).concat(cards[0]).filter((x, k, l) => l.indexOf(x) === k),
      ...(r.chance(0.4) ? { maxUnitsPerMonth: Math.floor(1000000 / inLot) } : {}),
    });
    const p = r.pick(points);
    steps.push({
      id: `convert-${g}-${p}`, name: `상품권 ${i + 1} 포인트 전환`, operator: `페이 ${points.indexOf(p) + 1}`, from: g, to: p, inLot: 1000,
      outLot: outOf(1000, g, p), maxUnits: 300, maxTxPerDay: 5, tags: ['convert'],
    });
    if (r.chance(0.4)) {
      steps.push({
        id: `resell-${g}`, name: `상품권 ${i + 1} 매입`, operator: '매입상', from: g, to: 'KRW', inLot: 10000, outLot: outOf(10000, g, 'KRW'),
        maxUnits: 50, maxTxPerDay: 3, delayDays: r.int(0, 2), tags: ['resell'],
      });
    }
  }
  for (const [i, p] of points.entries()) {
    const fee = r.pick([0, 300, 500, 1000]);
    steps.push({
      id: `withdraw-${p}`, name: `포인트 ${i + 1} 출금`, operator: `페이 ${i + 1}`, from: p, to: 'KRW', inLot: 100, outLot: outOf(100, p, 'KRW') + (r.chance(0.3) ? 0 : 0),
      minUnits: 20, maxUnits: 5000, maxTxPerDay: 2, delayDays: r.int(0, 3), feePerTx: fee, tags: ['withdraw'],
    });
    if (r.chance(0.5)) {
      const g = r.pick(gifts);
      steps.push({
        id: `swap-${p}-${g}`, name: `포인트 ${i + 1}로 상품권 구매`, operator: `몰 ${gifts.indexOf(g) + 1}`, from: p, to: g, inLot: 1000,
        outLot: outOf(1000, p, g), maxUnits: 200, maxTxPerDay: 3, tags: ['giftcard'],
      });
    }
  }
  const benefits: Benefit[] = [];
  const catalog: Catalog = { name: '합성 시장', cash: 'KRW', assets, instruments, steps, benefits };
  const scenario: Scenario = { capital: r.pick([300000, 1000000, 3000000]), days: 60 };
  // 카드마다 혜택을 붙이고, 숨은 가격에서 이득이 나면 조건을 더 세게 바꾼다.
  for (const [i, card] of cards.entries()) {
    for (let k = 0; k < r.int(1, 2); k++) {
      const b: Benefit = {
        id: `ben-${card}-${k}`, name: `카드 ${i + 1} 혜택 ${k + 1}`, funder: `카드사 ${i + 1}`, match: { instruments: [card] },
        reward: r.pick([{ kind: 'rate', bp: r.int(50, 1000) }, { kind: 'fixed', amount: r.pick([1000, 3000, 5000]) }]),
        payAsset: r.chance(0.5) ? 'KRW' : r.pick(points), minAmount: r.pick([0, 30000, 50000]), monthlyCap: r.pick([10000, 30000, 50000]),
        delayDays: r.pick([0, 3, 30]), ...(r.chance(0.5) ? { stackGroup: `g-${card}` } : {}),
        ...(r.chance(0.4) ? { requiresSpend: { instrument: card, amount: r.pick([300000, 500000]) } } : {}),
      };
      benefits.push(b);
      harden(catalog, scenario, price, r);
    }
  }
  for (const a of expand(catalog, scenario)) if (worstGain(a, price) > 0) throw new Error(`안전한 시장을 만들지 못했습니다: ${a.key}`);
  return { catalog, scenario, price };
}

function harden(catalog: Catalog, scenario: Scenario, price: Record<string, number>, r: Rng): void {
  const b = catalog.benefits[catalog.benefits.length - 1];
  const bad = () => expand(catalog, scenario).some((a) => a.benefits.includes(b) && worstGain(a, price) > 0);
  if (!bad()) return;
  const way = r.int(0, 2);
  // 실제로 쓰는 세 가지 방어: 상품권 제외, 거래당 한도, 도달할 수 없는 최소 금액(겉보기 혜택률은 그대로 남는다)
  if (way === 0) b.match.excludeTags = ['giftcard'];
  if (way === 1 && b.reward.kind === 'rate') for (let cap = 2000; cap > 0 && bad(); cap -= 100) b.perTxCap = cap;
  if (way === 2) b.minAmount = r.pick([350000, 500000]);
  if (bad()) b.match.excludeTags = ['giftcard'];
}

export const KINDS = ['rate', 'fixed', 'remainder', 'tier', 'cross', 'pair'] as const;
export type Kind = (typeof KINDS)[number];

export interface Planted extends Market {
  kind: Kind;
  added: string[];
  /** 심은 사람이 아는 방법으로 실제로 번 돈. 정답이 존재한다는 증거이지 최대 이익은 아니다. */
  known: number;
}

function cyclesFrom(catalog: Catalog, actions: Action[], maxLen: number): Action[][] {
  const out: Action[][] = [];
  const walk = (path: Action[], asset: string, seen: Set<string>) => {
    if (path.length && asset === catalog.cash) {
      out.push(path);
      return;
    }
    if (path.length === maxLen) return;
    for (const a of actions) {
      if (a.step.from !== asset || (a.step.to !== catalog.cash && seen.has(a.step.to))) continue;
      walk([...path, a], a.step.to, new Set([...seen, a.step.to]));
    }
  };
  walk([], catalog.cash, new Set());
  return out;
}
export { cyclesFrom };

/** 정해진 경로를 매일 반복한다. 첫 거래 크기와 하루 횟수만 고르고, 뒤 단계는 가진 만큼 넘긴다. */
export function runPath(catalog: Catalog, scenario: Scenario, path: Action[], units: number, perDay: number, warmup?: Action): { profit: number; plan: Tx[] } {
  const sim = new Simulator(catalog, scenario);
  const plan: Tx[] = [];
  const act = (a: Action, u: number): boolean => {
    const tx: Tx = { day: sim.day, step: a.step.id, instrument: a.instrument?.id ?? null, units: u, claims: bestClaims(sim, a, u).ids };
    if (sim.execute(tx)) return false;
    plan.push(tx);
    return true;
  };
  const extra = warmup ? cyclesFrom(catalog, [...sim.actions.values()], 4).find((c) => c[0].key === warmup.key)?.slice(1) ?? [] : [];
  for (let day = 0; day < scenario.days; day++) {
    if (sim.advanceTo(day)) return { profit: -Infinity, plan };
    const first = path[0];
    // 청구일에 현금이 모자라지 않도록 기간 끝에서는 새로 사지 않는다.
    if (day < scenario.days - 5) {
      if (warmup && day < 25) act(warmup, Math.min(sim.maxUnitsNow(warmup), Math.ceil(110000 / warmup.step.inLot)));
      for (let k = 0; k < perDay && (!warmup || day >= 30); k++) if (sim.maxUnitsNow(first) >= units) act(first, units);
    }
    for (const a of [...path.slice(1), ...extra]) {
      for (let k = 0; k < 5; k++) {
        const u = sim.maxUnitsNow(a);
        if (!u || !act(a, u)) break;
      }
    }
  }
  const res = sim.finish();
  return { profit: res.ok ? res.profit : -Infinity, plan };
}

export function bestOnPath(catalog: Catalog, scenario: Scenario, path: Action[], warmup?: Action): number {
  let best = -Infinity;
  for (const u of breakpoints(path[0])) for (const n of [1, path[0].maxTxPerDay]) best = Math.max(best, runPath(catalog, scenario, path, u, n, warmup).profit);
  return best;
}

/** 안전한 시장에 새 혜택을 하나(pair는 두 개) 더해 고리를 만든다. 실제로 돈이 남는 것을 실행해서 확인한 것만 쓴다. */
export function plant(r: Rng, kind: Kind, size: { gifts: number; points: number; cards: number }): Planted {
  for (let attempt = 0; attempt < 400; attempt++) {
    const base = safeMarket(r, size);
    const { catalog, scenario } = base;
    if (kind === 'remainder') {
      // 잔돈 적립은 금액을 100원 단위로 고를 수 있어야 의미가 있다.
      const s = catalog.steps.find((x) => x.id === 'buy-gift1')!;
      s.outLot = Math.floor((s.outLot * 100) / s.inLot);
      s.maxUnits = (s.maxUnits * s.inLot) / 100;
      if (s.maxUnitsPerMonth) s.maxUnitsPerMonth = (s.maxUnitsPerMonth * s.inLot) / 100;
      s.inLot = 100;
      s.maxTxPerDay = 10;
    }
    const actions = expand(catalog, scenario);
    const cycles = cyclesFrom(catalog, actions, 4).filter((c) => c[0].instrument && (kind !== 'remainder' || c[0].step.id === 'buy-gift1'));
    if (!cycles.length) continue;
    const path = r.pick(cycles);
    const [first] = path;
    const card = first.instrument!.id;
    const own = first.step.tags!.find((t) => t.startsWith('mall'))!;
    const before = bestOnPath(catalog, scenario, path);
    const common = { funder: first.instrument!.issuer, match: { instruments: [card], tags: [own] }, payAsset: 'KRW', monthlyCap: r.pick([20000, 50000, 100000]), delayDays: r.pick([0, 1, 5]) };
    const add: Benefit[] = [];
    let warmup: Action | undefined;
    if (kind === 'rate') add.push({ ...common, id: 'new', name: '새 할인', reward: { kind: 'rate', bp: r.int(300, 1500) } });
    if (kind === 'fixed') add.push({ ...common, id: 'new', name: '새 정액 할인', reward: { kind: 'fixed', amount: r.pick([2000, 3000, 5000]) }, minAmount: r.pick([20000, 30000, 50000]), monthlyCount: r.int(3, 10) });
    if (kind === 'remainder') add.push({ ...common, id: 'new', name: '새 잔돈 적립', reward: { kind: 'remainder', modulus: 1000 }, minAmount: 5000 });
    if (kind === 'tier' || kind === 'cross') {
      add.push({ ...common, id: 'new', name: '새 실적 할인', reward: { kind: 'rate', bp: r.int(500, 1500) }, requiresSpend: { instrument: card, amount: r.pick([300000, 500000]) } });
      const inst = catalog.instruments.find((i) => i.id === card)!;
      inst.spendExcludeTags = kind === 'cross' ? [own] : [];
      warmup = kind === 'cross' ? actions.find((a) => a.instrument?.id === card && a.step.id !== first.step.id) : first;
      if (!warmup) continue;
    }
    if (kind === 'pair') {
      const bp = r.int(150, 700);
      add.push({ ...common, id: 'new-card', name: '새 카드 할인', reward: { kind: 'rate', bp } });
      add.push({ ...common, id: 'new-mall', name: '새 몰 적립', funder: first.step.operator, match: { tags: [own] }, reward: { kind: 'rate', bp: r.int(150, 700) } });
    }
    const make = (list: Benefit[]): Catalog => ({ ...catalog, benefits: [...catalog.benefits, ...list] });
    const planted = make(add);
    const score = (c: Catalog) => bestOnPath(c, scenario, expand(c, scenario) && cyclesFrom(c, expand(c, scenario), 4).find((x) => x.map((a) => a.key).join() === path.map((a) => a.key).join())!, warmup);
    const known = score(planted);
    if (before > 0 || known < 500) continue;
    // 두 혜택은 각각으로는 고리가 아니어야 "합쳐졌을 때만" 생기는 고리다. 숨은 가격 대신 경로 실행으로 확인한다.
    if (kind === 'pair' && add.some((b) => score(make([b])) > 0)) continue;
    return { catalog: planted, scenario, price: base.price, kind, added: add.map((b) => b.id), known };
  }
  throw new Error(`${kind}: 고리를 심지 못했습니다`);
}

/**
 * 전수 탐색이 가능한 아주 작은 시장. 숨은 가격도, 심은 고리도 없이 규칙을 무작위로 뽑는다.
 * 한 달을 2일로 줄여서 전월 실적과 월 한도가 바뀌는 순간도 전부 시험한다.
 */
export function tinyMarket(r: Rng): { catalog: Catalog; scenario: Scenario } {
  const cards = [
    { id: 'c1', name: '카드 1', issuer: '카드사 1', floatDays: r.pick([0, 1, 2]), creditLimit: r.pick([20000, 30000]), spendExcludeTags: r.chance(0.3) ? ['giftcard'] : [] },
    { id: 'c2', name: '카드 2', issuer: '카드사 2', floatDays: 0 },
  ].slice(0, r.int(1, 2));
  const ids = cards.map((c) => c.id);
  const steps: Step[] = [
    { id: 'buy', name: '구매', operator: '몰', from: 'KRW', to: 'GIFT', inLot: 10000, outLot: r.pick([10000, 10200, 10500]), maxUnits: 2, maxTxPerDay: r.int(1, 2), payWith: ids, tags: ['giftcard'] },
    { id: 'out', name: '매입', operator: '매입상', from: 'GIFT', to: 'KRW', inLot: r.pick([10000, 5000]), outLot: 0, maxUnits: 4, maxTxPerDay: 1, feePerTx: r.pick([0, 300]), delayDays: r.pick([0, 1]) },
  ];
  steps[1].outLot = Math.floor(steps[1].inLot * r.pick([0.9, 0.95, 0.98]));
  if (r.chance(0.4)) steps.push({ id: 'pt', name: '포인트 출금', operator: '페이', from: 'PT', to: 'KRW', inLot: 500, outLot: 500, maxUnits: 10, maxTxPerDay: 1, delayDays: r.pick([0, 1]) });
  const benefits: Benefit[] = Array.from({ length: r.int(1, 3) }, (_, i): Benefit => ({
    id: `b${i}`, name: `혜택 ${i}`, funder: '카드사', match: r.chance(0.7) ? { instruments: [r.pick(ids)] } : { tags: ['giftcard'] },
    payAsset: steps.length > 2 && r.chance(0.5) ? 'PT' : 'KRW',
    reward: r.pick([{ kind: 'rate', bp: r.int(100, 900) }, { kind: 'fixed', amount: r.pick([500, 1000, 1500]) }]),
    minAmount: r.pick([0, 20000]), delayDays: r.pick([0, 1]),
    ...(r.chance(0.4) ? { monthlyCap: r.pick([700, 1000, 3000]) } : {}), ...(r.chance(0.3) ? { monthlyCount: 1 } : {}), ...(r.chance(0.4) ? { stackGroup: 'g' } : {}),
    ...(r.chance(0.3) ? { capGroup: 'all' } : {}), ...(r.chance(0.35) ? { requiresSpend: { instrument: r.pick(ids), amount: r.pick([10000, 20000]) } } : {}),
  }));
  return {
    catalog: { name: '작은 시장', cash: 'KRW', assets: [{ id: 'KRW', name: '현금' }, { id: 'GIFT', name: '상품권' }, { id: 'PT', name: '포인트' }], instruments: cards, steps, benefits, capGroups: [{ id: 'all', name: '통합 한도', monthlyCap: r.pick([1000, 2000]) }] },
    scenario: { capital: r.pick([0, 20000, 40000]), days: r.int(3, 5), monthDays: 2 },
  };
}

/**
 * 보통 크기의 무작위 시장. 고리가 있는지 만든 쪽도 모른다. 안전하다는 보장도, 심은 고리도 없다.
 * 할인과 손해를 비슷한 크기로 뽑아 판정이 어려운 경계에 몰리게 한다.
 */
export function wildMarket(r: Rng, scale = 1, days = 60): { catalog: Catalog; scenario: Scenario } {
  const names = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);
  const gifts = names('g', r.int(2, 3) * scale);
  const points = names('p', 2 * scale);
  const instruments = names('c', r.int(2, 3) * scale).map((id, i) => ({
    id, name: `카드 ${i + 1}`, issuer: `카드사 ${i + 1}`, floatDays: r.pick([0, 14, 20]), creditLimit: r.pick([1000000, 2000000, 3000000]), spendExcludeTags: r.chance(0.5) ? ['giftcard'] : [],
  }));
  const cards = instruments.map((i) => i.id);
  const less = (v: number, lo: number, hi: number) => Math.floor(v * (1 - lo - r.next() * (hi - lo)));
  const steps: Step[] = [];
  for (const [i, g] of gifts.entries()) {
    const inLot = r.pick([100, 1000, 9700, 49000]);
    steps.push({
      id: `buy-${g}`, name: `상품권 ${i + 1} 구매`, operator: `몰 ${i + 1}`, from: 'KRW', to: g, inLot, outLot: Math.floor(inLot * (1 + r.next() * 0.03)),
      maxUnits: Math.max(1, Math.floor(r.pick([50000, 100000, 300000]) / inLot)), maxTxPerDay: r.int(1, 4), payWith: scale === 1 ? cards : cards.filter((_, k) => (k + i) % scale === 0), tags: ['giftcard', `mall${i + 1}`],
      ...(r.chance(0.5) ? { maxUnitsPerMonth: Math.ceil(r.pick([300000, 1000000]) / inLot) } : {}),
    });
    steps.push({ id: `conv-${g}`, name: `상품권 ${i + 1} 전환`, operator: '페이', from: g, to: r.pick(points), inLot: 1000, outLot: less(1000, 0.02, 0.09), maxUnits: 300, maxTxPerDay: 3, delayDays: r.pick([0, 0, 1]) });
    if (r.chance(0.5)) steps.push({ id: `sell-${g}`, name: `상품권 ${i + 1} 매입`, operator: '매입상', from: g, to: 'KRW', inLot: 10000, outLot: less(10000, 0.03, 0.09), maxUnits: 30, maxTxPerDay: 1, delayDays: r.int(0, 3) });
  }
  for (const [i, p] of points.entries()) {
    steps.push({ id: `out-${p}`, name: `포인트 ${i + 1} 출금`, operator: '페이', from: p, to: 'KRW', inLot: 10, outLot: 10, minUnits: 100, maxUnits: 50000, maxTxPerDay: r.int(1, 2), feePerTx: r.pick([0, 300, 500, 1000]), delayDays: r.int(0, 3) });
  }
  const benefits: Benefit[] = Array.from({ length: r.int(3, 6) * scale }, (_, i): Benefit => {
    const card = r.pick(cards);
    const kind = r.next();
    const reward: Benefit['reward'] = kind < 0.6 ? { kind: 'rate', bp: r.int(20, 700) } : kind < 0.9 ? { kind: 'fixed', amount: r.pick([500, 1000, 3000]) } : { kind: 'remainder', modulus: 1000 };
    return {
      id: `b${i}`, name: `혜택 ${i + 1}`, funder: `카드사 ${cards.indexOf(card) + 1}`, reward, payAsset: r.chance(0.6) ? 'KRW' : r.pick(points),
      match: { ...(r.chance(0.8) ? { instruments: [card] } : {}), ...(r.chance(0.5) ? { tags: [`mall${r.int(1, gifts.length)}`] } : {}) },
      minAmount: reward.kind === 'fixed' ? r.pick([30000, 50000, 100000]) : reward.kind === 'remainder' ? 5000 : r.pick([0, 0, 30000]),
      monthlyCap: r.pick([5000, 10000, 30000]), delayDays: r.pick([0, 3, 30]),
      ...(r.chance(0.3) ? { perTxCap: r.pick([1000, 3000, 5000]) } : {}), ...(r.chance(0.2) ? { monthlyCount: r.int(1, 5) } : {}),
      ...(r.chance(0.4) ? { stackGroup: `s-${card}` } : {}), ...(r.chance(0.4) ? { capGroup: `cap-${card}` } : {}),
      ...(r.chance(0.5) ? { requiresSpend: { instrument: card, amount: r.pick([200000, 300000, 500000]) } } : {}),
    };
  });
  return {
    catalog: {
      name: '무작위 시장', cash: 'KRW', instruments, steps, benefits,
      assets: [{ id: 'KRW', name: '현금' }, ...gifts.map((id, i) => ({ id, name: `상품권 ${i + 1}` })), ...points.map((id, i) => ({ id, name: `포인트 ${i + 1}` }))],
      capGroups: cards.map((c) => ({ id: `cap-${c}`, name: `${c} 통합 한도`, monthlyCap: r.pick([10000, 20000, 40000]) })),
    },
    scenario: { capital: r.pick([300000, 1000000]), days },
  };
}
