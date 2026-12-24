import loadHighs from 'highs';
import wasmUrl from '../node_modules/highs/build/highs.wasm?url';
import type { CaseFile } from '../src/case.ts';
import { setLoader } from '../src/solver.ts';
import { answer } from './compute.ts';
import type { Answer } from './compute.ts';
import Solver from './worker.ts?worker&inline';

let solver: Promise<Uint8Array> | null = null;

/** 솔버는 파일 안에 글자로 들어 있다. 주소로 불러오면 막는 환경이 있어 직접 풀어서 쓴다. */
function load(): Promise<Uint8Array> {
  return (solver ??= (async () => {
    if (!wasmUrl.startsWith('data:')) return new Uint8Array(await (await fetch(wasmUrl)).arrayBuffer());
    const text = atob(wasmUrl.slice(wasmUrl.indexOf(',') + 1));
    return Uint8Array.from(text, (c) => c.charCodeAt(0));
  })());
}

/** 앱 안의 미리보기처럼 WebAssembly를 막는 곳에서는 새로 계산할 수 없다. */
export function canCompute(): boolean {
  try {
    return !!new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
  } catch {
    return false;
  }
}

/** 한 번 막힌 작업자는 다시 시도하지 않고 화면에서 바로 계산한다. */
let workerWorks = true;

/** 규칙표 하나를 계산한다. 돌려주는 함수를 부르면 멈춘다. */
export function compute(data: CaseFile, full: boolean, send: (a: Answer) => void, fail: (message: string) => void): () => void {
  let live = true;
  let worker: Worker | null = null;
  let watch = 0;
  const here = async (wasmBinary: Uint8Array) => {
    // 화면을 먼저 그리게 한 박자 쉰다. 계산하는 동안에는 화면이 멈춘다.
    await new Promise((r) => setTimeout(r, 50));
    if (!live) return;
    setLoader(() => loadHighs({ wasmBinary }));
    await answer(data, full, (a) => live && send(a));
  };
  const quit = (e: unknown) => live && fail((e as Error).message);
  void load().then((wasmBinary) => {
    if (!live) return;
    if (!workerWorks) return here(wasmBinary);
    let started = false;
    const fallback = () => {
      if (started || !live) return;
      started = true;
      clearTimeout(watch);
      worker?.terminate();
      workerWorks = false;
      here(wasmBinary).catch(quit);
    };
    try {
      worker = new Solver();
    } catch {
      return fallback();
    }
    worker.onerror = (e) => (started ? quit(new Error(e.message)) : fallback());
    worker.onmessage = ({ data: m }) => {
      if (m.kind === 'started') {
        started = true;
        clearTimeout(watch);
      } else if (m.kind === 'error') quit(new Error(m.body));
      else if (live) send(m);
    };
    // 오류도 없이 조용히 막히는 경우를 대비한다.
    watch = window.setTimeout(fallback, 5000);
    worker.postMessage({ wasmBinary, data, full });
  }).catch(quit);
  return () => {
    live = false;
    clearTimeout(watch);
    worker?.terminate();
  };
}
