import type { Action } from '../src/catalog.ts';
import { Simulator } from '../src/simulate.ts';
import type { Catalog, Scenario } from '../src/types.ts';

/** 하루 한 묶음씩 모든 순서를 빠짐없이 해 보는 정답 계산기. 아주 작은 시장에서만 쓴다. */
export function exhaustive(catalog: Catalog, scenario: Scenario, limit = 400000): number | null {
  let best = 0;
  let layer = new Map<string, Simulator>();
  const start = new Simulator(catalog, scenario);
  layer.set(start.stateKey(), start);
  let seen = 0;
  for (let day = 0; day < scenario.days; day++) {
    const today = new Map<string, Simulator>();
    const stack: Simulator[] = [];
    for (const s of layer.values()) {
      if (day > 0 && s.advanceTo(day)) continue;
      const k = s.stateKey();
      if (!today.has(k)) {
        today.set(k, s);
        stack.push(s);
      }
    }
    while (stack.length) {
      const s = stack.pop()!;
      if (++seen > limit) return null;
      const end = s.fork().finish();
      if (end.ok) best = Math.max(best, end.profit);
      for (const a of s.actions.values()) {
        const room = s.maxUnitsNow(a);
        for (let u = a.minUnits; u <= room; u++) {
          for (const c of claimSets(s, a, u)) {
            const f = s.fork();
            if (f.execute({ day, step: a.step.id, instrument: a.instrument?.id ?? null, units: u, claims: c })) continue;
            const k = f.stateKey();
            if (!today.has(k)) {
              today.set(k, f);
              stack.push(f);
            }
          }
        }
      }
    }
    layer = today;
  }
  return best;
}

/** 이 거래에서 고를 수 있는 혜택 조합 전부. 한도를 아끼려고 일부러 안 받는 경우도 들어간다. */
function claimSets(s: Simulator, a: Action, units: number): string[][] {
  let sets: string[][] = [[]];
  for (const b of a.benefits) {
    if (s.claimable(a, b.id, units * a.step.inLot) <= 0) continue;
    const clash = (set: string[]) => !!b.stackGroup && set.some((id) => a.benefits.find((x) => x.id === id)!.stackGroup === b.stackGroup);
    sets = [...sets, ...sets.filter((set) => !clash(set)).map((set) => [...set, b.id])];
  }
  return sets;
}
