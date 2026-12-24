import type { Lap } from './story.ts';

const NS = 'http://www.w3.org/2000/svg';
export function add(parent: Element, tag: string, attrs: Record<string, string | number>, text = ''): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text) e.textContent = text;
  parent.append(e);
  return e;
}

/** 그림은 전부 고정된 모양이라 그대로 넣는다. 규칙표에서 온 글자는 여기에 넣지 않는다. */
const edge = 'stroke="#16150f" stroke-width="3" stroke-linejoin="round"';
const art = {
  card: `<g transform="rotate(-6 60 40)"><rect x="8" y="10" width="104" height="64" rx="9" fill="#2f5bea" ${edge}/><path d="M9.500 24h101v12h-101z" fill="#16150f"/><rect x="20" y="46" width="20" height="15" rx="3" fill="#ffd43b" ${edge}/><path d="M74 60h26" stroke="#fff" stroke-width="5" stroke-linecap="round"/></g>`,
  ticket: `<g transform="rotate(4 60 40)"><path d="M8 12h104v18a10 10 0 0 0 0 20v18H8V50a10 10 0 0 0 0-20z" fill="#ff5d48" ${edge}/><path d="M82 14v52" stroke="#16150f" stroke-width="3" stroke-dasharray="5 6"/><path d="M26 32h40M26 46h26" stroke="#fff" stroke-width="7" stroke-linecap="round"/></g>`,
  cash: `<g><rect x="16" y="6" width="98" height="54" rx="4" fill="#4fa36b" ${edge}/><rect x="6" y="18" width="98" height="54" rx="4" fill="#8fd6a4" ${edge}/><circle cx="55" cy="45" r="15" fill="#e6f7ea" ${edge}/><path d="M18 30h10M82 60h10" stroke="#16150f" stroke-width="4" stroke-linecap="round"/></g>`,
  gift: `<g><circle cx="78" cy="48" r="26" fill="#e09a00" ${edge}/><circle cx="46" cy="38" r="30" fill="#ffb300" ${edge}/><circle cx="46" cy="38" r="20" fill="#ffe08a" ${edge}/><path d="M46 28v20M36 38h20" stroke="#16150f" stroke-width="5" stroke-linecap="round"/></g>`,
};

function stop(kind: keyof typeof art, label: string, value: string, low: boolean): HTMLElement {
  const box = document.createElement('div');
  box.className = low ? 'stop low' : 'stop';
  const words = document.createElement('div');
  const b = document.createElement('b');
  b.textContent = value;
  words.append(label, b);
  const pic = document.createElementNS(NS, 'svg');
  pic.setAttribute('viewBox', '0 0 120 80');
  pic.setAttribute('aria-hidden', 'true');
  pic.innerHTML = art[kind];
  box.append(...(low ? [pic, words] : [words, pic]));
  return box;
}

