import { describe, expect, it } from 'vitest';
import { KINDS, plant, rng, safeMarket, tinyMarket, wildMarket } from '../bench/generate.ts';
import { exhaustive } from '../bench/exhaustive.ts';
import { analyze } from '../src/analyze.ts';
import { leafBound, toDuals, verify } from '../src/certificate.ts';
import { buildModel } from '../src/model.ts';
import { solve } from '../src/solver.ts';
import type { Catalog } from '../src/types.ts';
import { embed, randomPlan, violations } from './helpers.ts';

const size = { gifts: 2, points: 2, cards: 2 };

describe('상한식은 실제로 가능한 계획을 하나도 빼놓지 않는다', () => {
  for (const kind of KINDS) {
    it(`무작위 계획 40개를 모델에 넣어도 모든 식을 지킨다 (${kind})`, () => {
      for (let seed = 0; seed < 4; seed++) {
        const r = rng(9000 + seed);
        const m = plant(r, kind, size);
        // 평소 실적이 일부 있는 고객도 섞는다.
        if (seed % 2) m.scenario.everydaySpend = { card1: 200000, card2: 400000 };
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

describe('무작위 규칙표에서도 상한식이 실제 계획을 막지 않는다', () => {
  it('규칙을 마구 섞은 시장 40개, 무작위 계획', () => {
    let used = 0;
    for (let seed = 0; seed < 40; seed++) {
      const r = rng(8000 + seed);
      const m = seed % 2 ? wildMarket(r) : tinyMarket(r);
      if (seed % 3 === 0) m.scenario.everydaySpend = { c1: 10000 };
      const model = buildModel(m.catalog, m.scenario);
      for (let k = 0; k < 8; k++) {
        const { plan, result } = randomPlan(m.catalog, m.scenario, r, 0.03 + 0.06 * k);
        if (!result.ok || !plan.length) continue;
        used++;
        expect(violations(model, embed(model, m.catalog, m.scenario, plan, result)), `seed ${seed}`).toEqual([]);
      }
    }
    expect(used).toBeGreaterThan(100);
  }, 60000);
});

describe('작은 시장은 전수 탐색한 정답과 비교한다', () => {
  it('실제 이익 ≤ 정답 ≤ 증명한 상한', async () => {
    let compared = 0;
    let positive = 0;
    for (let seed = 0; seed < 40; seed++) {
      const m = tinyMarket(rng(seed));
      const truth = exhaustive(m.catalog, m.scenario, 15000);
      if (truth === null) continue;
      const a = await analyze(m.catalog, m.scenario, { mipSeconds: 1, tries: 1000, proofSeconds: 1 });
      expect(a.lower, `seed ${seed}`).toBeLessThanOrEqual(truth);
      expect(a.upper, `seed ${seed}`).toBeGreaterThanOrEqual(truth);
      compared++;
      if (truth > 0) positive++;
    }
    expect(compared).toBeGreaterThan(15);
    expect(positive).toBeGreaterThan(2);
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
    const leaf = toDuals(model, s.dual);
    const honest = leafBound(model, leaf);
    expect(honest).toBeGreaterThanOrEqual(m.known);
    const r = rng(4);
    for (let k = 0; k < 200; k++) {
      const duals = leaf.map(([i, v]): [number, bigint] => [i, r.chance(0.05) ? (v * BigInt(r.int(0, 300))) / 100n : v]);
      const bound = leafBound(model, duals);
      expect(bound).toBeGreaterThanOrEqual(m.known);
    }
  }, 60000);

  it('정수가 아닌 변수로 나눈 증명과 없는 식을 쓴 증명은 인정하지 않는다', async () => {
    const m = plant(rng(5), 'tier', size);
    const model = buildModel(m.catalog, m.scenario);
    const duals = toDuals(model, (await solve(model, { integer: false })).dual);
    const leaf = { duals };
    const tier = model.tiers[0].index;
    expect(verify(model, { split: tier, at: 0, low: leaf, high: leaf })).toBeGreaterThanOrEqual(m.known);
    expect(verify(model, { split: model.final, at: 0, low: leaf, high: leaf })).toBe(Infinity);
    expect(verify(model, { split: tier, at: 0.5, low: leaf, high: leaf })).toBe(Infinity);
    expect(verify(model, { duals: [[model.rows.length, 1n]] })).toBe(Infinity);
    expect(verify(model, { duals: [] })).toBe(Infinity);
  }, 60000);
});

describe('위 검사가 실제로 모델 오류를 잡아내는지', () => {
  type Edit = (c: Catalog) => void;
  // 모델만 규칙을 한 칸 더 엄격하게 잘못 읽은 상황. 이런 오류가 있으면 있는 고리를 없다고 증명하게 된다.
  const faults: [string, Edit][] = [
    ['수수료를 두 배로', (c) => c.steps.forEach((s) => (s.feePerTx = (s.feePerTx ?? 0) * 2 + 10))],
    ['입금을 하루 늦게', (c) => c.steps.forEach((s) => (s.delayDays = (s.delayDays ?? 0) + 1))],
    ['카드 청구를 하루 빨리', (c) => c.instruments.forEach((i) => (i.floatDays = Math.max(0, (i.floatDays ?? 0) - 1)))],
    ['월 한도를 10% 작게', (c) => c.benefits.forEach((b) => (b.monthlyCap = Math.floor((b.monthlyCap ?? 1e6) * 0.9)))],
    ['최소 수량을 1 크게', (c) => c.steps.forEach((s) => (s.minUnits = Math.min(s.maxUnits, (s.minUnits ?? 1) + 1)))],
    ['거래 한도를 1 작게', (c) => c.steps.forEach((s) => (s.maxUnits = Math.max(s.minUnits ?? 1, s.maxUnits - 1)))],
    ['최소 결제액을 만 원 크게', (c) => c.benefits.forEach((b) => (b.minAmount = (b.minAmount ?? 0) + 10000))],
    ['혜택률을 0.1%p 작게', (c) => c.benefits.forEach((b) => b.reward.kind === 'rate' && (b.reward.bp -= 10))],
    ['하루 횟수를 1 작게', (c) => c.steps.forEach((s) => (s.maxTxPerDay = Math.max(1, (s.maxTxPerDay ?? 10) - 1)))],
  ];
  for (const [name, change] of faults) {
    it(name, () => {
      let caught = false;
      for (let seed = 0; seed < 12 && !caught; seed++) {
        const r = rng(7000 + seed);
        const m = plant(r, 'rate', size);
        const wrong = structuredClone(m.catalog);
        change(wrong);
        const model = buildModel(wrong, m.scenario);
        for (let k = 0; k < 10 && !caught; k++) {
          const { plan, result } = randomPlan(m.catalog, m.scenario, r, 0.05 + 0.05 * k);
          if (result.ok) caught = violations(model, embed(model, m.catalog, m.scenario, plan, result)).length > 0;
        }
      }
      expect(caught).toBe(true);
    });
  }
});
