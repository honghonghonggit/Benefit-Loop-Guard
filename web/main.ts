import type { Analysis } from '../src/analyze.ts';
import type { CaseFile } from '../src/case.ts';
import { validate } from '../src/catalog.ts';
import { verify } from '../src/certificate.ts';
import type { Impact } from '../src/fix.ts';
import { buildModel } from '../src/model.ts';
import type { Benefit } from '../src/types.ts';
import { drawCash, drawRing } from './draw.ts';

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

let current: CaseFile = structuredClone(cases[0]);
let analysis: Analysis | null = null;
let ticket = 0;
let worker = start();
let timer = 0;

function start(): Worker {
  const w = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = ({ data }) => {
    if (data.id === ticket) receive(data.kind, data.body);
  };
  w.onerror = () => fail('계산기를 불러오지 못했습니다. 페이지를 새로 고쳐 주세요.');
  return w;
}

const unit = () => (current.catalog.cash === 'KRW' ? '원' : '센트');
const money = (v: number) => `${n(v)}${unit()}`;

function ask(type: 'analyze' | 'fix'): void {
  // 이전 계산이 아직 돌고 있으면 버리고 새로 시작한다.
  if (ticket && busy) {
    worker.terminate();
    worker = start();
  }
  busy = true;
  worker.postMessage({ id: ++ticket, type, data: current });
}
let busy = false;

function check(delay = 0): void {
  clearTimeout(timer);
  $('hero').className = 'band hero busy';
  $('lead').textContent = '가능한 순서를 모두 따지는 중';
  $('amount').textContent = $('detail').textContent = '';
  $('proof').replaceChildren();
  $('fixes').replaceChildren();
  $<HTMLButtonElement>('findfix').disabled = true;
  ($('json') as HTMLTextAreaElement).value = JSON.stringify(current, null, 2);
  timer = window.setTimeout(() => ask('analyze'), delay);
}

function fail(message: string): void {
  busy = false;
  $('hero').className = 'band hero undecided';
  $('lead').textContent = '검사하지 못했습니다';
  $('detail').textContent = message;
}

function receive(kind: string, body: unknown): void {
  if (kind === 'error') fail(String(body));
  if (kind === 'analysis') show(body as Analysis);
  if (kind === 'context') {
    busy = false;
    const c = body as { forever: boolean; before: string; beforeLower: number };
    const grow = c.forever ? '한도가 없는 고리라 오래 돌릴수록 손실이 계속 커집니다.' : '월 한도에 걸려 한 사람당 손실은 매달 일정한 수준에서 멈춥니다.';
    const cause = c.before === 'safe' ? '새 혜택을 빼면 고리가 사라집니다.' : c.before === 'loop' ? `새 혜택이 없어도 ${money(c.beforeLower)}을 벌 수 있는 고리가 이미 있습니다.` : '';
    $('detail').textContent = `${grow} ${cause}`;
  }
  if (kind === 'progress') $('findfix').textContent = `시험 중: ${body}`;
  if (kind === 'fixes') showFixes(body as Impact);
}

function show(a: Analysis): void {
  analysis = a;
  busy = a.verdict === 'loop';
  const months = current.scenario.days / 30;
  $('hero').className = `band hero ${a.verdict}`;
  $('lead').textContent = a.verdict === 'loop' ? `한 사람이 ${n(months)}달 동안 버는 돈` : a.verdict === 'safe' ? '고리가 없습니다' : '아직 단정할 수 없습니다';
  $('amount').textContent = a.verdict === 'loop' ? money(a.lower) : '';
  $('detail').textContent = a.verdict === 'safe'
    ? `어떤 순서로 거래해도 이익이 ${money(Math.max(0, a.upper))}을 넘지 않는다는 것을 증명했습니다.`
    : a.verdict === 'undecided' ? `고리는 찾지 못했지만 이익이 최대 ${money(a.upper)}일 가능성을 없애지 못했습니다.` : '';
  const box = $('proof');
  box.replaceChildren();
  const top = Math.max(a.upper, a.lower, 1);
  if (a.verdict !== 'safe') for (const [label, v] of [['실제로 돌려 번 돈', a.lower], ['넘을 수 없는 상한', a.upper]] as const) {
    const bar = el('div', '', 'bar');
    const track = el('span');
    const fill = el('i');
    fill.style.width = `${(Math.max(0, v) / top) * 100}%`;
    track.append(fill);
    bar.append(el('span', label), track, el('span', money(v)));
    box.append(bar);
  }
  const button = el('button', '이 브라우저에서 상한 다시 계산');
  button.id = 'reverify';
  button.onclick = () => {
    const t = performance.now();
    const model = buildModel(current.catalog, current.scenario);
    const again = verify(model, a.proof);
    const same = again === a.upper;
    button.replaceWith(el('p', same ? `정수 계산만으로 같은 상한 ${money(again)}이 나왔습니다. 제약식 ${n(model.rows.length)}개, ${Math.round(performance.now() - t)}ms` : `값이 다릅니다: ${money(again)}`));
  };
  box.append(button);
  drawRing($<SVGSVGElement>('ring'), current.catalog, a);
  showRun(a);
  $<HTMLButtonElement>('findfix').disabled = a.verdict !== 'loop' || !current.added.length;
  $('findfix').textContent = a.verdict === 'loop' ? '수정안 찾기' : '막을 고리가 없습니다';
}

