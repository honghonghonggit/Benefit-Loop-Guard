import { analyze } from './analyze.ts';
import type { Analysis } from './analyze.ts';
import { rewardPerTx } from './catalog.ts';
import type { Benefit, Catalog, Scenario } from './types.ts';

/** 혜택을 원래 의도대로 쓰는 고객. 수정안이 이 사람들의 혜택을 얼마나 깎는지 재는 데 쓴다. */
export interface Persona {
  name: string;
  /** 고객 구성비 */
  weight: number;
  purchases: { instrument: string; tags: string[]; amount: number; perMonth: number }[];
}

export interface Fix {
  benefit: string;
  kind: 'exclude' | 'monthlyCap' | 'perTxCap' | 'monthlyCount' | 'reward' | 'noStack' | 'spendExclude';
  label: string;
  catalog: Catalog;
  /** 수정 후에도 증명된 이익 상한 */
  upper: number;
  /** 정상 고객이 받던 이 혜택 중 남는 비율 */
  kept: number;
}

export interface Impact {
  /** 새 혜택이 없을 때의 상한. 이보다 낮게는 만들 수 없다. */
  before: number;
  target: number;
  fixes: Fix[];
}

export function without(catalog: Catalog, ids: string[]): Catalog {
  return { ...catalog, benefits: catalog.benefits.filter((b) => !ids.includes(b.id)) };
}

function edit(catalog: Catalog, id: string, change: (b: Benefit) => Benefit): Catalog {
  return { ...catalog, benefits: catalog.benefits.map((b) => (b.id === id ? change(b) : b)) };
}

function applies(b: Benefit, instrument: string, tags: string[]): boolean {
  if (b.match.steps) return false;
  if (b.match.instruments && !b.match.instruments.includes(instrument)) return false;
  if (b.match.tags && !b.match.tags.some((t) => tags.includes(t))) return false;
  return !b.match.excludeTags?.some((t) => tags.includes(t));
}

/** 정상 고객이 한 달에 받는 혜택의 가중합. 같은 달이 반복된다고 보고 전월 실적을 계산한다. */
export function personaValue(catalog: Catalog, ids: string[], personas: Persona[]): number {
  let total = 0;
  for (const p of personas) {
    const spend = new Map<string, number>();
    for (const x of p.purchases) {
      const ex = catalog.instruments.find((i) => i.id === x.instrument)?.spendExcludeTags ?? [];
      if (!ex.some((t) => x.tags.includes(t))) spend.set(x.instrument, (spend.get(x.instrument) ?? 0) + x.amount * x.perMonth);
    }
    const sum = new Map<string, number>();
    const count = new Map<string, number>();
    const group = new Map<string, number>();
    for (const x of p.purchases) {
      const active = catalog.benefits.filter((b) => applies(b, x.instrument, x.tags) && (!b.requiresSpend || (spend.get(b.requiresSpend.instrument) ?? 0) >= b.requiresSpend.amount));
      for (let k = 0; k < x.perMonth; k++) {
        const groupLeft = (b: Benefit) => (b.capGroup ? catalog.capGroups!.find((g) => g.id === b.capGroup)!.monthlyCap - (group.get(b.capGroup) ?? 0) : Infinity);
        const value = (b: Benefit) => {
          if ((count.get(b.id) ?? 0) >= (b.monthlyCount ?? Infinity)) return 0;
          return Math.min(rewardPerTx(b, x.amount), (b.monthlyCap ?? Infinity) - (sum.get(b.id) ?? 0), groupLeft(b));
        };
        const groups = new Set<string>();
        for (const b of [...active].sort((q, w) => value(w) - value(q))) {
          const v = value(b);
          if (v <= 0 || (b.stackGroup && groups.has(b.stackGroup))) continue;
          if (b.stackGroup) groups.add(b.stackGroup);
          sum.set(b.id, (sum.get(b.id) ?? 0) + v);
          if (b.capGroup) group.set(b.capGroup, (group.get(b.capGroup) ?? 0) + v);
          count.set(b.id, (count.get(b.id) ?? 0) + 1);
        }
      }
    }
    // 중복 금지로 기존 혜택이 줄어드는 것도 손해이므로 전체 혜택을 더한다.
    for (const [id, v] of sum) if (ids.length === 0 || ids.includes(id)) total += v * p.weight;
  }
  return total;
}

/**
 * 새 혜택을 고쳐서 이익 상한을 목표 이하로 내리는 방법들을 찾는다.
 * 숫자 조건은 줄일수록 상한도 줄기 때문에 이분 탐색으로 "막을 수 있는 가장 큰 값"을 찾는다.
 */
