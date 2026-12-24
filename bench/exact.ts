import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { analyze } from '../src/analyze.ts';
import { exhaustive } from './exhaustive.ts';
import { rng, tinyMarket } from './generate.ts';
import { pool, serve } from './pool.ts';

export interface ExactRow { seed: number; truth: number | null; lower: number; upper: number; verdict: string; ms: number; leaves: number; plainUpper: number }

async function work(seed: number): Promise<ExactRow> {
  const m = tinyMarket(rng(seed));
  const truth = exhaustive(m.catalog, m.scenario, 60000);
  const a = await analyze(m.catalog, m.scenario, { mipSeconds: 1 });
  // 정수 조건을 나누지 않고 상한식을 한 번만 풀었을 때
  const plain = await analyze(m.catalog, m.scenario, { boundOnly: true, maxLeaves: 1 });
  return { seed, truth, lower: a.lower, upper: a.upper, verdict: a.verdict, ms: a.stats.ms, leaves: a.stats.leaves, plainUpper: plain.upper };
}

if (!serve(work)) {
  const n = Number(process.argv[2] ?? 400);
  const rows = await pool<number, ExactRow>(fileURLToPath(import.meta.url), Array.from({ length: n }, (_, i) => 20000 + i), '전수 비교');
  fs.writeFileSync(process.argv[3] ?? 'results/exact.json', JSON.stringify({ rows }, null, 1));
}