function showRun(a: Analysis): void {
  const { catalog, scenario } = current;
  const day = $<HTMLInputElement>('day');
  day.max = String(scenario.days - 1);
  const busiest = a.plan.find((t) => t.claims.some((c) => current.added.includes(c)))?.day ?? 0;
  day.value = String(busiest);
  const render = () => {
    const d = Number(day.value);
    const cash = drawCash($<SVGSVGElement>('cash'), current, a, d);
    $('daylabel').textContent = `${d + 1}일째, 손에 쥔 현금 ${money(cash)}`;
    const steps = new Map(catalog.steps.map((s) => [s.id, s]));
    const list = a.plan.filter((t) => t.day === d).map((t) => {
      const s = steps.get(t.step)!;
      const li = el('li', `${s.name}: ${n(t.units * s.inLot)} → ${n(t.units * s.outLot - (s.feePerTx ?? 0))}`);
      const names = t.claims.map((id) => catalog.benefits.find((b) => b.id === id)!.name).join(', ');
      if (names) li.append(el('small', names));
      return li;
    });
    $('log').replaceChildren(...(list.length ? list : [el('li', a.plan.length ? '이날은 거래가 없습니다.' : '이익이 나는 거래가 없어 돌려 본 거래도 없습니다.')]));
  };
  day.oninput = render;
  render();
  const rows = Object.entries(a.result.parties).filter(([, v]) => v !== 0).sort((x, y) => x[1] - y[1]);
  const max = Math.max(1, ...rows.map(([, v]) => Math.abs(v)));
  $('parties').replaceChildren(...rows.map(([name, v]) => {
    const row = el('div', '', 'party');
    const track = el('span');
    const fill = el('i', '', v < 0 ? 'lost' : '');
    fill.style.width = `${(Math.abs(v) / max) * 100}%`;
    track.append(fill);
    row.append(el('span', name), track, el('b', `${v > 0 ? '+' : ''}${n(v)}`));
    return row;
  }), ...(rows.length ? [el('p', '상품권과 포인트를 액면가로 계산한 값입니다.', 'note')] : [el('p', '손해를 본 회사가 없습니다.')]));
}

function showFixes(impact: Impact): void {
  busy = false;
  $('findfix').textContent = '다시 찾기';
  $<HTMLButtonElement>('findfix').disabled = false;
  const box = $('fixes');
  if (!impact.fixes.length) return box.replaceChildren(el('p', '새 혜택의 조건 하나만 바꿔서는 막을 수 없습니다. 허용 금액을 올리거나 혜택을 다시 설계해야 합니다.'));
  box.replaceChildren(...impact.fixes.map((f) => {
    const row = el('div', '', 'opt');
    const text = el('div');
    text.append(el('strong', f.label), el('small', `수정 후 이익 상한 ${money(Math.max(0, f.upper))}`));
    const meter = el('div', '', 'meter');
    const track = el('span');
    const fill = el('i');
    fill.style.width = `${f.kept * 100}%`;
    track.append(fill);
    meter.append(track, el('b', `${Math.round(f.kept * 100)}%`));
    const use = el('button', '적용');
    use.onclick = () => {
      current = { ...current, catalog: f.catalog };
      controls();
      check();
      $('hero').scrollIntoView({ behavior: 'smooth' });
    };
    if (current.personas?.length) row.append(text, meter, use);
    else row.append(text, el('span'), use);
    return row;
  }));
  if (current.personas?.length) box.append(el('p', '막대는 정상 고객이 받던 새 혜택이 얼마나 남는지입니다. 고객 구성은 가상입니다.', 'note'));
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
    if (r.kind === 'rate') parts.push(slider(`rate-${id}`, '혜택율', r.bp, [0, 2000, 10], (v) => `${v / 100}%`, (v) => change({ reward: { kind: 'rate', bp: v } })));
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
  if (need) who.push(toggle('everyday', `평소 소비로 전월 실적 ${money(need.amount)}을 이미 채움`, (s.everydaySpend?.[need.instrument] ?? 0) >= need.amount, (on) => (s.everydaySpend = on ? { [need.instrument]: need.amount } : {})));
  $('customer').replaceChildren(...who);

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

const select = $<HTMLSelectElement>('case');
select.append(...cases.map((c, i) => new Option(`${c.kind === 'demo' ? '가상' : '실제 사례'}: ${c.title}`, String(i))));
select.onchange = () => {
  current = structuredClone(cases[Number(select.value)]);
  controls();
  check();
};
$('findfix').onclick = () => {
  $<HTMLButtonElement>('findfix').disabled = true;
  ask('fix');
};
$('apply').onclick = () => {
  const err = $('jsonerr');
  err.textContent = '';
  try {
    const next: CaseFile = JSON.parse(($('json') as HTMLTextAreaElement).value);
    validate(next.catalog);
    if (!next.scenario || !Array.isArray(next.added)) throw new Error('scenario와 added가 필요합니다');
    current = next;
    controls();
    check();
    scrollTo({ top: 0, behavior: 'smooth' });
  } catch (e) {
    err.textContent = (e as Error).message;
  }
};
const redraw = new ResizeObserver(() => {
  if (!analysis) return;
  drawRing($<SVGSVGElement>('ring'), current.catalog, analysis);
  drawCash($<SVGSVGElement>('cash'), current, analysis, Number($<HTMLInputElement>('day').value));
});
redraw.observe($('ring'));
controls();
check();
