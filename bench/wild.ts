import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { analyze } from '../src/analyze.ts';
import { bellmanFord, enumerate, hillClimb } from './baselines.ts';
import { rng, wildMarket } from './generate.ts';
import { pool, serve } from './pool.ts';

interface Cell { flagged: boolean; profit: number }
export interface WildRow { seed: number; ratio: Cell; path: Cell; climb: Cell & { ms: number }; ours: Cell & { verdict: string; upper: number; ms: number; leaves: number } }

async function work(seed: number): Promise<WildRow> {
  const { catalog, scenario } = wildMarket(rng(seed));
  const a = await analyze(catalog, scenario);
  // 언덕 오르기에는 이 프로젝트가 쓴 시간과 5초 중 긴 쪽을 준다.
  const ms = Math.max(5000, a.stats.ms);
  return {
    seed, ratio: bellmanFord(catalog, scenario), path: enumerate(catalog, scenario), climb: { ...hillClimb(catalog, scenario, ms / 1000, seed), ms },
    ours: { flagged: a.verdict === 'loop', profit: a.lower, verdict: a.verdict, upper: a.upper, ms: a.stats.ms, leaves: a.stats.leaves },
  };
}

if (!serve(work)) {
  const n = Number(process.argv[2] ?? 200);
  const base = Number(process.argv[4] ?? 100000);
  const rows = await pool<number, WildRow>(fileURLToPath(import.meta.url), Array.from({ length: n }, (_, i) => base + i), '무작위 시장');
  fs.writeFileSync(process.argv[3] ?? 'results/wild.json', JSON.stringify({ rows }, null, 1));
}
