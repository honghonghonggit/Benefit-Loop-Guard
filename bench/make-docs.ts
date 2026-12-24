import fs from 'node:fs';
import type { DetectionRow } from './detection.ts';
import type { ExactRow } from './exact.ts';
import type { FixRow } from './fixes.ts';
import type { ScaleRow } from './scale.ts';

/** 결과 파일에서 표를 만든다. 문서의 수치는 손으로 고치지 않는다. */
const read = <T>(f: string): T => JSON.parse(fs.readFileSync(f, 'utf8'));
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(a === b || a === 0 ? 0 : 1)}%` : '-');
const won = (v: number) => Math.round(v).toLocaleString('ko-KR');
const mean = (l: number[]) => l.reduce((s, x) => s + x, 0) / Math.max(1, l.length);
const median = (l: number[]) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] ?? 0;
const table = (head: string[], rows: (string | number)[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

const kinds: Record<string, string> = { rate: '비율 할인', fixed: '정액 할인', remainder: '잔돈 적립', tier: '전월 실적 필요', cross: '다른 구매로 실적을 채워야 함', pair: '두 회사 혜택이 겹쳐야 함' };
const methods = { ratio: '비율만 보기(벨만-포드)', path: '경로 반복 실행', state: '상태 탐색(1만 개)', ours: '이 프로젝트' } as const;
type M = keyof typeof methods;
const ms = Object.keys(methods) as M[];

const det = read<{ perKind: number; size: object; rows: DetectionRow[] }>('results/detection.json');
const bad = det.rows.filter((r) => r.kind !== 'safe');
const safe = det.rows.filter((r) => r.kind === 'safe');
const summary = table(
  ['방법', `고리를 찾아 실제 이익까지 확인 (${bad.length}개)`, `안전한 시장에 잘못 울린 경보 (${safe.length}개)`, '안전하다고 증명', '찾은 이익 / 증명한 상한', '시간 중앙값(안전 / 고리)'],
  ms.map((m) => [
    methods[m],
    `${bad.filter((r) => r[m].profit > 0).length} (${pct(bad.filter((r) => r[m].profit > 0).length, bad.length)})`,
    `${safe.filter((r) => r[m].flagged).length} (${pct(safe.filter((r) => r[m].flagged).length, safe.length)})`,
    m === 'ours' ? `${safe.filter((r) => r.ours.verdict === 'safe').length} (${pct(safe.filter((r) => r.ours.verdict === 'safe').length, safe.length)})` : '못 함',
    `${(mean(bad.map((r) => r[m].profit / r.ours.upper)) * 100).toFixed(1)}%`,
    `${[safe, bad].map((g) => `${Math.round(median(g.map((r) => r[m].ms)))}ms`).join(' / ')}`,
  ]),
);
const byKind = table(['고리 종류', ...ms.map((m) => methods[m])], Object.keys(kinds).map((k) => {
  const g = bad.filter((r) => r.kind === k);
  return [kinds[k], ...ms.map((m) => `${g.filter((r) => r[m].profit > 0).length}/${g.length}`)];
}));
const beaten = bad.filter((r) => Math.max(r.path.profit, r.state.profit, r.ratio.profit) > r.ours.profit);

const ex = read<{ rows: ExactRow[] }>('results/exact.json').rows;
const known = ex.filter((r) => r.truth !== null) as (ExactRow & { truth: number })[];
const pos = known.filter((r) => r.truth > 0);
const zero = known.filter((r) => r.truth === 0);
const exact = table(['항목', '결과'], [
  ['전수 탐색을 끝낸 시장', `${known.length}개 (전체 ${ex.length}개 중. 나머지는 상태가 6만 개를 넘어 제외)`],
  ['찾은 이익 ≤ 정답 ≤ 증명한 상한을 어긴 경우', `${known.filter((r) => r.lower > r.truth || r.upper < r.truth).length}개`],
  ['고리가 있는 시장에서 찾아낸 비율', `${pos.filter((r) => r.lower > 0).length}/${pos.length}`],
  ['찾은 이익이 정답과 1원까지 같은 비율(고리 있는 시장)', `${pos.filter((r) => r.lower === r.truth).length}/${pos.length}`],
  ['고리가 없는 시장을 안전으로 증명: 정수 조건을 나누기 전', `${zero.filter((r) => r.plainUpper <= 0).length}/${zero.length} (${pct(zero.filter((r) => r.plainUpper <= 0).length, zero.length)})`],
  ['고리가 없는 시장을 안전으로 증명: 나눈 뒤', `${zero.filter((r) => r.verdict === 'safe').length}/${zero.length} (${pct(zero.filter((r) => r.verdict === 'safe').length, zero.length)})`],
  ['끝까지 판단을 보류한 시장', `${zero.filter((r) => r.verdict === 'undecided').length}개`],
]);

const fx = read<{ rows: FixRow[] }>('results/fixes.json').rows;
const fixTable = table(['허용 금액(60일)', '막은 시장', '재검사에서 허용 금액을 넘은 경우', '정상 고객 혜택 유지율 중앙값', '1순위로 뽑힌 수정'], [...new Set(fx.map((r) => r.allowance))].map((a) => {
  const g = fx.filter((r) => r.allowance === a);
  const ok = g.filter((r) => r.best);
  const count = new Map<string, number>();
  const names: Record<string, string> = { reward: '혜택 인하', perTxCap: '거래당 한도', monthlyCap: '월 한도', monthlyCount: '월 횟수', exclude: '대상 제외', noStack: '중복 금지', spendExclude: '실적 제외' };
  for (const r of ok) count.set(names[r.best!.kind], (count.get(names[r.best!.kind]) ?? 0) + 1);
  return [`${won(a)}원`, `${ok.length}/${g.length}`, `${ok.filter((r) => r.recheck! > Math.max(a, r.before)).length}`, `${Math.round(median(ok.map((r) => r.best!.kept)) * 100)}%`, [...count].sort((x, y) => y[1] - x[1]).map(([k, v]) => `${k} ${v}`).join(', ')];
}));
const naive = fx.filter((r) => r.naive);
const leaked = naive.filter((r) => r.naive!.leak > r.allowance);

const scale = read<{ rows: ScaleRow[] }>('results/scale.json').rows;
const scaleTable = table(['행동(단계×결제 수단)', '혜택', '변수', '안전 증명 시간', '고리 찾기 시간', '안전 증명', '고리 발견', '찾은 이익 / 상한'], scale.map((r) => [
  Math.round(r.actions), Math.round(r.benefits), won(r.variables), `${(median(r.safeMs) / 1000).toFixed(1)}초`, `${(median(r.loopMs) / 1000).toFixed(1)}초`, `${r.safeOk}/${r.safeMs.length}`, `${r.loopOk}/${r.loopMs.length}`, `${(mean(r.gap) * 100).toFixed(1)}%`,
]));

const history = [1, 2, 3].map((v) => read<{ rows: DetectionRow[] }>(`results/history/detection-v${v}.json`).rows);
const histTable = table(['버전', '바꾼 것', '전월 실적 고리 발견', '찾은 이익 / 상한'], history.map((rows, i) => {
  const g = rows.filter((r) => r.kind === 'tier');
  return [`v${i + 1}`, ['상한 해를 거래로 옮기고 정수 탐색으로 보완', '실적이 몇 천 원 모자라면 한 번 더 구매', '돈이 모자란 구매를 버리지 않고 가능한 만큼 구매'][i], `${g.filter((r) => r.ours.profit > 0).length}/${g.length}`, `${(mean(g.map((r) => r.ours.profit / r.ours.upper)) * 100).toFixed(1)}%`];
}));

fs.writeFileSync('docs/RESULTS.md', `# 실험 결과

