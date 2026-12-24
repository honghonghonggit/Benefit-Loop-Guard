import type { Analysis } from './analyze.ts';
import type { Duals, Proof } from './certificate.ts';
import { buildModel } from './model.ts';
import type { Catalog, Scenario } from './types.ts';

/** 다른 프로그램이 검산할 수 있는 증명 파일. 모양은 docs/PROOF_FORMAT.md */
export function exportProof(catalog: Catalog, scenario: Scenario, a: Analysis) {
  const model = buildModel(catalog, scenario);
  const names = model.rows.map((r) => r.name);
  if (new Set(names).size !== names.length) throw new Error('식 이름이 겹칩니다');
  const duals = (list: Duals) => Object.fromEntries(list.map(([i, v]) => [names[i], String(v)]));
  const tree = (p: Proof): object => ('duals' in p ? { duals: duals(p.duals) } : { split: model.names[p.split], at: p.at, low: tree(p.low), high: tree(p.high) });
  return { format: 1, catalog, scenario, lower: a.lower, upper: a.upper, plan: a.plan, proof: tree(a.proof) };
}
