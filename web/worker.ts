import loadHighs from 'highs';
import wasmUrl from '../node_modules/highs/build/highs.wasm?url';
import { analyze, growsForever } from '../src/analyze.ts';
import type { CaseFile } from '../src/case.ts';
import { suggest, without } from '../src/fix.ts';
import { setLoader } from '../src/solver.ts';

setLoader(() => loadHighs({ locateFile: () => wasmUrl }));

export type Ask = { id: number; data: CaseFile };

/** 판정, 원인, 막는 방법을 끝나는 대로 하나씩 보낸다. */
self.onmessage = async ({ data: { id, data: c } }: MessageEvent<Ask>) => {
  const send = (kind: string, body: unknown) => postMessage({ id, kind, body });
  try {
    const a = await analyze(c.catalog, c.scenario, { allowance: c.allowance, mipSeconds: 2, proofSeconds: 3, tries: 4000 });
    send('analysis', a);
    if (a.verdict !== 'loop') return;
    if (c.added.length) send('fixes', await suggest(c.catalog, c.scenario, c.added, a, c.personas ?? [], c.allowance));
    const before = await analyze(without(c.catalog, c.added), c.scenario, { allowance: c.allowance, mipSeconds: 1, proofSeconds: 2, tries: 2000 });
    send('context', { forever: await growsForever(c.catalog, c.scenario), before: before.verdict, beforeLower: before.lower });
  } catch (e) {
    send('error', (e as Error).message);
  }
};
