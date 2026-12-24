import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { analyze } from '../src/analyze.ts';
import { rng, wildMarket } from './generate.ts';
import { pool, serve } from './pool.ts';

/** 단계를 하나씩 빼 보며 무엇이 이익을 찾는 데 도움이 됐는지 본다. */
export const variants = {
  decode: { mipSeconds: 0, tries: 0 },
  mip: { mipSeconds: 3, tries: 0 },
  improve: { mipSeconds: 0, tries: 12000 },
  both: { mipSeconds: 3, tries: 12000 },
} as const;
export type Variant = keyof typeof variants;
export interface AblationRow { seed: number; upper: number; cells: Record<Variant, { profit: number; ms: number }> }

async function work(seed: number): Promise<AblationRow> {
  const m = wildMarket(rng(seed));
  const cells = {} as AblationRow['cells'];
  let upper = Infinity;
  for (const [name, o] of Object.entries(variants) as [Variant, object][]) {
    const a = await analyze(m.catalog, m.scenario, { ...o, proofSeconds: 1 });
    cells[name] = { profit: a.lower, ms: a.stats.ms };
    upper = Math.min(upper, a.upper);
  }
  return { seed, upper, cells };
}

if (!serve(work)) {
  const n = Number(process.argv[2] ?? 60);
  const base = Number(process.argv[4] ?? 200000);
  const rows = await pool<number, AblationRow>(fileURLToPath(import.meta.url), Array.from({ length: n }, (_, i) => base + i), '단계별');
  fs.writeFileSync(process.argv[3] ?? 'results/ablation.json', JSON.stringify({ rows }, null, 1));
}
