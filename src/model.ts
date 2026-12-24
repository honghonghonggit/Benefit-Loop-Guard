import { expand, rewardPerTx, validate } from './catalog.ts';
import type { Action } from './catalog.ts';
import { monthLength } from './types.ts';
import type { Benefit, Catalog, Scenario } from './types.ts';

/**
 * 규칙표를 정수 계수 선형식으로 옮긴다.
 * 원칙: 시뮬레이터에서 가능한 계획은 이 모델에서도 전부 가능해야 한다(완화). 그래야 모델의 상한이 실제 이익의 상한이 된다.
 * 내림 처리와 하루 안의 순서는 사용자에게 유리한 쪽으로 풀어 둔다. test/soundness.test.ts가 이 원칙을 검사한다.
 */
export interface Row {
  /** docs/PROOF_FORMAT.md에 적은 이름. 증명 파일은 번호가 아니라 이 이름으로 식을 가리킨다. */
  name: string;
  idx: number[];
  coef: number[];
  /** eq면 Ax = b, 아니면 Ax <= b */
  eq: boolean;
  b: number;
}

export interface DayVars {
  units: number;
  tx: number;
  claims: Map<string, { reward: number; tx: number; units: number }>;
}

export interface Model {
  actions: Action[];
  names: string[];
  lower: number[];
  upper: number[];
  /** 실제 장부에서 항상 정수인 변수 */
  integer: boolean[];
  /** 정수 탐색에서 정수로 묶을 변수. 1원짜리 단위까지 묶으면 느려지기만 해서 큰 단위만 묶는다. */
  branch: boolean[];
  rows: Row[];
  /** 최종 현금 변수. 목적함수는 이 변수 하나다. */
  final: number;
  capital: number;
  day: Map<string, DayVars>[];
  /** 전월 실적 달성 여부 변수 */
  tiers: { index: number; row: number; instrument: string; amount: number; month: number }[];
  /** 자산별 잔액 행 번호. 날짜 순서. 상한 증명에서 가격을 단조롭게 고칠 때 쓴다. */
  balanceRows: Map<string, number[]>;
  finalRow: number;
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/** 거래 하나에서 나올 수 있는 혜택의 상한 */
function maxReward(b: Benefit, a: Action): number {
  const r = b.reward;
  const cap = b.perTxCap ?? Infinity;
  const top = a.step.maxUnits * a.step.inLot;
  if (top < (b.minAmount ?? 0)) return 0;
  if (r.kind === 'remainder') return Math.min(cap, top, r.modulus - gcd(a.step.inLot, r.modulus));
  return Math.min(cap, rewardPerTx(b, top));
}

export function buildModel(catalog: Catalog, scenario: Scenario): Model {
  validate(catalog);
  const T = scenario.days;
  const L = monthLength(scenario);
  const months = Math.ceil(T / L);
  const actions = expand(catalog, scenario);
  const m: Model = {
    actions, names: [], lower: [], upper: [], integer: [], branch: [], rows: [], final: -1, capital: scenario.capital,
    day: [], tiers: [], balanceRows: new Map(), finalRow: -1,
  };
  const variable = (name: string, upper: number, integer: boolean, branch = integer): number => {
    m.names.push(name);
    m.lower.push(0);
    m.upper.push(upper);
    m.integer.push(integer);
    m.branch.push(branch);
    return m.names.length - 1;
  };
  const row = (name: string, terms: [number, number][], b: number, eq = false): number => {
    const used = terms.filter(([, c]) => c !== 0);
    m.rows.push({ name, idx: used.map(([i]) => i), coef: used.map(([, c]) => c), eq, b });
    return m.rows.length - 1;
  };

  // 자산별 날짜별 들어오고 나가는 항목. 마지막 칸은 기간이 끝난 뒤의 현금 정산.
  const flow = new Map(catalog.assets.map((a) => [a.id, Array.from({ length: T + 1 }, () => [] as [number, number][])]));
  const post = (asset: string, day: number, v: number, amount: number) => {
    if (day < T) flow.get(asset)![day].push([v, amount]);
    else if (asset === catalog.cash) flow.get(asset)![T].push([v, amount]);
  };
  const monthly = new Map<string, [number, number][]>();
  const collect = (key: string, v: number, c: number) => {
    const list = monthly.get(key);
    if (list) list.push([v, c]);
    else monthly.set(key, [[v, c]]);
  };

  for (let t = 0; t < T; t++) {
    const month = Math.floor(t / L);
    const vars = new Map<string, DayVars>();
    const perStep = new Map<string, [number, number][]>();
    for (const a of actions) {
      const { step, instrument } = a;
      const maxTx = a.maxTxPerDay;
      const coarse = step.inLot >= 100;
      const U = variable(`units/${a.key}/${t}`, maxTx * step.maxUnits, true, coarse);
      const N = variable(`tx/${a.key}/${t}`, maxTx, true);
      const at = `${a.key}/${t}`;
      row(`min/${at}`, [[N, a.minUnits], [U, -1]], 0);
      row(`max/${at}`, [[U, 1], [N, -step.maxUnits]], 0);
      perStep.set(step.id, [...(perStep.get(step.id) ?? []), [N, 1]]);
      if (step.maxUnitsPerMonth !== undefined) collect(`units/${step.id}/${month}`, U, 1);
      if (a.countsAsSpend) collect(`spend/${instrument!.id}/${month}`, U, step.inLot);

      post(step.from, t + (instrument?.floatDays ?? 0), U, -step.inLot);
      post(step.to, t + (step.delayDays ?? 0), U, step.outLot);
      if (step.feePerTx) post(step.to, t + (step.delayDays ?? 0), N, -step.feePerTx);

      const claims: DayVars['claims'] = new Map();
      const groups = new Map<string, { units: number; tx: number }[]>();
      for (const b of a.benefits) {
        const top = maxReward(b, a);
        if (top <= 0) continue;
        const minAmount = b.minAmount ?? 0;
        const minUnits = Math.max(a.minUnits, Math.ceil(minAmount / step.inLot));
        const G = variable(`reward/${b.id}/${a.key}/${t}`, maxTx * top, false);
        const Z = variable(`claimTx/${b.id}/${a.key}/${t}`, maxTx, true);
        const V = variable(`claimUnits/${b.id}/${a.key}/${t}`, maxTx * step.maxUnits, true, coarse);
        // 혜택을 받은 거래만 따로 센다. 섞어서 세면 작은 거래가 큰 거래의 최소 금액 조건을 빌려 쓰게 된다.
        row(`claimMin/${b.id}/${at}`, [[Z, minUnits], [V, -1]], 0);
        row(`claimMax/${b.id}/${at}`, [[V, 1], [Z, -step.maxUnits]], 0);
        row(`claimTop/${b.id}/${at}`, [[G, 1], [Z, -top]], 0);
        if (b.reward.kind === 'rate') row(`claimRate/${b.id}/${at}`, [[G, 10000], [V, -b.reward.bp * step.inLot]], 0);
        if (b.reward.kind === 'remainder' && minAmount % b.reward.modulus === 0) row(`claimRest/${b.id}/${at}`, [[Z, minAmount], [G, 1], [V, -step.inLot]], 0);
        const key = b.stackGroup ?? `solo:${b.id}`;
        groups.set(key, [...(groups.get(key) ?? []), { units: V, tx: Z }]);
        claims.set(b.id, { reward: G, tx: Z, units: V });
        post(b.payAsset, t + (b.delayDays ?? 0), G, 1);
        if (b.monthlyCount !== undefined) collect(`count/${b.id}/${month}`, Z, 1);
        if (b.capGroup) collect(`group/${b.capGroup}/${month}`, G, 1);
        if (b.monthlyCap !== undefined || b.requiresSpend) collect(`reward/${b.id}/${month}`, G, 1);
      }
      for (const [group, members] of groups) {
        const rest = (c: number): [number, number][] => members.map((x) => [x.tx, c]);
        const units = (c: number): [number, number][] => members.map((x) => [x.units, c]);
        row(`groupTx/${group}/${at}`, [...rest(1), [N, -1]], 0);
        // 혜택을 받지 않은 나머지 거래도 최소·최대 수량을 지켜야 한다.
        row(`plainMin/${group}/${at}`, [[N, a.minUnits], ...rest(-a.minUnits), [U, -1], ...units(1)], 0);
        row(`plainMax/${group}/${at}`, [[U, 1], ...units(-1), [N, -step.maxUnits], ...rest(step.maxUnits)], 0);
      }
      vars.set(a.key, { units: U, tx: N, claims });
    }
    for (const a of actions) {
      const terms = perStep.get(a.step.id);
      if (terms && terms.length > 1) row(`dayTx/${a.step.id}/${t}`, terms, a.maxTxPerDay);
      perStep.delete(a.step.id);
    }
    m.day.push(vars);
  }

  // 월 한도와 횟수
  for (const s of catalog.steps) {
    if (s.maxUnitsPerMonth === undefined) continue;
    for (let k = 0; k < months; k++) row(`monthUnits/${s.id}/${k}`, monthly.get(`units/${s.id}/${k}`) ?? [], s.maxUnitsPerMonth);
  }
  for (const g of catalog.capGroups ?? []) for (let k = 0; k < months; k++) row(`capGroup/${g.id}/${k}`, monthly.get(`group/${g.id}/${k}`) ?? [], g.monthlyCap);
  const tierVar = new Map<string, number>();
  for (const b of catalog.benefits) {
    for (let k = 0; k < months; k++) {
      const count = monthly.get(`count/${b.id}/${k}`);
      if (count) row(`count/${b.id}/${k}`, count, b.monthlyCount!);
      const reward = monthly.get(`reward/${b.id}/${k}`);
      if (!reward) continue;
      if (!b.requiresSpend) {
        row(`cap/${b.id}/${k}`, reward, b.monthlyCap!);
        continue;
      }
      const { instrument, amount } = b.requiresSpend;
      const free = reward.reduce((sum, [v]) => sum + m.upper[v], 0);
      const cap = Math.min(b.monthlyCap ?? Infinity, free);
      const everyday = scenario.everydaySpend?.[instrument] ?? 0;
      const known = everyday + (k === 0 ? (scenario.priorSpend?.[instrument] ?? 0) : 0);
      if (k === 0 || known >= amount) {
        row(`cap/${b.id}/${k}`, reward, known >= amount ? cap : 0);
        continue;
      }
      const key = `${instrument}/${amount}/${k}`;
      let u = tierVar.get(key);
      if (u === undefined) {
        u = variable(`tier/${key}`, 1, true);
        tierVar.set(key, u);
        const spend = row(`spend/${key}`, [[u, amount], ...(monthly.get(`spend/${instrument}/${k - 1}`) ?? []).map(([v, c]): [number, number] => [v, -c])], everyday);
        m.tiers.push({ index: u, row: spend, instrument, amount, month: k });
      }
      row(`cap/${b.id}/${k}`, [...reward, [u, -cap]], 0);
    }
  }

  // 카드 이용 한도: 아직 청구되지 않은 결제의 합
  for (const i of catalog.instruments) {
    if (i.creditLimit === undefined) continue;
    const span = Math.max(i.floatDays ?? 0, 1);
    const own = actions.filter((a) => a.instrument?.id === i.id);
    for (let t = 0; t < T; t++) {
      const terms: [number, number][] = [];
      for (let d = Math.max(0, t - span + 1); d <= t; d++) for (const a of own) terms.push([m.day[d].get(a.key)!.units, a.step.inLot]);
      // 창이 아직 자라는 중이면 다음 날 식이 이 식을 포함하므로 만들지 않는다.
      if (t < T - 1 && t < span - 1) continue;
      row(`credit/${i.id}/${t}`, terms, i.creditLimit);
    }
  }

  // 자산 잔액
  let cashEnd = -1;
  for (const asset of catalog.assets) {
    const list: number[] = [];
    let prev = -1;
    for (let t = 0; t < T; t++) {
      const H = variable(`hold/${asset.id}/${t}`, Infinity, false);
      const terms: [number, number][] = [[H, 1], ...flow.get(asset.id)![t].map(([v, c]): [number, number] => [v, -c])];
      if (prev >= 0) terms.push([prev, -1]);
      list.push(row(`balance/${asset.id}/${t}`, merge(terms), t === 0 && asset.id === catalog.cash ? scenario.capital : 0, true));
      prev = H;
    }
    m.balanceRows.set(asset.id, list);
    if (asset.id === catalog.cash) cashEnd = prev;
  }
  m.final = variable('final', Infinity, false);
  m.finalRow = row('final', merge([[m.final, 1], [cashEnd, -1], ...flow.get(catalog.cash)![T].map(([v, c]): [number, number] => [v, -c])]), 0, true);
  return m;
}

/** 같은 변수가 한 식에 두 번 나오면 계수를 합친다. */
function merge(terms: [number, number][]): [number, number][] {
  const sum = new Map<number, number>();
  for (const [v, c] of terms) sum.set(v, (sum.get(v) ?? 0) + c);
  return [...sum];
}
