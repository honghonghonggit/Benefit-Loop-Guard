import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';

/** 같은 파일을 여러 스레드로 띄워 일을 나눈다. 결과는 입력 순서대로 돌려준다. */
export async function pool<J, R>(file: string, jobs: J[], label: string): Promise<R[]> {
  const out = new Array<R>(jobs.length);
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.min(availableParallelism(), jobs.length) }, () => new Promise<void>((resolve, reject) => {
      const w = new Worker(file, { workerData: 'pool' });
      const send = () => {
        if (next >= jobs.length) {
          void w.terminate();
          resolve();
          return;
        }
        const i = next++;
        w.postMessage({ i, job: jobs[i] });
      };
      w.on('message', ({ i, result }: { i: number; result: R }) => {
        out[i] = result;
        if (++done % 25 === 0) console.log(`${label} ${done}/${jobs.length}`);
        send();
      });
      w.on('error', reject);
      send();
    })),
  );
  return out;
}

export function serve<J, R>(work: (job: J) => Promise<R>): boolean {
  if (isMainThread || workerData !== 'pool') return false;
  parentPort!.on('message', async ({ i, job }: { i: number; job: J }) => parentPort!.postMessage({ i, result: await work(job) }));
  return true;
}
