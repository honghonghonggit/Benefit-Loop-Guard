import { analyze, growsForever } from '../src/analyze.ts';
import type { Analysis } from '../src/analyze.ts';
import type { CaseFile } from '../src/case.ts';
import { suggest, without } from '../src/fix.ts';
import type { Fix } from '../src/fix.ts';

/** 계산이 끝나는 대로 하나씩 나오는 답 */
export type Answer =
  | { kind: 'analysis'; body: Analysis }
  | { kind: 'fixes'; body: Fix[] }
  | { kind: 'context'; body: { forever: boolean; before: string; beforeLower: number } };

export const judge = (c: CaseFile): Promise<Analysis> => analyze(c.catalog, c.scenario, { allowance: c.allowance, mipSeconds: 2, proofSeconds: 3, tries: 4000 });

/** 판정, 막는 방법, 원인 순서로 답한다. 작업자, 화면, 빌드가 같은 함수를 쓴다. */
export async function answer(c: CaseFile, full: boolean, send: (a: Answer) => void): Promise<void> {
  const a = await judge(c);
  send({ kind: 'analysis', body: a });
  if (!full || a.verdict !== 'loop') return;
  if (c.added.length) send({ kind: 'fixes', body: (await suggest(c.catalog, c.scenario, c.added, a, c.personas ?? [], c.allowance)).fixes.slice(0, 3) });
  const before = await analyze(without(c.catalog, c.added), c.scenario, { allowance: c.allowance, mipSeconds: 1, proofSeconds: 2, tries: 2000 });
  send({ kind: 'context', body: { forever: await growsForever(c.catalog, c.scenario), before: before.verdict, beforeLower: before.lower } });
}
