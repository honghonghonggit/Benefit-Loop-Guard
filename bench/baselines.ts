import { expand } from '../src/catalog.ts';
import type { Action } from '../src/catalog.ts';
import { bestClaims, breakpoints } from '../src/decode.ts';
import { Simulator } from '../src/simulate.ts';
import type { Benefit, Catalog, Scenario } from '../src/types.ts';
import { bestOnPath, cyclesFrom } from './generate.ts';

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
