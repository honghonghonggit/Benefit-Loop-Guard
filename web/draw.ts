import type { Analysis } from '../src/analyze.ts';
import type { CaseFile } from '../src/case.ts';
import type { Catalog } from '../src/types.ts';

const NS = 'http://www.w3.org/2000/svg';
const n = (v: number) => v.toLocaleString('ko-KR');
function add(parent: Element, tag: string, attrs: Record<string, string | number>, text = ''): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text) e.textContent = text;
  parent.append(e);
  return e;
}
/** 이름 뒤 괄호 설명은 그림에서 뺀다. */
const short = (s: string) => s.replace(/\(.*?\)/g, '').trim();

/** 자산을 고리로 놓고, 현금 맞은편에서 혜택이 들어오는 모습을 그린다. */
export function drawRing(svg: SVGSVGElement, catalog: Catalog, a: Analysis): void {
  svg.replaceChildren();
  const W = svg.clientWidth;
  const H = svg.clientHeight;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const steps = new Map(catalog.steps.map((s) => [s.id, s]));
  const flows = new Map<string, { from: string; to: string; names: Set<string>; out: number }>();
  for (const t of a.plan) {
    const s = steps.get(t.step)!;
    const key = `${s.from}>${s.to}`;
    const f = flows.get(key) ?? { from: s.from, to: s.to, names: new Set<string>(), out: 0 };
    f.names.add(short(s.name));
    f.out += t.units * s.inLot;
    flows.set(key, f);
  }
  const gifts = new Map<string, { asset: string; name: string; sum: number }>();
  for (const e of a.result.entries) {
    const b = catalog.benefits.find((x) => x.id === e.rule);
    if (!b) continue;
    const g = gifts.get(b.id) ?? { asset: b.payAsset, name: short(b.name), sum: 0 };
    g.sum += e.amount;
    gifts.set(b.id, g);
  }
  // 고리가 없을 때는 규칙표에 있는 길만 흐리게 보여 준다.
  const idle = flows.size === 0;
  if (idle) for (const s of catalog.steps) flows.set(`${s.from}>${s.to}`, { from: s.from, to: s.to, names: new Set([short(s.name)]), out: 0 });

  const used = new Set([...flows.values()].flatMap((f) => [f.from, f.to]));
  const nodes = catalog.assets.filter((x) => used.has(x.id));
  const small = W < 480;
  const R = small ? 34 : 44;
  const rx = W / 2 - R - (small ? 14 : 60);
  const ry = H / 2 - R - 12;
  // 혜택도 고리의 한 자리를 차지하게 해서 현금으로 돌아오는 선과 겹치지 않게 한다.
  const seats: string[] = nodes.map((x) => x.id);
  const source = '받은 혜택';
  if (!idle) seats.splice(Math.ceil((seats.length + 1) / 2), 0, source);
  const at = new Map(seats.map((id, i) => {
    const t = Math.PI + (i / seats.length) * Math.PI * 2;
    return [id, { x: W / 2 + Math.cos(t) * rx, y: H / 2 + Math.sin(t) * ry }];
  }));
  const center = at.get(source) ?? { x: W / 2, y: H / 2 };
  const defs = add(svg, 'defs', {});
  const marker = add(defs, 'marker', { id: 'tip', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 14, markerHeight: 14, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' });
  add(marker, 'path', { d: 'M0 0L10 5L0 10z', fill: 'currentColor' });
  const labels: { x: number; y: number; nx: number; ny: number; lines: string[] }[] = [];

  const most = Math.max(1, ...[...flows.values()].map((f) => f.out));
  for (const f of flows.values()) {
    const p = at.get(f.from)!;
    const q = at.get(f.to)!;
    const dx = q.x - p.x;
    const dy = q.y - p.y;
    const len = Math.hypot(dx, dy) || 1;
    const back = flows.has(`${f.to}>${f.from}`);
    const bend = back ? 0.22 : 0.12;
    const mid = { x: (p.x + q.x) / 2 + (dy / len) * len * bend, y: (p.y + q.y) / 2 - (dx / len) * len * bend };
    const cut = (from: { x: number; y: number }, gap: number) => {
      const l = Math.hypot(mid.x - from.x, mid.y - from.y) || 1;
      return { x: from.x + ((mid.x - from.x) / l) * gap, y: from.y + ((mid.y - from.y) / l) * gap };
    };
    const s = cut(p, R + 2);
    const e = cut(q, R + 5);
    add(svg, 'path', {
      d: `M${s.x} ${s.y}Q${mid.x} ${mid.y} ${e.x} ${e.y}`, fill: 'none', stroke: 'currentColor', 'marker-end': 'url(#tip)',
      'stroke-width': idle ? 1.5 : 2 + (f.out / most) * 7, opacity: idle ? 0.35 : 1,
    });
    const names = [...f.names];
    if (!idle) labels.push({ x: (s.x + 2 * mid.x + e.x) / 4, y: (s.y + 2 * mid.y + e.y) / 4, nx: dy / len, ny: -dx / len, lines: [names.length > 1 ? `${names[0]} 외 ${names.length - 1}` : names[0], n(f.out)] });
  }
  if (!idle) {
    const byAsset = new Map<string, { names: string[]; sum: number }>();
    for (const g of gifts.values()) {
      const x = byAsset.get(g.asset) ?? { names: [], sum: 0 };
      x.names.push(g.name);
      x.sum += g.sum;
      byAsset.set(g.asset, x);
    }
    const total = [...gifts.values()].reduce((s, g) => s + g.sum, 0);
    const r = small ? 38 : 52;
    for (const id of byAsset.keys()) {
      const q = at.get(id);
      if (!q) continue;
      const l = Math.hypot(q.x - center.x, q.y - center.y) || 1;
      const u = { x: (q.x - center.x) / l, y: (q.y - center.y) / l };
      add(svg, 'line', { x1: center.x + u.x * r, y1: center.y + u.y * r, x2: q.x - u.x * (R + 5), y2: q.y - u.y * (R + 5), stroke: '#fff', 'stroke-width': 4, color: '#fff', 'marker-end': 'url(#tipw)' });
    }
    const m2 = add(defs, 'marker', { id: 'tipw', viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 16, markerHeight: 16, markerUnits: 'userSpaceOnUse', orient: 'auto' });
    add(m2, 'path', { d: 'M0 0L10 5L0 10z', fill: '#fff' });
    add(svg, 'circle', { cx: center.x, cy: center.y, r, fill: '#fff' });
    add(svg, 'text', { x: center.x, y: center.y - 6, 'text-anchor': 'middle', 'font-size': 14, fill: '#120502' }, '받은 혜택');
    add(svg, 'text', { x: center.x, y: center.y + 16, 'text-anchor': 'middle', 'font-size': small ? 16 : 19, 'font-weight': 700, fill: '#120502' }, n(total));
  }
  for (const x of nodes) {
    const p = at.get(x.id)!;
    add(svg, 'circle', { cx: p.x, cy: p.y, r: R, fill: 'currentColor', opacity: idle ? 0.75 : 1 });
    const words = short(x.name).length > 5 ? short(x.name).split(' ') : [short(x.name)];
    words.forEach((w, i) => add(svg, 'text', { x: p.x, y: p.y + 5 + (i - (words.length - 1) / 2) * 18, 'text-anchor': 'middle', 'font-size': 14, 'font-weight': 700, class: 'node' }, w));
  }
  for (const l of labels) {
    const w = Math.max(...l.lines.map((t) => [...t].reduce((s, c) => s + (c > '~' ? 13 : 7.5), 0))) + 14;
    // 선이 휘는 바깥쪽으로 밀어 선과 화살촉을 가리지 않게 한다.
    const x = Math.min(W - w / 2 - 2, Math.max(w / 2 + 2, l.x + l.nx * (w / 2 + 4)));
    l.y += l.ny * 24;
    if (Math.abs(x - l.x - l.nx * (w / 2 + 4)) > 4) add(svg, 'rect', { x: x - w / 2, y: l.y - 20, width: w, height: 40, class: 'plate' });
    l.lines.forEach((t, i) => add(svg, 'text', { x, y: l.y - 4 + i * 17, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': i ? 700 : 400, fill: 'currentColor' }, t));
  }
}

/** 날짜별 현금. 고른 날의 현금을 돌려준다. */
export function drawCash(svg: SVGSVGElement, c: CaseFile, a: Analysis, day: number): number {
  svg.replaceChildren();
  const W = svg.clientWidth;
  const H = svg.clientHeight;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const days = c.scenario.days;
  const cash = new Array<number>(days).fill(0);
  for (const e of a.result.entries) if (e.asset === c.catalog.cash && e.settleDay < days) cash[e.settleDay] += e.amount;
  let sum = c.scenario.capital;
  for (let d = 0; d < days; d++) cash[d] = sum += cash[d];
  const top = Math.max(...cash, c.scenario.capital, 1) * 1.05;
  const x = (d: number) => (d / Math.max(1, days)) * W;
  const y = (v: number) => H - 24 - (v / top) * (H - 48);
  let path = `M0 ${H - 24}`;
  cash.forEach((v, d) => (path += `L${x(d)} ${y(v)}L${x(d + 1)} ${y(v)}`));
  add(svg, 'path', { d: `${path}L${W} ${H - 24}z`, fill: 'var(--field)' });
  add(svg, 'path', { d: path.replace(/^M\S+ \S+L/, 'M'), fill: 'none', stroke: 'var(--ink)', 'stroke-width': 2 });
  add(svg, 'line', { x1: 0, x2: W, y1: y(c.scenario.capital), y2: y(c.scenario.capital), stroke: 'var(--soft)', 'stroke-dasharray': '4 4' });
  add(svg, 'text', { x: W - 4, y: y(c.scenario.capital) + 18, 'text-anchor': 'end', 'font-size': 13, fill: 'var(--soft)' }, `시작할 때 ${n(c.scenario.capital)}`);
  add(svg, 'rect', { x: x(day), y: 0, width: Math.max(3, W / days), height: H - 24, fill: 'var(--hot)', opacity: 0.85 });
  for (let d = 0; d < days; d += 10) add(svg, 'text', { x: x(d) + 2, y: H - 6, 'font-size': 13, fill: 'var(--soft)' }, `${d + 1}일`);
  return cash[day];
}
