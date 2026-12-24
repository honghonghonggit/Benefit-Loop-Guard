import { expand } from '../src/catalog.ts';
import type { Action } from '../src/catalog.ts';
import { bestClaims, breakpoints } from '../src/decode.ts';
import { Simulator } from '../src/simulate.ts';
import type { Benefit, Catalog, Scenario } from '../src/types.ts';
import type { Tx } from '../src/types.ts';
import { bestOnPath, cyclesFrom, rng } from './generate.ts';

export interface Finding {
  /** 고리가 있다고 경보를 냈는지 */
  flagged: boolean;
  /** 같은 시뮬레이터로 실행해서 확인한 이익 */
  profit: number;
}

/** 광고 문구에 적힌 혜택율. 한도와 조건은 보지 않는다. */
function headline(b: Benefit): number {
  if (b.reward.kind === 'rate') return b.reward.bp / 10000;
  const base = Math.max(b.minAmount ?? 0, 10000);
  return (b.reward.kind === 'fixed' ? b.reward.amount : b.reward.modulus - 1) / base;
}

/** 비율만 보는 방법: 교환 비율의 로그로 음의 고리를 찾는다(벨만-포드). DeFi 차익 탐지에서 널리 쓰는 방식이다. */
export function bellmanFord(catalog: Catalog, scenario: Scenario): Finding {
  const actions = expand(catalog, scenario);
  const ids = catalog.assets.map((a) => a.id);
  const best = new Map<string, { w: number; a: Action }>();
  for (const a of actions) {
    const rate = a.step.outLot / a.step.inLot + a.benefits.reduce((s, b) => s + headline(b), 0);
    const key = `${a.step.from}>${a.step.to}`;
    const w = -Math.log(rate);
    if (rate > 0 && (!best.has(key) || best.get(key)!.w > w)) best.set(key, { w, a });
  }
  const dist = new Map(ids.map((i) => [i, 0]));
  const via = new Map<string, Action>();
  let last: string | null = null;
  for (let k = 0; k <= ids.length; k++) {
    last = null;
    for (const { w, a } of best.values()) {
      if (dist.get(a.step.from)! + w < dist.get(a.step.to)! - 1e-9) {
        dist.set(a.step.to, dist.get(a.step.from)! + w);
        via.set(a.step.to, a);
        last = a.step.to;
      }
    }
    if (!last) return { flagged: false, profit: 0 };
  }
  let node = last!;
  for (let k = 0; k < ids.length; k++) node = via.get(node)!.step.from;
  const cycle: Action[] = [];
  for (let at = node; ; ) {
    const a = via.get(at)!;
    cycle.unshift(a);
    at = a.step.from;
    if (at === node) break;
  }
  const start = cycle.findIndex((a) => a.step.from === catalog.cash);
  if (start < 0) return { flagged: true, profit: 0 };
  const path = [...cycle.slice(start), ...cycle.slice(0, start)];
  return { flagged: true, profit: Math.max(0, bestOnPath(catalog, scenario, path)) };
}

/** 경로를 전부 늘어놓고 매일 반복 실행해 보는 방법. 한도와 수수료는 지키지만 고리 하나씩만 본다. */
export function enumerate(catalog: Catalog, scenario: Scenario, maxLen = 5): Finding {
  let profit = 0;
  for (const path of cyclesFrom(catalog, expand(catalog, scenario), maxLen)) profit = Math.max(profit, bestOnPath(catalog, scenario, path));
  return { flagged: profit > 0, profit };
}

