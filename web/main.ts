import type { Analysis } from '../src/analyze.ts';
import type { CaseFile } from '../src/case.ts';
import { validate } from '../src/catalog.ts';
import { verify } from '../src/certificate.ts';
import type { Fix } from '../src/fix.ts';
import { buildModel } from '../src/model.ts';
import type { Benefit, Catalog, Tx } from '../src/types.ts';
import { drawChart, drawStage } from './draw.ts';
import { cashValues, earned, lap, typical } from './story.ts';
import type { Values } from './story.ts';
import prepared from 'virtual:prepared';
import type { Answer } from './compute.ts';
import { canCompute, compute } from './engine.ts';
import type { Prepared } from './prepared.ts';

const files = import.meta.glob<CaseFile>('../cases/*.json', { eager: true, import: 'default' });
const cases = Object.values(files).sort((a, b) => (a.kind === b.kind ? a.title.localeCompare(b.title) : a.kind === 'demo' ? -1 : 1));

const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;
const n = (v: number) => v.toLocaleString('ko-KR');
/** 규칙표에서 온 글자는 전부 텍스트로만 넣는다. */
function el(tag: string, text = '', cls = ''): HTMLElement {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

/** 준비된 사례의 답은 파일에 들어 있어서 계산이 막힌 곳에서도 보인다. */
const ready: Record<string, Prepared> = JSON.parse(prepared, (_, v) => (typeof v === 'string' && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v));

let current: CaseFile = structuredClone(cases[0]);
/** 막는 방법을 고르기 전 상태. 고른 뒤에도 원래 고리와 비교하고 되돌릴 수 있게 둔다. */
let base: { analysis: Analysis; catalog: Catalog; values: Values; tx: Tx | null } | null = null;
let fixes: Fix[] | null = null;
let chosen = -1;
let shown: { analysis: Analysis; values: Values; line: number[] } | null = null;
const reverify = $<HTMLButtonElement>('reverify');
/** 조건을 직접 바꾼 뒤에는 원래 혜택을 소개하는 문장이 맞지 않아 쓰지 않는다. */
let edited = false;
let timer = 0;
let playing = 0;
/** 진행 중인 계산을 멈추는 함수. 고른 방법의 계산은 첫 계산이 이어지는 동안에도 할 수 있게 따로 둔다. */
let stop = () => {};
let stopSide = () => {};

/** 달러 사례는 센트로 계산하고 달러로 보여 준다. */
const money = (v: number) => (current.catalog.cash === 'KRW' ? `${n(v)}원` : `${n(v / 100)}달러`);
/** 금액 뒤에 단위에 맞는 조사를 붙인다. */
const won = (v: number, josa: '을' | '이' | '으로') => money(v) + (current.catalog.cash === 'KRW' ? josa : { 을: '를', 이: '가', 으로: '로' }[josa]);
const span = () => {
  const m = current.scenario.days / 30;
  return m === 1 ? '한 달' : m === 2 ? '두 달' : Number.isInteger(m) ? `${m}달` : `${current.scenario.days}일`;
};

/** 지금 규칙표의 답을 지우고 기다리는 화면으로 만든다. */
function reset(): void {
  clearTimeout(timer);
  cancelAnimationFrame(playing);
  stop();
  stopSide();
  base = fixes = null;
  chosen = -1;
  note = '';
  $('hero').className = 'band hero busy';
  $('lead').textContent = '돈이 불어나는 순서를 찾는 중입니다';
  $('detail').textContent = '';
  $('run').hidden = true;
  reverify.disabled = true;
  ($('json') as HTMLTextAreaElement).value = JSON.stringify(current, null, 2);
}

/** 준비된 사례를 연다. 계산하지 않고 파일에 든 답을 바로 보여 준다. */
function open(c: CaseFile): void {
  current = structuredClone(c);
  edited = false;
  tabs();
  controls();
  reset();
  ready[c.title].answers.forEach(receive);
}

/** 규칙을 바꾸면 처음부터 다시 계산한다. */
function check(delay: number): void {
  edited = true;
  $('blocked').textContent = '';
  reset();
  timer = window.setTimeout(() => (stop = compute(current, true, receive, giveUp)), delay);
}

const sorry = '지금 연 창에서는 새로 계산할 수 없어 준비된 결과만 볼 수 있습니다. 파일을 내려받아 Chrome이나 Edge에서 열면 조건도 바꿀 수 있습니다.';

/** 계산에 실패하면 빈 화면 대신 준비된 사례로 돌아간다. */
function giveUp(message: string): void {
  console.error(message);
  open(cases.find((c) => c.title === current.title) ?? cases[0]);
  $('blocked').textContent = canCompute() ? '이 조건은 계산하지 못해 원래 사례로 되돌렸습니다.' : sorry;
}

function receive(m: Answer): void {
  if (m.kind === 'analysis') {
    const a = m.body;
    const values = cashValues(current.catalog, a.plan);
    base = { analysis: a, catalog: current.catalog, values, tx: typical(current.catalog, current.scenario, a.plan, values) };
    show(a, current.catalog);
    choices();
  }
  if (m.kind === 'fixes') {
    fixes = m.body;
    choices();
  }
  if (m.kind === 'context') {
    const c = m.body;
    note = c.forever ? '한도가 없는 고리라 오래 돌릴수록 손실이 계속 커집니다.' : '월 한도에 걸려 멈췄다가, 다음 달에 한도가 풀리면 다시 불어납니다.';
    if (current.scenario.days <= 30 && !c.forever) note = '월 한도에 걸려 한 달에 이만큼에서 멈춥니다.';
    if (c.before === 'loop') note += ` 새 혜택이 없어도 ${won(c.beforeLower, '을')} 벌 수 있는 고리가 이미 있습니다.`;
    if (chosen < 0) $('runnote').textContent = note;
  }
}
let note = '';

function show(a: Analysis, catalog: Catalog): void {
  const { values, tx } = base!;
  shown = { analysis: a, values, line: earned(catalog, current.scenario, a, values) };
  const l = tx && lap(catalog, current.scenario, tx, values);
  const gain = l ? l.back - l.pay : 0;
  $('hero').className = `band hero ${a.verdict}`;
  const lead = $('lead');
  const part = (t: string) => el('span', t);
  if (a.verdict === 'undecided') lead.textContent = '아직 단정할 수 없습니다';
  else if (l && a.verdict === 'loop' && gain > 0) lead.replaceChildren(part(won(l.pay, '을')), ' 쓰면 ', part(won(l.back, '이')), ' 돌아옵니다');
  else if (a.verdict === 'loop') lead.replaceChildren(`${span()} 동안 `, part(won(a.lower, '을')), ' 그냥 가져갑니다');
  else if (l && gain < 0) lead.replaceChildren(part(won(l.pay, '을')), ' 쓰면 ', part(`${money(l.back)}만`), ' 돌아옵니다');
  else lead.textContent = '돈이 남는 순서가 없습니다';
  const top = Math.max(0, a.upper);
  $('detail').textContent = a.verdict === 'loop' ? (edited ? '바꾼 조건에서도 돈이 남습니다.' : current.lead ?? '')
    : a.verdict === 'safe' ? `${chosen >= 0 ? '고리가 끊겼습니다. ' : edited ? '바꾼 조건에서는 고리가 없습니다. ' : `${current.lead ?? ''} `}어떤 순서로 거래해도 ${top ? `${money(top)} 넘게 벌 수 없다는` : '이익이 나지 않는다는'} 것을 증명했습니다.`
      : `고리는 찾지 못했지만, 최대 ${money(top)}까지 벌 가능성을 없애지 못했습니다.`;
  $('stage').replaceChildren();
  if (l) drawStage($('stage'), l, a.verdict === 'loop', money);

  $('run').hidden = a.verdict !== 'loop';
  if (a.verdict === 'loop') {
    const buys = a.plan.filter((t) => catalog.steps.find((s) => s.id === t.step)!.from === catalog.cash).length;
    $('runtitle').textContent = `${span()} 동안 ${n(buys)}번 결제하면 한 사람이 ${won(a.lower, '을')} 가져갑니다`;
    $('runnote').textContent = note;
    run(a, catalog);
  }
  reverify.disabled = false;
  $('again').replaceChildren(reverify);
}

/** 그대로 둘 때와 막는 방법을 나란히 놓고 고르게 한다. */
function choices(): void {
  const box = $('fixes');
  if (base!.analysis.verdict !== 'loop' || !current.added.length) return box.replaceChildren();
  if (!fixes) return box.replaceChildren(el('h3', '어떻게 막을까요?'), el('p', '막는 방법을 찾고 있습니다. 몇 초 걸립니다.', 'wait'));
  if (!fixes.length) return box.replaceChildren(el('h3', '어떻게 막을까요?'), el('p', '새 혜택의 조건 하나만 바꿔서는 막을 수 없습니다. 혜택을 다시 설계해야 합니다.'));
  const people = !!current.personas?.length && fixes.some((f) => f.kept > 0);
  const pick = (label: string, side: string, i: number) => {
    const b = el('button', '', 'pick');
    b.setAttribute('aria-pressed', String(chosen === i));
    b.append(el('span', label), el('small', side));
    b.onclick = () => choose(i);
    return b;
  };
  box.replaceChildren(
    el('h3', '어떻게 막을까요?'),
    pick('그대로 둔다', `손실 ${money(base!.analysis.lower)}`, -1),
    ...fixes.map((f, i) => pick(f.label, people ? `고객 혜택 ${Math.round(f.kept * 100)}% 유지` : '', i)),
    ...(people ? [el('p', '유지 비율은 고리와 상관없는 가상의 일반 고객이 받는 새 혜택 기준입니다.', 'hint')] : []),
  );
}

function choose(i: number): void {
  chosen = i;
  choices();
  cancelAnimationFrame(playing);
  stopSide();
  if (i < 0) show(base!.analysis, base!.catalog);
  else {
    // 막는 방법을 찾을 때 이미 상한을 증명했지만, 화면에서 검산할 수 있게 증명까지 받아 온다.
    const { catalog } = fixes![i];
    if (edited) stopSide = compute({ ...current, catalog }, false, (m) => m.kind === 'analysis' && show(m.body, catalog), giveUp);
    else show(ready[current.title].blocked[i], catalog);
  }
  document.querySelectorAll<HTMLElement>('.pick')[i + 1]?.focus({ preventScroll: true });
  if (innerWidth <= 820) $('hero').scrollIntoView({ behavior: 'smooth' });
}

reverify.onclick = () => {
  const t = performance.now();
  const catalog = chosen < 0 ? base!.catalog : fixes![chosen].catalog;
  const model = buildModel(catalog, current.scenario);
  const again = verify(model, shown!.analysis.proof);
  $('again').textContent = again === shown!.analysis.upper
    ? `정수 계산만으로 같은 상한 ${won(again, '이')} 나왔습니다. 제약식 ${n(model.rows.length)}개를 ${Math.round(performance.now() - t)}ms 만에 확인했습니다.`
    : `값이 다릅니다: ${money(again)}`;
};

function run(a: Analysis, catalog: Catalog): void {
  const day = $<HTMLInputElement>('day');
  const end = current.scenario.days - 1;
  day.max = String(end);
  day.value = String(end);
  const steps = new Map(catalog.steps.map((s) => [s.id, s]));
  const render = () => {
    const d = Number(day.value);
    drawChart($<SVGSVGElement>('chart'), shown!.line, a.upper, d, money);
    $('daylabel').textContent = `${d + 1}일째까지 번 돈 ${money(shown!.line[d])}`;
    $('logtitle').textContent = `${d + 1}일째에 한 일`;
    const list = a.plan.filter((t) => t.day === d).map((t) => {
      const s = steps.get(t.step)!;
      const li = el('li', `${s.name}: ${won(t.units * s.inLot, '을')} ${won(t.units * s.outLot - (s.feePerTx ?? 0), '으로')}`);
      const names = t.claims.map((id) => catalog.benefits.find((b) => b.id === id)!.name).join(', ');
      if (names) li.append(el('small', names));
      return li;
    });
    $('log').replaceChildren(...(list.length ? list : [el('li', '이날은 거래가 없습니다. 위 막대를 움직여 다른 날을 보세요.')]));
  };
  day.oninput = () => {
    cancelAnimationFrame(playing);
    render();
  };
  $('play').onclick = () => {
    cancelAnimationFrame(playing);
    const t0 = performance.now();
    const tick = (t: number) => {
      const d = Math.min(end, Math.floor(((t - t0) / 3500) * end));
      if (Number(day.value) !== d) {
        day.value = String(d);
        render();
      }
      if (d < end) playing = requestAnimationFrame(tick);
    };
    playing = requestAnimationFrame(tick);
  };
  render();
  const rows = Object.entries(a.result.parties).filter(([, v]) => v !== 0).sort((x, y) => x[1] - y[1]);
  const max = Math.max(1, ...rows.map(([, v]) => Math.abs(v)));
  $('parties').replaceChildren(...rows.map(([name, v]) => {
    const row = el('div', '', 'party');
    const track = el('span');
    const fill = el('i', '', v < 0 ? 'lost' : '');
    fill.style.width = `${(Math.abs(v) / max) * 100}%`;
    track.append(fill);
    row.append(el('span', name), track, el('b', `${v > 0 ? '+' : '−'}${money(Math.abs(v))}`));
    return row;
  }), el('p', '상품권과 포인트를 액면가로 계산한 값입니다.', 'note'));
}

function slider(id: string, label: string, value: number, [min, max, step]: [number, number, number], text: (v: number) => string, set: (v: number) => void): HTMLElement {
  const row = el('div', '', 'row');
  const name = el('label', label) as HTMLLabelElement;
  name.htmlFor = id;
  const out = el('b', text(value));
  const input = document.createElement('input');
  Object.assign(input, { type: 'range', id, min: String(min), max: String(Math.max(max, value)), step: String(step), value: String(value) });
  input.oninput = () => {
    out.textContent = text(Number(input.value));
    set(Number(input.value));
    check(350);
  };
  row.append(name, out, input);
  return row;
}

function toggle(id: string, label: string, on: boolean, set: (v: boolean) => void): HTMLElement {
  const row = el('label', '', 'check');
  const input = document.createElement('input');
  Object.assign(input, { type: 'checkbox', id, checked: on });
  input.onchange = () => {
    set(input.checked);
    check(100);
  };
  row.append(input, el('span', label));
  return row;
}

/** 규칙표의 새 혜택에 있는 조건만 조절 막대로 보여 준다. */
function controls(): void {
  const parts: HTMLElement[] = [];
  for (const id of current.added) {
    const b = current.catalog.benefits.find((x) => x.id === id);
    if (!b) continue;
    const change = (patch: Partial<Benefit>) => Object.assign(b, patch);
    parts.push(el('p', b.name, 'name'));
    const r = b.reward;
    if (r.kind === 'rate') parts.push(slider(`rate-${id}`, '혜택률', r.bp, [0, 2000, 10], (v) => `${v / 100}%`, (v) => change({ reward: { kind: 'rate', bp: v } })));
    if (r.kind === 'fixed') parts.push(slider(`fixed-${id}`, '할인액', r.amount, [0, 20000, 100], money, (v) => change({ reward: { kind: 'fixed', amount: v } })));
    const capMax = 30000;
    parts.push(slider(`tx-${id}`, '거래당 한도', b.perTxCap ?? capMax, [0, capMax, 100], (v) => (v >= capMax ? '없음' : money(v)), (v) => change({ perTxCap: v >= capMax ? undefined : v })));
    const monthMax = 200000;
    parts.push(slider(`month-${id}`, '월 한도', b.monthlyCap ?? monthMax, [0, monthMax, 1000], (v) => (v >= monthMax ? '없음' : money(v)), (v) => change({ monthlyCap: v >= monthMax ? undefined : v })));
    const tags = [...new Set(current.catalog.steps.filter((s) => s.from === current.catalog.cash).flatMap((s) => s.tags ?? []))];
    for (const t of tags) {
      parts.push(toggle(`ex-${id}-${t}`, `혜택 대상에서 "${t}" 제외`, !!b.match.excludeTags?.includes(t), (on) => {
        const rest = (b.match.excludeTags ?? []).filter((x) => x !== t);
        change({ match: { ...b.match, excludeTags: on ? [...rest, t] : rest } });
      }));
    }
  }
  $('controls').replaceChildren(...parts);

  const s = current.scenario;
  const who: HTMLElement[] = [
    slider('capital', '굴릴 수 있는 현금', s.capital, [0, 3000000, 100000], money, (v) => (s.capital = v)),
    slider('allowance', '눈감아 줄 금액', current.allowance, [0, 50000, 1000], money, (v) => (current.allowance = v)),
  ];
  const need = current.catalog.benefits.flatMap((b) => (b.requiresSpend ? [b.requiresSpend] : []))[0];
  if (need) who.push(toggle('everyday', `평소 소비로 전월 실적 ${won(need.amount, '을')} 이미 채움`, (s.everydaySpend?.[need.instrument] ?? 0) >= need.amount, (on) => (s.everydaySpend = on ? { [need.instrument]: need.amount } : {})));
  $('customer').replaceChildren(...who);
  if (!canCompute()) {
    for (const x of document.querySelectorAll<HTMLInputElement>('#controls input, #customer input, #json, #apply')) x.disabled = true;
    $('blocked').textContent = sorry;
  }

  const note = $('note');
  note.replaceChildren(current.note);
  if (current.assumed?.length) note.append(` 가정한 값: ${current.assumed.join(', ')}.`);
  for (const url of current.sources ?? []) {
    if (!url.startsWith('https://')) continue;
    const a = el('a', '기사 보기') as HTMLAnchorElement;
    Object.assign(a, { href: url, target: '_blank', rel: 'noreferrer' });
    note.append(' ', a);
  }
}

function tabs(): void {
  $('cases').replaceChildren(...cases.map((c) => {
    const b = el('button', c.label ?? c.title);
    b.setAttribute('aria-pressed', String(c.title === current.title));
    b.onclick = () => {
      if (canCompute()) $('blocked').textContent = '';
      open(c);
    };
    return b;
  }));
}
$('apply').onclick = () => {
  const err = $('jsonerr');
  err.textContent = '';
  try {
    const next: CaseFile = JSON.parse(($('json') as HTMLTextAreaElement).value);
    validate(next.catalog);
    if (!next.scenario || !Array.isArray(next.added)) throw new Error('scenario와 added가 필요합니다');
    current = next;
    tabs();
    controls();
    check(0);
    scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) {
    err.textContent = (e as Error).message;
  }
};
let width = 0;
new ResizeObserver(([e]) => {
  // 높이만 바뀐 것은 다시 그리지 않는다.
  if (e.contentRect.width === width) return;
  width = e.contentRect.width;
  if (shown && base && !$('hero').classList.contains('busy')) show(shown.analysis, chosen < 0 ? base.catalog : fixes![chosen].catalog);
}).observe($('hero'));
open(cases[0]);
