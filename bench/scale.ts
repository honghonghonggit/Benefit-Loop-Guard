import fs from 'node:fs';
import { analyze } from '../src/analyze.ts';
import { expand } from '../src/catalog.ts';
import { rng, wildMarket } from './generate.ts';

/** 어디서 느려지고 판단이 흐려지는지. 시간 측정이라 한 번에 하나씩 돌린다. */
export interface ScaleRow { scale: number; days: number; actions: number; benefits: number; variables: number; cells: { verdict: string; lower: number; upper: number; ms: number; boundMs: number }[] }

const rows: ScaleRow[] = [];
const grid = [[1, 60], [2, 60], [4, 60], [8, 60], [16, 60], [1, 120], [1, 180], [1, 360]];
for (const [scale, days] of process.argv[2] ? grid.filter((_, i) => process.argv[2].split(',').includes(String(i))) : grid) {
  const n = 4;
  const row: ScaleRow = { scale, days, actions: 0, benefits: 0, variables: 0, cells: [] };
  for (let i = 0; i < n; i++) {
    const m = wildMarket(rng(300000 + i), scale, days);
    const bound = await analyze(m.catalog, m.scenario, { boundOnly: true, maxLeaves: 1 });
    const a = await analyze(m.catalog, m.scenario);
    row.actions += expand(m.catalog, m.scenario).length / n;
    row.benefits += m.catalog.benefits.length / n;
    row.variables += a.stats.variables / n;
    row.cells.push({ verdict: a.verdict, lower: a.lower, upper: a.upper, ms: a.stats.ms, boundMs: bound.stats.ms });
  }
  rows.push(row);
  console.log(scale, days, Math.round(row.actions), Math.round(row.variables), row.cells.map((c) => `${c.verdict} ${c.lower}/${c.upper} ${c.ms}ms(${c.boundMs})`).join(' | '));
}
fs.writeFileSync(process.argv[3] ?? 'results/scale.json', JSON.stringify({ rows }, null, 1));