/** 가능한 상태를 가까운 것부터 넓혀 가는 방법(너비 우선, 상태 수 제한). */
export function stateSearch(catalog: Catalog, scenario: Scenario, limit = 10000): Finding {
  const start = new Simulator(catalog, scenario);
  let queue = [start];
  const seen = new Set([start.stateKey()]);
  let profit = 0;
  while (queue.length && seen.size < limit) {
    const next: Simulator[] = [];
    for (const s of queue) {
      if (seen.size >= limit) break;
      const end = s.fork().finish();
      if (end.ok) profit = Math.max(profit, end.profit);
      const add = (f: Simulator) => {
        const k = f.stateKey();
        if (seen.has(k) || seen.size >= limit) return;
        seen.add(k);
        next.push(f);
      };
      for (const a of s.actions.values()) {
        const room = s.maxUnitsNow(a);
        if (!room) continue;
        for (const u of new Set([...breakpoints(a).filter((x) => x <= room), room])) {
          const f = s.fork();
          if (!f.execute({ day: s.day, step: a.step.id, instrument: a.instrument?.id ?? null, units: u, claims: bestClaims(s, a, u).ids })) add(f);
        }
      }
      if (s.day + 1 < scenario.days) {
        const f = s.fork();
        if (!f.advanceTo(s.day + 1)) add(f);
      }
    }
    queue = next;
  }
  return { flagged: profit > 0, profit };
}

interface Part {
  path: Action[];
  units: number;
  perDay: number;
  from: number;
  to: number;
}

/**
 * 가장 강한 비교 대상. 경로 여러 개를 날짜 구간과 거래 크기까지 정해 섞고, 하나씩 바꿔 보며 나아지면 남긴다.
 * 실적 채우기용 구매도 섞을 수 있다. 같은 시뮬레이터와 같은 시간을 쓴다.
 */
export function hillClimb(catalog: Catalog, scenario: Scenario, seconds: number, seed: number): Finding {
  const r = rng(seed);
  const paths = cyclesFrom(catalog, expand(catalog, scenario), 5);
  if (!paths.length) return { flagged: false, profit: 0 };
  const fresh = (): Part => {
    const path = r.pick(paths);
    const from = r.chance(0.5) ? 0 : r.int(0, scenario.days - 1);
    return { path, units: r.pick(breakpoints(path[0])), perDay: r.int(1, path[0].maxTxPerDay), from, to: r.chance(0.5) ? scenario.days - 5 : r.int(from, scenario.days - 1) };
  };
  const score = (parts: Part[]): number => {
    const sim = new Simulator(catalog, scenario);
    const act = (a: Action, units: number): boolean => {
      const tx: Tx = { day: sim.day, step: a.step.id, instrument: a.instrument?.id ?? null, units, claims: bestClaims(sim, a, units).ids };
      return !sim.execute(tx);
    };
    const after = [...new Set(parts.flatMap((p) => p.path.slice(1)))];
    for (let day = 0; day < scenario.days; day++) {
      if (sim.advanceTo(day)) return -Infinity;
      for (const p of parts) if (day >= p.from && day <= p.to) for (let k = 0; k < p.perDay; k++) if (sim.maxUnitsNow(p.path[0]) >= p.units) act(p.path[0], p.units);
      for (const a of after) for (let k = 0; k < 4; k++) {
        const u = sim.maxUnitsNow(a);
        if (!u || (a.step.feePerTx && u * a.step.outLot < a.step.feePerTx * 50 && day < scenario.days - 4) || !act(a, u)) break;
      }
    }
    const end = sim.finish();
    return end.ok ? end.profit : -Infinity;
  };
  let best = 0;
  const stop = performance.now() + seconds * 1000;
  while (performance.now() < stop) {
    let now = [fresh()];
    let value = score(now);
    for (let stale = 0; stale < 150 && performance.now() < stop; stale++) {
      const next = now.map((p) => ({ ...p }));
      const w = r.int(0, next.length - 1);
      const move = r.next();
      if (move < 0.25 && next.length < 5) next.push(fresh());
      else if (move < 0.35 && next.length > 1) next.splice(w, 1);
      else if (move < 0.5) next[w].units = r.chance(0.6) ? r.pick(breakpoints(next[w].path[0])) : r.int(next[w].path[0].minUnits, next[w].path[0].step.maxUnits);
      else if (move < 0.65) next[w].perDay = r.int(1, next[w].path[0].maxTxPerDay);
      else if (move < 0.85) next[w].from = r.int(0, scenario.days - 1);
      else next[w].to = r.int(next[w].from, scenario.days - 1);
      const v = score(next);
      if (v > value || (v === value && r.chance(0.5))) {
        if (v > value) stale = 0;
        [now, value] = [next, v];
      }
    }
    best = Math.max(best, value);
  }
  return { flagged: best > 0, profit: best };
}
