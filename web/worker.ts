import loadHighs from 'highs';
import type { CaseFile } from '../src/case.ts';
import { setLoader } from '../src/solver.ts';
import { answer } from './compute.ts';

export type Ask = { wasmBinary: Uint8Array; data: CaseFile; full: boolean };

self.onmessage = async ({ data: { wasmBinary, data, full } }: MessageEvent<Ask>) => {
  postMessage({ kind: 'started' });
  try {
    setLoader(() => loadHighs({ wasmBinary }));
    await answer(data, full, (a) => postMessage(a));
  } catch (e) {
    postMessage({ kind: 'error', body: (e as Error).message });
  }
};
