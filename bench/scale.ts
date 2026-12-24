import fs from 'node:fs';
import { analyze } from '../src/analyze.ts';
import { expand } from '../src/catalog.ts';
import { plant, rng, safeMarket } from './generate.ts';

/** 시장 크기별 시간. 시간 측정이라 한 번에 하나씩 돌린다. */
export interface ScaleRow { steps: number; actions: number; benefits: number; variables: number; safeMs: number[]; loopMs: number[]; safeOk: number; loopOk: number; gap: number[] }

const rows: ScaleRow[] = [];
const sizes = [[2, 2, 2], [5, 3, 3], [10, 5, 5], [20, 8, 6], [40, 12, 8]];
for (const [gifts, points, cards] of process.argv[2] === 'quick' ? sizes.slice(0, 3) : sizes) {
  const row: ScaleRow = { steps: 0, actions: 0, benefits: 0, variables: 0, safeMs: [], loopMs: [], safeOk: 0, loopOk: 0, gap: [] };
  const n = 3;
  for (let i = 0; i < n; i++) {
    const s = safeMarket(rng(70000 + i), { gifts, points, cards });
    const a = await analyze(s.catalog, s.scenario);
    row.steps += s.catalog.steps.length / n;
    row.actions += expand(s.catalog, s.scenario).length / n;
    row.benefits += s.catalog.benefits.length / n;
    row.variables += a.stats.variables / n;
    row.safeMs.push(a.stats.ms);
    row.safeOk += Number(a.verdict === 'safe');
    const p = plant(rng(71000 + i), 'rate', { gifts, points, cards });
    const b = await analyze(p.catalog, p.scenario);
    row.loopMs.push(b.stats.ms);
    row.loopOk += Number(b.verdict === 'loop');
    row.gap.push(b.lower / b.upper);
  }
  rows.push(row);
  console.log(JSON.stringify(row));
}
fs.writeFileSync(process.argv[3] ?? 'results/scale.json', JSON.stringify({ rows }, null, 1));
