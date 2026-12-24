import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyze } from '../src/analyze.ts';
import type { CaseFile } from '../src/case.ts';
import { exportProof } from '../src/export.ts';
import { rng, tinyMarket, wildMarket } from './generate.ts';
import { pool, serve } from './pool.ts';

/** 탐지기의 결과를 증명 파일로 저장하고 Java 검산기에 맡긴다. */
interface Job { dir: string; name: string; seed?: number }

async function work({ dir, name, seed }: Job): Promise<string> {
  const file = path.join(dir, `${name}.json`);
  const c = seed === undefined ? (JSON.parse(fs.readFileSync(`cases/${name}.json`, 'utf8')) as CaseFile) : seed % 2 ? wildMarket(rng(seed)) : tinyMarket(rng(seed));
  if (seed !== undefined && seed % 4 === 1) c.scenario.everydaySpend = { c1: 250000 };
  fs.writeFileSync(file, JSON.stringify(exportProof(c.catalog, c.scenario, await analyze(c.catalog, c.scenario, { mipSeconds: 1, tries: 1000, proofSeconds: 1 }))));
  return file;
}

if (!serve(work)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'crosscheck-'));
  const jobs: Job[] = fs.readdirSync('cases').map((f) => ({ dir, name: f.replace('.json', '') }));
  for (let i = 0; i < 300; i++) jobs.push({ dir, name: `m${i}`, seed: 400000 + i });
  const files = await pool<Job, string>(fileURLToPath(import.meta.url), jobs, '교차 검산');
  let agreed = 0;
  for (const f of files) {
    const r = spawnSync('java', ['verifier/Verifier.java', f]);
    if (r.error) throw r.error;
    if (r.status === 0) agreed++;
    else console.log(String(r.stdout));
  }
  fs.rmSync(dir, { recursive: true });
  fs.writeFileSync('results/crosscheck.json', JSON.stringify({ files: files.length, agreed }));
}
