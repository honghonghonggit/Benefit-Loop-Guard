import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { rng, tinyMarket, wildMarket } from '../bench/generate.ts';
import { analyze } from '../src/analyze.ts';
import { exportProof } from '../src/export.ts';

const hasJava = spawnSync('java', ['-version']).status === 0;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
type File = ReturnType<typeof exportProof> & { proof: any };

const verify = (docs: object[]): number | null => {
  const files = docs.map((d, i) => {
    const f = path.join(dir, `${i}.json`);
    fs.writeFileSync(f, JSON.stringify(d));
    return f;
  });
  return spawnSync('java', ['verifier/Verifier.java', ...files]).status;
};

describe.skipIf(!hasJava)('Java로 따로 만든 검산기', () => {
  it('무작위 시장 40개의 이익과 상한이 두 구현에서 1원까지 같다', async () => {
    const docs: object[] = [];
    for (let i = 0; i < 40; i++) {
      const m = i % 2 ? wildMarket(rng(5000 + i)) : tinyMarket(rng(6000 + i));
      if (i % 4 === 1) m.scenario.everydaySpend = { c1: 250000 };
      docs.push(exportProof(m.catalog, m.scenario, await analyze(m.catalog, m.scenario, { mipSeconds: 0, tries: 200, proofSeconds: 1 })));
    }
    expect(verify(docs)).toBe(0);
  }, 90000);

  it('조작한 증명은 거절한다', async () => {
    const m = wildMarket(rng(5002));
    const good = exportProof(m.catalog, m.scenario, await analyze(m.catalog, m.scenario, { mipSeconds: 0, tries: 500, proofSeconds: 1 })) as File;
    expect(good.plan.length).toBeGreaterThan(0);
    expect(verify([good])).toBe(0);
    const forge = (change: (d: File) => void): number | null => {
      const d = structuredClone(good);
      change(d);
      return verify([d]);
    };
    expect(forge((d) => (d.lower += 1)), '이익 부풀리기').toBe(1);
    expect(forge((d) => (d.upper -= 1)), '상한 낮추기').toBe(1);
    expect(forge((d) => d.plan.pop()), '거래 빼기').toBe(1);
    expect(forge((d) => (d.catalog.benefits[0].payAsset = 'g1')), '규칙 바꾸기').toBe(1);
    let leaf = good.proof;
    const path: string[] = [];
    while (leaf.low) (path.push('low'), (leaf = leaf.low));
    expect(forge((d) => {
      const at = path.reduce((p, k) => p[k], d.proof);
      const name = Object.keys(at.duals).find((k) => k.startsWith('balance/KRW/'))!;
      at.duals[name] = String(BigInt(at.duals[name]) / 2n);
    }), '쌍대값 바꾸기').toBe(1);
    expect(forge((d) => (d.proof = { split: 'final', at: 0, low: d.proof, high: d.proof })), '정수가 아닌 변수로 나누기').toBe(1);
  }, 60000);
});
