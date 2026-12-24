import loadHighs from 'highs';
import wasmUrl from '../node_modules/highs/build/highs.wasm?url';
import { analyze, growsForever } from '../src/analyze.ts';
import type { CaseFile } from '../src/case.ts';
import { suggest, without } from '../src/fix.ts';
import { setLoader } from '../src/solver.ts';

setLoader(() => loadHighs({ locateFile: () => wasmUrl }));

export type Ask = { id: number; type: 'analyze' | 'fix'; data: CaseFile };

self.onmessage = async ({ data: ask }: MessageEvent<Ask>) => {
  const { id, type, data: c } = ask;
  const send = (kind: string, body: unknown) => postMessage({ id, kind, body });
  try {
    const a = await analyze(c.catalog, c.scenario, { allowance: c.allowance, mipSeconds: 2, proofSeconds: 3, tries: 4000 });
    if (type === 'analyze') {
      send('analysis', a);
      if (a.verdict === 'loop') {
        const before = await analyze(without(c.catalog, c.added), c.scenario, { allowance: c.allowance, mipSeconds: 1, proofSeconds: 2, tries: 2000 });
        send('context', { forever: await growsForever(c.catalog, c.scenario), before: before.verdict, beforeLower: before.lower });
      }
    } else {
      send('fixes', await suggest(c.catalog, c.scenario, c.added, a, c.personas ?? [], c.allowance, (label) => send('progress', label)));
    }
  } catch (e) {
    send('error', (e as Error).message);
  }
};