export async function suggest(
  catalog: Catalog, scenario: Scenario, added: string[], found: Analysis, personas: Persona[], allowance = 0,
  progress?: (label: string) => void,
): Promise<Impact> {
  const bound = async (c: Catalog) => (await analyze(c, scenario, { boundOnly: true, allowance, maxLeaves: 4 })).upper;
  const before = await bound(without(catalog, added));
  const target = Math.max(allowance, before);
  // 안 막는 수정안도 비교할 수 있게 혜택 전체를 기준으로 삼는다. 새 혜택이 정상 고객에게 준 몫만 분모에 둔다.
  const baseValue = personaValue(without(catalog, added), [], personas);
  const gain = personaValue(catalog, [], personas) - baseValue;
  const kept = (c: Catalog) => (gain > 0 ? Math.max(0, (personaValue(c, [], personas) - baseValue) / gain) : 1);
  const fixes: Fix[] = [];

  const usedSteps = new Set(found.plan.map((t) => t.step));
  const usedTags = [...new Set(catalog.steps.filter((s) => usedSteps.has(s.id)).flatMap((s) => s.tags ?? []))];
  const usedBenefits = new Set(found.plan.flatMap((t) => t.claims));

  for (const id of added) {
    const b = catalog.benefits.find((x) => x.id === id);
    if (!b) continue;
    const tryOnce = async (kind: Fix['kind'], label: string, c: Catalog) => {
      progress?.(label);
      const upper = await bound(c);
      if (upper <= target) fixes.push({ benefit: id, kind, label, catalog: c, upper, kept: kept(c) });
    };
    const search = async (kind: Fix['kind'], from: number, unit: number, make: (v: number) => Catalog, label: (v: number) => string) => {
      progress?.(label(0).replace(/0[^ ]*/, '…'));
      let lo = 0;
      let hi = Math.ceil(from / unit);
      let best: { c: Catalog; upper: number } | null = null;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        const c = make(mid * unit);
        const upper = await bound(c);
        if (upper <= target) {
          lo = mid;
          best = { c, upper };
        } else hi = mid;
      }
      if (best) fixes.push({ benefit: id, kind, label: label(lo * unit), catalog: best.c, upper: best.upper, kept: kept(best.c) });
    };

    const tags = usedTags.filter((t) => catalog.steps.some((s) => usedSteps.has(s.id) && s.tags?.includes(t) && s.from === catalog.cash));
    for (const t of tags) await tryOnce('exclude', `혜택 대상에서 "${t}" 제외`, edit(catalog, id, (x) => ({ ...x, match: { ...x.match, excludeTags: [...(x.match.excludeTags ?? []), t] } })));
    if (b.requiresSpend) {
      const card = b.requiresSpend.instrument;
      for (const t of tags) {
        await tryOnce('spendExclude', `전월 실적에서 "${t}" 제외`, {
          ...catalog,
          instruments: catalog.instruments.map((i) => (i.id === card ? { ...i, spendExcludeTags: [...(i.spendExcludeTags ?? []), t] } : i)),
        });
      }
    }
    const partners = catalog.benefits.filter((x) => x.id !== id && usedBenefits.has(x.id) && !x.stackGroup);
    if (partners.length && !b.stackGroup) {
      const names = partners.map((x) => x.name).join(', ');
      await tryOnce('noStack', `"${names}"와 중복 적용 금지`, {
        ...catalog,
        benefits: catalog.benefits.map((x) => (x.id === id || partners.includes(x) ? { ...x, stackGroup: 'fix' } : x)),
      });
    }
    if (b.reward.kind === 'rate') await search('reward', b.reward.bp, 10, (v) => edit(catalog, id, (x) => ({ ...x, reward: { kind: 'rate', bp: v } })), (v) => `혜택율을 ${v / 100}%로 인하`);
    if (b.reward.kind === 'fixed') await search('reward', b.reward.amount, 100, (v) => edit(catalog, id, (x) => ({ ...x, reward: { kind: 'fixed', amount: v } })), (v) => `할인액을 ${v.toLocaleString('ko-KR')}원으로 인하`);
    const perTx = b.perTxCap ?? (b.reward.kind === 'fixed' ? b.reward.amount : b.reward.kind === 'remainder' ? b.reward.modulus : 20000);
    if (b.reward.kind !== 'fixed') await search('perTxCap', perTx, 100, (v) => edit(catalog, id, (x) => ({ ...x, perTxCap: v })), (v) => `거래당 한도를 ${v.toLocaleString('ko-KR')}원으로 제한`);
    if (target > 0) {
      await search('monthlyCap', b.monthlyCap ?? 200000, 1000, (v) => edit(catalog, id, (x) => ({ ...x, monthlyCap: v })), (v) => `월 한도를 ${v.toLocaleString('ko-KR')}원으로 제한`);
      await search('monthlyCount', b.monthlyCount ?? 20, 1, (v) => edit(catalog, id, (x) => ({ ...x, monthlyCount: v })), (v) => `월 ${v}회까지만 적용`);
    }
  }
  // 새 혜택이 여러 개면 하나만 고쳐서는 남은 혜택이 고리를 유지할 수 있어 함께 고치는 방법도 본다.
  const rates = added.filter((id) => catalog.benefits.find((b) => b.id === id)?.reward.kind === 'rate');
  if (added.length > 1 && rates.length === added.length) {
    let lo = 0;
    let hi = 100;
    let best: { c: Catalog; upper: number } | null = null;
    progress?.('혜택율 함께 인하');
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const c = added.reduce((acc, id) => edit(acc, id, (x) => ({ ...x, reward: { kind: 'rate', bp: Math.floor(((x.reward as { bp: number }).bp * mid) / 100) } })), catalog);
      const upper = await bound(c);
      if (upper <= target) {
        lo = mid;
        best = { c, upper };
      } else hi = mid;
    }
    if (best) fixes.push({ benefit: added.join('+'), kind: 'reward', label: `새 혜택율을 모두 지금의 ${lo}%로 인하`, catalog: best.c, upper: best.upper, kept: kept(best.c) });
  }
  fixes.sort((x, y) => y.kept - x.kept || x.upper - y.upper);
  return { before, target, fixes };
}
