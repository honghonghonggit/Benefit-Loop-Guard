import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { analyze } from '../src/analyze.ts';
import { bellmanFord, enumerate, hillClimb } from './baselines.ts';
import { KINDS, plant, rng, safeMarket } from './generate.ts';
import type { Kind } from './generate.ts';
import { pool, serve } from './pool.ts';

interface Job { seed: number; kind: Kind | 'safe' }
interface Cell { flagged: boolean; profit: number; ms: number }
export interface DetectionRow { seed: number; kind: Job['kind']; known: number; ratio: Cell; path: Cell; climb: Cell; ours: Cell & { verdict: string; upper: number } }

const size = { gifts: 3, points: 2, cards: 2 };

function timed(fn: () => { flagged: boolean; profit: number }): Cell {
  const t = performance.now();
  return { ...fn(), ms: Math.round((performance.now() - t) * 10) / 10 };
}

async function work({ seed, kind }: Job): Promise<DetectionRow> {
  const r = rng(seed);
  const m = kind === 'safe' ? { ...safeMarket(r, size), known: 0 } : plant(r, kind, size);
  const { catalog, scenario } = m;
  const a = await analyze(catalog, scenario);
  return {
    seed, kind, known: m.known,
    ratio: timed(() => bellmanFord(catalog, scenario)),
    path: timed(() => enumerate(catalog, scenario)),
    climb: timed(() => hillClimb(catalog, scenario, Math.max(5, a.stats.ms / 1000), seed)),
    ours: { flagged: a.verdict === 'loop', profit: a.lower, ms: a.stats.ms, verdict: a.verdict, upper: a.upper },
  };
}

if (!serve(work)) {
  const n = Number(process.argv[2] ?? 20);
  // 개발하면서 들여다본 시드(끝 세 자리 0~7)는 쓰지 않는다.
  const jobs: Job[] = [];
  for (const [k, kind] of KINDS.entries()) for (let i = 0; i < n; i++) jobs.push({ seed: 10000 * (k + 1) + 700 + i, kind });
  for (let i = 0; i < n * KINDS.length; i++) jobs.push({ seed: 90700 + i, kind: 'safe' });
  const rows = await pool<Job, DetectionRow>(fileURLToPath(import.meta.url), jobs, '탐지');
  fs.writeFileSync(process.argv[3] ?? 'results/detection.json', JSON.stringify({ size, perKind: n, rows }, null, 1));
}
