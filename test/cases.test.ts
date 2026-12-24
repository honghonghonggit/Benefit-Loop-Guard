import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyze, growsForever } from '../src/analyze.ts';
import type { CaseFile } from '../src/case.ts';
import { suggest } from '../src/fix.ts';
import { replay } from '../src/simulate.ts';

const load = (name: string): CaseFile => JSON.parse(fs.readFileSync(`cases/${name}.json`, 'utf8'));

describe('기사에 나온 실제 사례', () => {
  it('상테크 46,250원: 기사 계산과 같은 장당 443원(원 단위 내림), 21장 9,303원', async () => {
    const c = load('sangtech-46250');
    const a = await analyze(c.catalog, c.scenario);
    expect([a.verdict, a.lower, a.upper]).toEqual(['loop', 9303, 9303]);
  });
  it('상테크 46,740원: 기사에서도 손해였고, 이익이 없음을 증명한다', async () => {
    const c = load('sangtech-46740');
    expect((await analyze(c.catalog, c.scenario)).verdict).toBe('safe');
    const s = { day: 0, instrument: null, claims: [] };
    const once = replay(c.catalog, c.scenario, [
      { ...s, step: 'buy', instrument: 'card', units: 1, claims: ['earn'] }, { ...s, step: 'convert', units: 1 }, { ...s, step: 'withdraw', units: 46000 }, { ...s, day: 3, step: 'cardpt', units: 701 },
    ]);
    // 기사 결과는 -39원. 네이버페이 100원 적립을 넣지 않았고, 티머니 충전으로 빠진 100원도 넣지 않아 같은 값이 된다.
    expect(once.profit).toBe(-39);
  });
  it('잔돈 적립 카드: 5,990원 결제를 스스로 찾아낸다', async () => {
    const c = load('jandon-card');
    const a = await analyze(c.catalog, c.scenario);
    expect(a.verdict).toBe('loop');
    const paid = a.plan.filter((t) => t.claims.includes('change')).map((t) => t.units * 10);
    expect(paid.filter((x) => x === 5990).length / paid.length).toBeGreaterThan(0.9);
    expect(await growsForever(c.catalog, c.scenario)).toBe(true);
  });
  it('1달러 동전: 마일리지만큼만 남는다', async () => {
    const c = load('mint-coin');
    const a = await analyze(c.catalog, c.scenario);
    expect([a.lower, a.upper]).toEqual([3000, 3000]);
  });
});

describe('회사별 손익', () => {
  it('남은 자산이 없으면 사용자가 번 돈과 회사들이 잃은 돈이 1원까지 같다', async () => {
    const c = load('launch-demo');
    const a = await analyze(c.catalog, c.scenario);
    const left = Object.entries(a.result.balances).filter(([id]) => id !== c.catalog.cash).reduce((s, [, v]) => s + v, 0);
    const lost = -Object.values(a.result.parties).reduce((s, v) => s + v, 0);
    // 기간이 끝난 뒤 들어올 적립금은 쓸 수 없으므로 이익에 넣지 않는다.
    const late = a.result.entries.filter((e) => e.settleDay >= c.scenario.days && e.asset !== c.catalog.cash).reduce((s, e) => s + e.amount, 0);
    expect(lost).toBe(a.lower + left + late);
  });
});

describe('수정안', () => {
  it('실적을 이미 채우는 고객에게는 "실적에서 상품권 제외"가 방어가 되지 않으므로 제안하지 않는다', async () => {
    const c = load('launch-demo');
    const a = await analyze(c.catalog, c.scenario);
    const { fixes } = await suggest(c.catalog, c.scenario, c.added, a, c.personas!);
    expect(fixes.some((f) => f.kind === 'spendExclude')).toBe(false);
    expect(fixes[0].kind).toBe('exclude');
    for (const f of fixes) expect(f.upper).toBeLessThanOrEqual(0);
  }, 60000);
});
