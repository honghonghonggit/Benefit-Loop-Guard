import { bestClaims } from '../src/decode.ts';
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
          const claims = bestClaims(s, a, u).ids;
          // 횟수 제한이 있는 혜택은 아껴 두는 편이 나을 수 있어 받지 않는 경우도 본다.
          const options = claims.length && a.benefits.some((b) => b.monthlyCount !== undefined) ? [claims, []] : [claims];
          for (const c of options) {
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
