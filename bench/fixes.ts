import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { analyze } from '../src/analyze.ts';
import { suggest } from '../src/fix.ts';
import type { Persona } from '../src/fix.ts';
import { KINDS, plant, rng } from './generate.ts';
import type { Kind } from './generate.ts';
import { pool, serve } from './pool.ts';

interface Job { seed: number; kind: Kind; allowance: number }
export interface FixRow {
  seed: number; kind: Kind; allowance: number; before: number; loss: number; upperAfter: number | null;
  best: { kind: string; label: string; kept: number } | null;
  options: { kind: string; kept: number; upper: number }[]; recheck: number | null;
  /** 평소 실적이 0이라고 보고 고른 수정안과, 그것을 실적을 채우는 고객에게 적용했을 때의 이익 */
  naive: { kind: string; label: string; leak: number } | null; ms: number;
}

/** 합성 시장의 정상 고객. 한 달에 한두 번 선물용으로 사고, 나머지는 일반 소비를 한다. */
export function personasFor(cards: string[], mall: string): Persona[] {
  return cards.flatMap((c): Persona[] => [
    { name: `${c} 가끔 선물`, weight: 0.5, purchases: [{ instrument: c, tags: ['giftcard', mall], amount: 30000, perMonth: 1 }, { instrument: c, tags: ['grocery'], amount: 45000, perMonth: 8 }] },
    { name: `${c} 자주 구매`, weight: 0.3, purchases: [{ instrument: c, tags: ['giftcard', mall], amount: 50000, perMonth: 2 }, { instrument: c, tags: ['grocery'], amount: 60000, perMonth: 10 }] },
    { name: `${c} 소액`, weight: 0.2, purchases: [{ instrument: c, tags: ['giftcard', mall], amount: 12300, perMonth: 2 }, { instrument: c, tags: ['food'], amount: 15000, perMonth: 12 }] },
  ]);
}

async function work({ seed, kind, allowance }: Job): Promise<FixRow> {
  const t = performance.now();
  const m = plant(rng(seed), kind, { gifts: 2, points: 2, cards: 2 });
  const real = { ...m.scenario, everydaySpend: Object.fromEntries(m.catalog.instruments.map((i) => [i.id, 1000000])) };
  const found = await analyze(m.catalog, real);
  const added = m.catalog.benefits.find((b) => b.id === m.added[0])!;
  const personas = personasFor(added.match.instruments!, added.match.tags![0]);
  const impact = await suggest(m.catalog, real, m.added, found, personas, allowance);
  const best = impact.fixes[0] ?? null;
  // 수정안이 정말 막는지 상한 증명과 별개로 이익 찾기를 처음부터 다시 돌린다.
  const again = best ? await analyze(best.catalog, real, { allowance: -1, maxLeaves: 1 }) : null;
  let naive: FixRow['naive'] = null;
  if (kind === 'tier' || kind === 'cross') {
    const first = (await suggest(m.catalog, m.scenario, m.added, await analyze(m.catalog, m.scenario), personas, allowance)).fixes[0];
    if (first) naive = { kind: first.kind, label: first.label, leak: (await analyze(first.catalog, real, { allowance })).lower };
  }
  return {
    seed, kind, allowance, before: impact.before, loss: found.lower, upperAfter: best?.upper ?? null,
    best: best && { kind: best.kind, label: best.label, kept: best.kept },
    options: impact.fixes.map((f) => ({ kind: f.kind, kept: f.kept, upper: f.upper })),
    recheck: again && again.lower, naive, ms: Math.round(performance.now() - t),
  };
}

if (!serve(work)) {
  const n = Number(process.argv[2] ?? 6);
  const jobs = [0, 5000].flatMap((allowance) => KINDS.flatMap((kind, k) => Array.from({ length: n }, (_, i): Job => ({ seed: 30500 + 1000 * k + i, kind, allowance }))));
  const rows = await pool<Job, FixRow>(fileURLToPath(import.meta.url), jobs, '수정안');
  fs.writeFileSync(process.argv[3] ?? 'results/fixes.json', JSON.stringify({ rows }, null, 1));
}
