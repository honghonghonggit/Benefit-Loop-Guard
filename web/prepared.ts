import fs from 'node:fs';
import type { Analysis } from '../src/analyze.ts';
import type { CaseFile } from '../src/case.ts';
import { answer, judge } from './compute.ts';
import type { Answer } from './compute.ts';

/** 사례 하나의 미리 계산한 답. blocked는 막는 방법마다 다시 판정한 결과다. */
export interface Prepared { answers: Answer[]; blocked: Analysis[] }

/** 준비된 사례는 빌드할 때 계산해 파일에 넣는다. 계산이 막힌 곳에서 열어도 화면이 나오고, 기다리지도 않는다. */
export async function prepare(): Promise<string> {
  const out: Record<string, Prepared> = {};
  for (const f of fs.readdirSync('cases')) {
    const c = JSON.parse(fs.readFileSync(`cases/${f}`, 'utf8')) as CaseFile;
    const p: Prepared = { answers: [], blocked: [] };
    await answer(c, true, (a) => p.answers.push(a));
    for (const a of p.answers) if (a.kind === 'fixes') for (const x of a.body) p.blocked.push(await judge({ ...c, catalog: x.catalog }));
    out[c.title] = p;
  }
  // 증명의 큰 정수는 JSON에 담을 수 없어 끝에 n을 붙인 글자로 바꾼다.
  return JSON.stringify(out, (_, v) => (typeof v === 'bigint' ? `${v}n` : v));
}
