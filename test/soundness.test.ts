import { describe, expect, it } from 'vitest';
import { KINDS, plant, rng, safeMarket, tinyMarket } from '../bench/generate.ts';
import { exhaustive } from '../bench/exhaustive.ts';
import { analyze } from '../src/analyze.ts';
import { leafBound, toLeaf, verify } from '../src/certificate.ts';
import { buildModel } from '../src/model.ts';
import { solve } from '../src/solver.ts';
import { embed, randomPlan, violations } from './helpers.ts';

const size = { gifts: 2, points: 2, cards: 2 };

describe('상한식은 실제로 가능한 계획을 하나도 빼놓지 않는다', () => {
  for (const kind of KINDS) {
    it(`무작위 계획 40개를 모델에 넣어도 모든 식을 지킨다 (${kind})`, () => {
      for (let seed = 0; seed < 4; seed++) {
        const r = rng(9000 + seed);
        const m = plant(r, kind, size);
        const model = buildModel(m.catalog, m.scenario);
        for (let k = 0; k < 10; k++) {
          const { plan, result } = randomPlan(m.catalog, m.scenario, r, 0.05 + 0.05 * k);
          if (!result.ok) continue;
          expect(violations(model, embed(model, m.catalog, m.scenario, plan, result))).toEqual([]);
        }
      }
    });
  }
});

describe('작은 시장은 전수 탐색한 정답과 비교한다', () => {
  it('실제 이익 ≤ 정답 ≤ 증명한 상한', async () => {
    let compared = 0;
    let positive = 0;
    for (let seed = 0; seed < 60; seed++) {
      const m = tinyMarket(rng(seed));
      const truth = exhaustive(m.catalog, m.scenario, 20000);
      if (truth === null) continue;
      const a = await analyze(m.catalog, m.scenario, { mipSeconds: 1 });
      expect(a.lower, `seed ${seed}`).toBeLessThanOrEqual(truth);
      expect(a.upper, `seed ${seed}`).toBeGreaterThanOrEqual(truth);
      compared++;
      if (truth > 0) positive++;
    }
    expect(compared).toBeGreaterThan(30);
    expect(positive).toBeGreaterThan(5);
  }, 120000);
});

describe('상한 증명', () => {
  it('숨은 가격으로 만든 안전한 시장은 모두 안전으로 판정한다', async () => {
    for (let seed = 0; seed < 15; seed++) {
      const m = safeMarket(rng(500 + seed), size);
      const a = await analyze(m.catalog, m.scenario);
      expect(a.verdict, `seed ${seed}`).toBe('safe');
    }
  }, 60000);

  it('쌍대값을 망가뜨려도 상한이 실제 이익보다 작아지지 않는다', async () => {
    const m = plant(rng(3), 'fixed', size);
    const model = buildModel(m.catalog, m.scenario);
    const s = await solve(model, { integer: false });
    const leaf = toLeaf(model, s.dual, []);
    const honest = leafBound(model, leaf)!;
    expect(honest).toBeGreaterThanOrEqual(m.known);
    const r = rng(4);
    for (let k = 0; k < 200; k++) {
      const duals = leaf.duals.map(([i, v]): [number, bigint] => [i, r.chance(0.05) ? (v * BigInt(r.int(0, 300))) / 100n : v]);
      const bound = leafBound(model, { fixed: [], duals });
      if (bound !== null) expect(bound).toBeGreaterThanOrEqual(m.known);
    }
  }, 60000);

  it('전월 실적의 경우를 빠뜨린 증명은 거절한다', async () => {
    const m = plant(rng(5), 'tier', size);
    const model = buildModel(m.catalog, m.scenario);
    const s = await solve(model, { integer: false });
    const leaf = toLeaf(model, s.dual, []);
    const j = model.tiers[0].index;
    expect(verify(model, [{ ...leaf, fixed: [[j, 0]] }])).toBeNull();
    expect(verify(model, [{ ...leaf, fixed: [[j, 0]] }, { ...leaf, fixed: [[j, 1]] }])).not.toBeNull();
    expect(verify(model, [])).toBeNull();
  }, 60000);
});
