import type { Highs } from 'highs';
import type { Bounds } from './certificate.ts';
import type { Model } from './model.ts';

let instance: Highs | null = null;
let loader: () => Promise<Highs> = async () => (await import('highs')).default();

/** 브라우저에서는 wasm 위치를 따로 알려줘야 해서 불러오는 함수를 바꿀 수 있게 둔다. */
export function setLoader(fn: () => Promise<Highs>): void {
  loader = fn;
  instance = null;
}

export interface Solution {
  status: 'optimal' | 'feasible' | 'failed';
  objective: number;
  value: Float64Array;
  dual: Float64Array;
}

export async function solve(
  model: Model,
  opts: { integer: boolean; bounds?: Bounds; elastic?: number; off?: number[]; timeLimit?: number; gap?: number },
): Promise<Solution> {
  instance ??= await loader();
  const highs = instance;
  // 벌점을 내고 한도를 넘거나 없는 돈을 만들어 쓸 수 있게 하는 변수. 해가 없는 경우의 수에서도 쌍대값을 얻기 위해 쓴다.
  const soft = opts.elastic ? model.rows.map((_, i) => i) : [];
  const slack = new Map(soft.map((i, k) => [i, model.names.length + k]));
  const n = model.names.length + slack.size;
  const pad = (v: number) => new Array<number>(slack.size).fill(v);
  const lower = Float64Array.from([...model.lower, ...pad(0)]);
  const upper = Float64Array.from([...model.upper, ...pad(Infinity)], (u) => (Number.isFinite(u) ? u : highs.infinity));
  for (const [j, [lo, hi]] of opts.bounds ?? []) [lower[j], upper[j]] = [lo, hi];
  for (const j of opts.off ?? []) upper[j] = 0;

  // 행마다 계수 크기가 1만 배 넘게 달라서 2의 거듭제곱으로 맞춘다. 쌍대값은 같은 값으로 되돌린다.
  const scale = model.rows.map((r) => 2 ** Math.ceil(Math.log2(Math.max(1, ...r.coef.map(Math.abs)))));
  const starts = new Int32Array(model.rows.length + 1);
  const indices: number[] = [];
  const values: number[] = [];
  model.rows.forEach((r, i) => {
    for (let k = 0; k < r.idx.length; k++) {
      indices.push(r.idx[k]);
      values.push(r.coef[k] / scale[i]);
    }
    if (slack.has(i)) {
      indices.push(slack.get(i)!);
      values.push(-1 / scale[i]);
    }
    starts[i + 1] = indices.length;
  });
  const cost = new Float64Array(n);
  cost[model.final] = 1;
  for (const j of slack.values()) cost[j] = -opts.elastic!;
  const h = highs.createModel({
    numCols: n,
    numRows: model.rows.length,
    sense: highs.constants.objectiveSense.maximize,
    // 자본금을 빼 두지 않으면 허용 오차가 이익이 아니라 자본금 기준으로 잡혀 이익이 작은 고리를 대충 풀고 끝낸다.
    offset: -model.capital,
    colCost: cost,
    colLower: lower,
    colUpper: upper,
    rowLower: Float64Array.from(model.rows, (r, i) => (r.eq ? r.b / scale[i] : -highs.infinity)),
    rowUpper: Float64Array.from(model.rows, (r, i) => r.b / scale[i]),
    matrix: { format: 'csr', numRows: model.rows.length, numCols: n, starts, indices: Int32Array.from(indices), values: Float64Array.from(values) },
    ...(opts.integer ? { integrality: Int32Array.from(model.branch, (v) => (v ? 1 : 0)) } : {}),
  });
  const failed = (): Solution => ({ status: 'failed', objective: 0, value: new Float64Array(n), dual: new Float64Array(model.rows.length) });
  try {
    h.options.set({ output_flag: false, dual_feasibility_tolerance: 1e-9 });
    if (opts.integer) h.options.set({ time_limit: opts.timeLimit ?? 10, mip_rel_gap: opts.gap ?? 0.005 });
    // 드물게 솔버가 수치 오류로 멈춘다. 허용 오차를 풀고 사전 정리 없이 다시 풀고, 그래도 안 되면 못 푼 것으로 친다.
    // 해가 부정확해도 상한은 정수로 다시 계산하므로 틀린 결론이 나오지는 않는다.
    if (!tryRun(h)) {
      h.options.set({ dual_feasibility_tolerance: 1e-7, presolve: 'off' });
      if (!tryRun(h)) return failed();
    }
    const optimal = h.getModelStatus() === highs.constants.modelStatus.optimal;
    // 정수 풀이는 시간이 다 되면 해가 있어도 최적이 아니라고 답하고, 해가 아예 없으면 조회가 실패한다.
    const incumbent = opts.integer && Number(h.info.get('primal_solution_status')) === 2;
    if (!optimal && !incumbent) return failed();
    const s = h.getSolution();
    return {
      status: optimal ? 'optimal' : 'feasible',
      objective: h.getObjectiveValue(),
      value: s.colValue,
      dual: Float64Array.from(s.rowDual, (v, i) => v / scale[i]),
    };
  } finally {
    h.dispose();
  }
}

function tryRun(h: { run(): unknown }): boolean {
  try {
    h.run();
    return true;
  } catch {
    return false;
  }
}
