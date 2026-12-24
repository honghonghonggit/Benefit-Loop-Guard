import fs from 'node:fs';
import loadHighs from 'highs';
import type { Highs } from 'highs';
import { afterEach, expect, it } from 'vitest';
import { analyze } from '../src/analyze.ts';
import type { CaseFile } from '../src/case.ts';
import { setLoader } from '../src/solver.ts';

const c = JSON.parse(fs.readFileSync('cases/sangtech-46740.json', 'utf8')) as CaseFile;

/** 모델마다 처음 times번은 풀이가 오류를 내는 솔버 */
function broken(times: number): void {
  setLoader(async () => {
    const real = await loadHighs();
    return new Proxy(real, {
      get(t, k) {
        if (k !== 'createModel') return Reflect.get(t, k, t);
        return (spec: Parameters<Highs['createModel']>[0]) => {
          const h = t.createModel(spec);
          let left = times;
          const run = h.run.bind(h);
          h.run = ((...a: Parameters<typeof run>) => {
            if (left-- > 0) throw new Error('run failed');
            return run(...a);
          }) as typeof h.run;
          return h;
        };
      },
    });
  });
}

afterEach(() => setLoader(() => loadHighs()));

it('솔버가 오류를 내면 설정을 바꿔 다시 풀고 같은 결론을 낸다', async () => {
  broken(1);
  expect((await analyze(c.catalog, c.scenario)).verdict).toBe('safe');
});

it('솔버가 계속 실패하면 멈추지 않고 판단을 보류한다', async () => {
  broken(Infinity);
  expect((await analyze(c.catalog, c.scenario, { tries: 100 })).verdict).toBe('undecided');
});