/** 결제한 돈이 한 바퀴 돌아 얼마로 돌아오는지 그린다. */
export function drawStage(stage: HTMLElement, l: Lap, open: boolean, money: (v: number) => string): void {
  const track = add(stage, 'svg', { class: 'track', 'aria-hidden': 'true' });
  const mid = document.createElement('div');
  mid.className = 'mid';
  const b = document.createElement('b');
  const gain = l.back - l.pay;
  b.textContent = `${gain > 0 ? '+' : gain < 0 ? '−' : ''}${money(Math.abs(gain))}`;
  mid.append('한 바퀴 돌 때마다', b);
  const extra = l.gifts.names.length > 1 ? ` 외 ${l.gifts.names.length - 1}개` : '';
  const stops = [
    stop('card', `${l.payWith}${l.payWith === '현금' ? '으로' : '로'} 결제`, `−${money(l.pay)}`, false),
    stop('ticket', `${l.got.asset} 받기`, `${money(l.got.amount)}어치`, false),
    stop('gift', l.gifts.names.length ? `${l.gifts.names[0]}${extra}` : '받을 혜택 없음', l.gifts.amount ? `+${money(l.gifts.amount)}` : money(0), true),
    stop('cash', l.sold.how, `+${money(l.sold.amount)}`, true),
  ];
  stage.replaceChildren(track, stops[0], stops[1], mid, stops[2], stops[3]);

  // 그림 네 개의 가운데를 잇는 길. 막힌 고리는 결제로 돌아가는 쪽을 끊는다.
  const base = stage.getBoundingClientRect();
  const p = stops.map((s) => {
    const r = s.querySelector('svg')!.getBoundingClientRect();
    return { x: r.x - base.x + r.width / 2, y: r.y - base.y + r.height / 2 };
  });
  const [tl, tr, bl, br] = p;
  track.setAttribute('viewBox', `0 0 ${base.width} ${base.height}`);
  const cutY = (tl.y + bl.y) / 2;
  const d = open ? `M${tl.x} ${tl.y}H${tr.x}V${br.y}H${bl.x}Z` : `M${tl.x} ${cutY - 26}V${tl.y}H${tr.x}V${br.y}H${bl.x}V${cutY + 26}`;
  add(track, 'path', { d, class: 'road' });
  // 도는 방향. 끊긴 쪽에는 화살표 대신 가위표를 놓는다.
  const [cx, cy] = [(tl.x + tr.x) / 2, cutY];
  const tips: [number, number, number][] = [[cx, tl.y, 0], [tr.x, cy, 90], [cx, bl.y, 180]];
  if (open) tips.push([tl.x, cy, 270]);
  if (open) add(track, 'path', { d, class: 'flow' });
  else add(track, 'path', { d: `M${tl.x - 14} ${cutY - 14}l28 28m0-28l-28 28`, stroke: '#d42a12', 'stroke-width': 8, 'stroke-linecap': 'round' });
  for (const [x, y, turn] of tips) add(track, 'path', { d: 'M-14 -23L20 0L-14 23z', class: 'tip', transform: `translate(${x} ${y}) rotate(${turn})` });
}

/** 번 돈이 계단처럼 쌓이는 그래프. day까지는 진하게, 그 뒤는 흐리게 그린다. */
export function drawChart(svg: SVGSVGElement, line: number[], upper: number, day: number, money: (v: number) => string): void {
  svg.replaceChildren();
  const W = svg.clientWidth;
  const H = svg.clientHeight;
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  const top = Math.max(upper, ...line, 1);
  const floor = H - 28;
  const x = (d: number) => (d / line.length) * W;
  const y = (v: number) => floor - (Math.max(0, v) / top) * (floor - 34);
  const shape = (to: number) => line.slice(0, to + 1).map((v, d) => `L${x(d)} ${y(v)}L${x(d + 1)} ${y(v)}`).join('');
  add(svg, 'path', { d: `M0 ${floor}${shape(line.length - 1)}L${W} ${floor}z`, fill: 'var(--loss)', opacity: 0.16 });
  add(svg, 'path', { d: `M0 ${floor}${shape(day)}L${x(day + 1)} ${floor}z`, fill: 'var(--loss)' });
  add(svg, 'line', { x1: 0, x2: W, y1: floor, y2: floor, stroke: 'var(--ink)', 'stroke-width': 2 });
  if (upper > 0) {
    add(svg, 'line', { x1: 0, x2: W, y1: y(upper), y2: y(upper), stroke: 'var(--ink)', 'stroke-width': 2, 'stroke-dasharray': '7 6' });
    add(svg, 'text', { x: 0, y: y(upper) - 10, 'font-size': 15, 'font-weight': 500, fill: 'var(--ink)' }, `아무리 잘해도 ${money(upper)}까지`);
  }
  // 며칠 이상 그대로인 구간에는 그때까지 번 돈을 적는다.
  for (let from = 0, d = 1; d <= line.length; d++) {
    if (d < line.length && line[d] === line[from]) continue;
    const wide = x(Math.min(d, day + 1)) - x(from);
    if (wide > 110 && line[from] > top * 0.2) add(svg, 'text', { x: x(from) + 14, y: y(line[from]) + 32, 'font-size': 20, 'font-weight': 700, fill: 'var(--bg)' }, money(line[from]));
    from = d;
  }
  const every = line.length > 40 ? 10 : 5;
  for (let d = 0; d < line.length; d += every) add(svg, 'text', { x: x(d), y: H - 6, 'font-size': 14, fill: 'var(--soft)' }, `${d + 1}일`);
}