이 문서는 \`npm run docs\`가 results/의 파일로 만든다. 손으로 고치지 않는다.

모든 데이터는 합성이다. 모든 방법에 같은 시장, 같은 자본, 같은 60일을 주고, 찾은 이익은 같은 장부 시뮬레이터로 확인했다.

## 1. 고리 탐지

안전한 시장은 자산마다 숨은 가격을 정하고 그 가격으로 이득인 거래가 하나도 없게 만들었다. 고리가 있는 시장은 안전한 시장에 새 혜택을 더하고, 실제로 돌려서 돈이 남는 것을 확인한 것만 썼다.

${summary}

종류별로 찾아낸 수

${byKind}

읽을 때 주의할 점
- 경로 반복 실행은 고리를 심을 때 쓴 확인 방법과 거의 같다. 그래서 단순한 고리는 거의 다 찾는 것이 당연하고, 이 비교는 이 방법에 유리하다.
- 안전한 시장을 만든 방식(숨은 가격)은 이 프로젝트의 증명 방식과 원리가 같아서 이 프로젝트에 유리하다. 이 편향이 없는 비교는 2번이다.
- 다른 방법이 이 프로젝트보다 큰 이익을 찾은 시장이 ${beaten.length}개 있다${beaten.length ? ` (${beaten.map((r) => `시드 ${r.seed}: ${won(Math.max(r.path.profit, r.state.profit, r.ratio.profit))}원 대 ${won(r.ours.profit)}원`).join(', ')})` : ''}. 이 경우에도 고리는 찾았고 증명한 상한은 두 값보다 크다.
- LOOPHOLE 원본은 외부 AI API가 필요해 돌리지 않았다. 상태 탐색은 그 작품 소개에 나온 방식(너비 우선, 상태 1만 개)을 참고해 직접 만든 것이라 LOOPHOLE의 성능으로 읽으면 안 된다.

## 2. 전수 탐색한 정답과 비교

2~4일짜리 아주 작은 시장은 가능한 모든 순서를 다 해 볼 수 있다. 정답을 아는 상태에서 상한 증명이 틀리지 않는지, 얼마나 자주 결론을 내는지 봤다.

${exact}

## 3. 수정안

평소 소비로 전월 실적을 채우는 고객을 가정했다. 유지율은 가상 고객 구성으로 계산했다. 합성 시장의 새 혜택은 특정 몰의 상품권에만 붙어서 "대상 제외"는 혜택을 없애는 것과 같다. 그래서 유지율이 실제 상품보다 낮게 나온다.

${fixTable}

"평소 실적 0원"을 가정하고 고른 수정안을 실적을 채우는 고객에게 적용해 봤더니 ${naive.length}번(전월 실적이 걸린 시장 ${naive.length / 2}개 × 허용 금액 2가지) 중 ${leaked.length}번이 뚫렸다. 이때 새는 돈의 중앙값은 ${won(median(leaked.map((r) => r.naive!.leak)))}원이다. 그래서 기본 가정을 "실적을 이미 채운 고객"으로 바꿨다.

## 4. 시장 크기와 시간

크기마다 안전한 시장 3개와 고리가 있는 시장 3개. 한 번에 하나씩 쟀다.

${scaleTable}

## 5. 개선 기록

개발용 시드에서 전월 실적이 필요한 고리만 따로 본 결과다. 1번 표의 시드와 겹치지 않는다.

${histTable}
`);

const start = '<!-- results:start -->';
const end = '<!-- results:end -->';
const readme = fs.readFileSync('README.md', 'utf8');
const [head, rest] = readme.split(start);
fs.writeFileSync('README.md', `${head}${start}\n${summary}\n\n${known.length}개의 작은 시장을 전수 탐색한 정답과 비교했을 때, 증명한 상한이 정답보다 낮았던 경우는 ${known.filter((r) => r.upper < r.truth).length}개다.\n${end}${rest.split(end)[1]}`);
