import type { Benefit, Catalog, Instrument, Reward, Scenario, Step } from './types.ts';

/** 단계와 결제 수단을 합친 실제 행동 하나 */
export interface Action {
  key: string;
  step: Step;
  instrument: Instrument | null;
  benefits: Benefit[];
  maxTxPerDay: number;
  minUnits: number;
  countsAsSpend: boolean;
}

export class CatalogError extends Error {}

const DEFAULT_TX_PER_DAY = 10;

function int(value: number | undefined, label: string, min = 0): void {
  if (value === undefined) return;
  if (!Number.isSafeInteger(value) || value < min) throw new CatalogError(`${label}: ${min} 이상의 정수여야 합니다 (${value})`);
}

function unique(ids: string[], label: string): Set<string> {
  const set = new Set(ids);
  if (set.size !== ids.length) throw new CatalogError(`${label}: id가 겹칩니다`);
  return set;
}

export function validate(c: Catalog): void {
  const assets = unique(c.assets.map((a) => a.id), '자산');
  const instruments = unique(c.instruments.map((i) => i.id), '결제 수단');
  const steps = unique(c.steps.map((s) => s.id), '단계');
  unique(c.benefits.map((b) => b.id), '혜택');
  if (!assets.has(c.cash)) throw new CatalogError(`현금 자산 ${c.cash}이 없습니다`);
  const groups = unique((c.capGroups ?? []).map((g) => g.id), '통합 한도');
  for (const g of c.capGroups ?? []) int(g.monthlyCap, `${g.id}.monthlyCap`);
  for (const i of c.instruments) {
    int(i.floatDays, `${i.id}.floatDays`);
    int(i.creditLimit, `${i.id}.creditLimit`);
  }
  for (const s of c.steps) {
    if (!assets.has(s.from) || !assets.has(s.to)) throw new CatalogError(`${s.id}: 없는 자산을 씁니다`);
    if (s.from === s.to) throw new CatalogError(`${s.id}: 같은 자산으로 바꿀 수 없습니다`);
    int(s.inLot, `${s.id}.inLot`, 1);
    int(s.outLot, `${s.id}.outLot`);
    int(s.maxUnits, `${s.id}.maxUnits`, 1);
    int(s.minUnits, `${s.id}.minUnits`, 1);
    int(s.feePerTx, `${s.id}.feePerTx`);
    int(s.maxTxPerDay, `${s.id}.maxTxPerDay`, 1);
    int(s.maxUnitsPerMonth, `${s.id}.maxUnitsPerMonth`);
    int(s.delayDays, `${s.id}.delayDays`);
    if ((s.minUnits ?? 1) > s.maxUnits) throw new CatalogError(`${s.id}: 최소가 최대보다 큽니다`);
    // 수수료가 받는 돈보다 크면 음수 입금이 되므로 애초에 막는다.
    if ((s.minUnits ?? 1) * s.outLot < (s.feePerTx ?? 0)) throw new CatalogError(`${s.id}: 최소 거래에서 수수료가 받는 금액보다 큽니다`);
    if (s.payWith?.length && s.from !== c.cash) throw new CatalogError(`${s.id}: 결제 수단은 현금 단계에만 붙습니다`);
    for (const p of s.payWith ?? []) if (!instruments.has(p)) throw new CatalogError(`${s.id}: 없는 결제 수단 ${p}`);
  }
  for (const b of c.benefits) {
    if (!assets.has(b.payAsset)) throw new CatalogError(`${b.id}: 없는 자산 ${b.payAsset}`);
    for (const p of b.match.instruments ?? []) if (!instruments.has(p)) throw new CatalogError(`${b.id}: 없는 결제 수단 ${p}`);
    for (const s of b.match.steps ?? []) if (!steps.has(s)) throw new CatalogError(`${b.id}: 없는 단계 ${s}`);
    if (b.requiresSpend && !instruments.has(b.requiresSpend.instrument)) throw new CatalogError(`${b.id}: 없는 실적 수단`);
    int(b.requiresSpend?.amount, `${b.id}.requiresSpend`, 1);
    if (b.capGroup && !groups.has(b.capGroup)) throw new CatalogError(`${b.id}: 없는 통합 한도 ${b.capGroup}`);
    const r = b.reward;
    int(r.kind === 'rate' ? r.bp : r.kind === 'fixed' ? r.amount : r.modulus, `${b.id}.reward`, r.kind === 'remainder' ? 2 : 0);
    int(b.minAmount, `${b.id}.minAmount`);
    int(b.perTxCap, `${b.id}.perTxCap`);
    int(b.monthlyCap, `${b.id}.monthlyCap`);
    int(b.monthlyCount, `${b.id}.monthlyCount`);
    int(b.delayDays, `${b.id}.delayDays`);
  }
}

function matches(b: Benefit, step: Step, instrument: Instrument | null): boolean {
  const { instruments, steps, tags, excludeTags } = b.match;
  const own = step.tags ?? [];
  if (instruments && !(instrument && instruments.includes(instrument.id))) return false;
  if (steps && !steps.includes(step.id)) return false;
  if (tags && !tags.some((t) => own.includes(t))) return false;
  if (excludeTags?.some((t) => own.includes(t))) return false;
  return true;
}

export const actionKey = (step: string, instrument: string | null) => (instrument ? `${step}@${instrument}` : step);

export function expand(c: Catalog, scenario: Scenario): Action[] {
  const byId = new Map(c.instruments.map((i) => [i.id, i]));
  const out: Action[] = [];
  for (const step of c.steps) {
    const pays = step.payWith?.length ? step.payWith.map((p) => byId.get(p)!) : [null];
    for (const instrument of pays) {
      out.push({
        key: actionKey(step.id, instrument?.id ?? null),
        step,
        instrument,
        benefits: c.benefits.filter((b) => matches(b, step, instrument)),
        maxTxPerDay: step.maxTxPerDay ?? scenario.defaultTxPerDay ?? DEFAULT_TX_PER_DAY,
        minUnits: step.minUnits ?? 1,
        countsAsSpend: !!instrument && !(instrument.spendExcludeTags ?? []).some((t) => step.tags?.includes(t)),
      });
    }
  }
  return out;
}

function raw(r: Reward, amount: number): number {
  if (r.kind === 'rate') return Math.floor((amount * r.bp) / 10000);
  if (r.kind === 'fixed') return r.amount;
  return amount % r.modulus;
}

/** 거래 하나에서 받는 혜택. 월 한도와 실적은 시뮬레이터가 따로 본다. */
export function rewardPerTx(b: Benefit, amount: number): number {
  if (amount < (b.minAmount ?? 0)) return 0;
  return Math.min(raw(b.reward, amount), b.perTxCap ?? Infinity);
}
