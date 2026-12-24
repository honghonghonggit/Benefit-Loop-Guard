import fs from 'node:fs';
import type { DetectionRow } from './detection.ts';
import type { ExactRow } from './exact.ts';
import type { FixRow } from './fixes.ts';
import { expand } from '../src/catalog.ts';
import { rng, tinyMarket } from './generate.ts';
import type { AblationRow } from './ablation.ts';
import type { ScaleRow } from './scale.ts';
import type { WildRow } from './wild.ts';

/** 결과 파일에서 표를 만든다. 문서의 수치는 손으로 고치지 않는다. */
const read = <T>(f: string): T => JSON.parse(fs.readFileSync(f, 'utf8'));
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(a === b || a === 0 ? 0 : 1)}%` : '-');
const won = (v: number) => Math.round(v).toLocaleString('ko-KR');
const mean = (l: number[]) => l.reduce((s, x) => s + x, 0) / Math.max(1, l.length);
const median = (l: number[]) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)] ?? 0;
const table = (head: string[], rows: (string | number)[][]) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

const kinds: Record<string, string> = { rate: '비율 할인', fixed: '정액 할인', remainder: '잔돈 적립', tier: '전월 실적 필요', cross: '다른 구매로 실적을 채워야 함', pair: '두 회사 혜택이 겹쳐야 함' };
const methods = { ratio: '비율만 보기(벨만-포드)', path: '경로 반복 실행', climb: '언덕 오르기(5초 이상)', ours: '이 프로젝트' } as const;
type M = keyof typeof methods;
const ms = Object.keys(methods) as M[];

const wild = read<{ rows: WildRow[] }>('results/wild.json').rows;
const top = (r: WildRow) => Math.max(...ms.map((m) => r[m].profit));
const loops = wild.filter((r) => top(r) > 0);
const rest = wild.filter((r) => top(r) === 0);
const proven = rest.filter((r) => r.ours.verdict === 'safe');
const wildTable = table(
  ['방법', `고리 발견 (${loops.length}개)`, '찾은 이익 / 증명한 상한', '혼자 가장 큰 이익을 찾은 시장', `고리가 없다고 증명 (${rest.length}개)`],
  ms.map((m) => [
    methods[m], `${loops.filter((r) => r[m].profit > 0).length} (${pct(loops.filter((r) => r[m].profit > 0).length, loops.length)})`, `${(mean(loops.map((r) => r[m].profit / r.ours.upper)) * 100).toFixed(1)}%`,
    `${loops.filter((r) => ms.every((o) => o === m || r[m].profit > r[o].profit)).length}`, m === 'ours' ? `${proven.length} (${pct(proven.length, rest.length)})` : '못 함',
  ]),
);
const summary = table(['방법', '고리 발견', '찾은 이익 / 상한', '나머지에 고리가 없다고 증명'], ms.map((m) => {
  const name = m === 'ours' ? `**${methods[m]}**` : methods[m];
  return [name, `${loops.filter((r) => r[m].profit > 0).length}/${loops.length}`, `${(mean(loops.map((r) => r[m].profit / r.ours.upper)) * 100).toFixed(1)}%`, m === 'ours' ? `${proven.length}/${rest.length}` : '못 함'];
}));
const lost = loops.filter((r) => r.climb.profit > r.ours.profit);
const missed = loops.filter((r) => r.ours.profit <= 0);
const broken = wild.filter((r) => top(r) > r.ours.upper);
const falseAlarm = proven.filter((r) => r.ratio.flagged);

const ab = read<{ rows: AblationRow[] }>('results/ablation.json').rows;
const abLoops = ab.filter((r) => Object.values(r.cells).some((c) => c.profit > 0));
const abTable = table(['단계', `고리 발견 (${abLoops.length}개)`, '찾은 이익 / 상한', '평균 시간'], ([['decode', '상한 해를 거래로 옮기기만'], ['mip', '+ 정수 풀이 3초'], ['improve', '+ 고쳐 보기 12,000번'], ['both', '+ 둘 다 (최종)']] as const).map(([k, name]) => [
  name, abLoops.filter((r) => r.cells[k].profit > 0).length, `${(mean(abLoops.map((r) => r.cells[k].profit / r.upper)) * 100).toFixed(1)}%`, `${(mean(ab.map((r) => r.cells[k].ms)) / 1000).toFixed(1)}초`,
]));

const det = read<{ rows: DetectionRow[] }>('results/detection.json').rows;
const bad = det.filter((r) => r.kind !== 'safe');
const safe = det.filter((r) => r.kind === 'safe');
const byKind = table(['시장', ...ms.map((m) => methods[m])], [
  ...Object.keys(kinds).map((k) => {
    const g = bad.filter((r) => r.kind === k);
    return [`고리: ${kinds[k]}`, ...ms.map((m) => `${g.filter((r) => r[m].profit > 0).length}/${g.length}`)];
  }),
  ['고리 없음: 잘못 울린 경보', ...ms.map((m) => `${safe.filter((r) => r[m].flagged).length}/${safe.length}`)],
  ['고리 없음: 없다고 증명', '못 함', '못 함', '못 함', `${safe.filter((r) => r.ours.verdict === 'safe').length}/${safe.length}`],
]);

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
const names: Record<string, string> = { loop: '고리', safe: '안전', undecided: '보류' };
const scaleTable = table(['행동', '혜택', '기간', '변수', '상한 한 번 증명', '전체 판정', '판정 4개', '찾은 이익 / 상한(고리)'], scale.map((r) => {
  const g = r.cells.filter((c) => c.verdict === 'loop');
  return [Math.round(r.actions), Math.round(r.benefits), `${r.days}일`, won(r.variables), `${(median(r.cells.map((c) => c.boundMs)) / 1000).toFixed(1)}초`, `${(median(r.cells.map((c) => c.ms)) / 1000).toFixed(1)}초`,
    Object.keys(names).map((v) => [v, r.cells.filter((c) => c.verdict === v).length] as const).filter(([, k]) => k).map(([v, k]) => `${names[v]} ${k}`).join(', '), g.length ? `${(mean(g.map((c) => c.lower / c.upper)) * 100).toFixed(1)}%` : '-'];
}));
const cross = read<{ files: number; agreed: number }>('results/crosscheck.json');

const history = [1, 2, 3].map((v) => read<{ rows: DetectionRow[] }>(`results/history/detection-v${v}.json`).rows);
const histTable = table(['버전', '바꾼 것', '전월 실적 고리 발견', '찾은 이익 / 상한'], history.map((rows, i) => {
  const g = rows.filter((r) => r.kind === 'tier');
  return [`v${i + 1}`, ['상한 해를 거래로 옮기고 정수 탐색으로 보완', '실적이 몇 천 원 모자라면 한 번 더 구매', '돈이 모자란 구매를 버리지 않고 가능한 만큼 구매'][i], `${g.filter((r) => r.ours.profit > 0).length}/${g.length}`, `${(mean(g.map((r) => r.ours.profit / r.ours.upper)) * 100).toFixed(1)}%`];
}));

const before = read<{ rows: WildRow[] }>('results/history/wild-v3.json').rows;
const after = read<{ rows: WildRow[] }>('results/history/wild-v4.json').rows;
// 고리가 있는지는 두 번의 실험에서 나온 가장 큰 이익으로 정한다.
const real = before.map((r, i) => Math.max(top(r), top(after[i])) > 0);
const wildHistory = table(['버전', `고리 발견 (${real.filter(Boolean).length}개)`, '찾은 이익 / 상한', '언덕 오르기가 더 번 시장'], [before, after].map((rows, k) => {
  const g = rows.filter((_, i) => real[i]);
  return [`v${k + 3}`, `${g.filter((r) => r.ours.profit > 0).length}`, `${(mean(g.map((r) => r.ours.profit / r.ours.upper)) * 100).toFixed(1)}%`, `${g.filter((r) => r.climb.profit > r.ours.profit).length}`];
}));

const stuck = known.filter((r) => r.verdict === 'undecided');
const poor = stuck.filter((r) => {
  const { catalog, scenario } = tinyMarket(rng(r.seed));
  return expand(catalog, scenario).every((a) => a.step.from !== catalog.cash || a.minUnits * a.step.inLot > scenario.capital);
});

fs.writeFileSync('docs/RESULTS.md', `# 실험 결과

이 문서는 \`npm run docs\`가 results/의 파일로 만든다. 손으로 고치지 않는다.

모든 데이터는 합성이다. 모든 방법에 같은 시장, 같은 자본, 같은 기간을 주고, 찾은 이익은 같은 장부 시뮬레이터로 확인했다. 개발하면서 들여다본 시드는 쓰지 않았다.

## 1. 정답을 모르는 무작위 시장

규칙을 무작위로 뽑은 시장 ${wild.length}개다. 고리를 심지도 않았고 안전하게 만들지도 않아서, 만든 쪽도 고리가 있는지 모른다. 어느 방법이든 장부에서 실제로 돈을 남기면 고리가 있는 시장으로 쳤다.

${wildTable}

- 언덕 오르기는 이 문제에 맞춰 만든 가장 강한 비교 대상이다. 경로 여러 개를 날짜와 금액까지 정해 섞고 조금씩 고친다. 이 프로젝트가 쓴 시간과 5초 중 긴 쪽을 줬다.
- 언덕 오르기가 이 프로젝트보다 더 번 시장은 ${lost.length}개, 이 프로젝트가 고리를 놓친 시장은 ${missed.length}개다.
- 어느 방법도 고리를 못 찾은 ${rest.length}개 중 ${proven.length}개는 없다고 증명했고, ${rest.length - proven.length}개는 판단을 보류했다. 보류한 시장에 고리가 있는지는 모른다.
- 어떤 방법으로 찾은 이익도 증명한 상한을 넘지 않았다(넘은 시장 ${broken.length}개).
- 없다고 증명한 ${proven.length}개 중 ${falseAlarm.length}개에 비율만 보는 방법은 경보를 울렸다.

### 무엇이 효과를 냈나

다른 무작위 시장 ${ab.length}개에서 단계를 빼 가며 쟀다.

${abTable}

### 종류를 정해 심은 고리

어떤 고리를 놓치는지 보려고 종류를 정해 심은 시장이다. 만든 방법 때문에 1번 표보다 쉽다. 안전한 시장은 숨은 가격으로 만들어서 이 프로젝트의 증명 방식에 유리하고, 고리는 경로를 반복 실행해 확인한 것만 써서 경로 반복 실행에 유리하다.

${byKind}

이 쉬운 시장에서는 언덕 오르기도 고리를 모두 찾는다. 이익은 언덕 오르기가 더 많이 찾은 시장이 ${bad.filter((r) => r.climb.profit > r.ours.profit).length}개 있고, 그중 가장 크게 뒤진 곳에서도 언덕 오르기의 ${(Math.min(...bad.map((r) => r.ours.profit / r.climb.profit)) * 100).toFixed(1)}%를 찾았다.

## 2. 전수 탐색한 정답과 비교

3~5일짜리 아주 작은 시장은 가능한 모든 순서를 다 해 볼 수 있다. 전월 실적과 월 한도가 바뀌는 순간도 들어가도록 한 달을 2일로 줄였다. 정답을 아는 상태에서 상한 증명이 틀리지 않는지, 얼마나 자주 결론을 내는지 봤다.

${exact}

보류한 ${stuck.length}개(고리가 있는 시장 포함) 중 ${poor.length}개는 자본이 가장 싼 구매 한 번 값보다도 작은 시장이다. 제약식은 하루 안의 순서를 따지지 않아서, 아직 없는 돈으로 먼저 사고 그날 갚는 계획을 걸러내지 못한다. 나머지는 정해진 시간 안에 증명을 끝내지 못했다.

## 3. 두 언어로 만든 검산기의 비교

탐지기(TypeScript)가 낸 이익과 상한을 Java 검산기가 규칙표에서 다시 계산했다. 무작위 시장 300개와 cases/의 규칙표에서 ${cross.files}개 중 ${cross.agreed}개가 1원까지 같았다. 검산기는 형식 문서만 보고 따로 만들었지만 만든 사람이 같으므로, 같은 오해를 두 번 했을 가능성은 남는다.

## 4. 수정안

평소 소비로 전월 실적을 채우는 고객을 가정했다. 유지율은 가상 고객 구성으로 계산했다. 합성 시장의 새 혜택은 특정 몰의 상품권에만 붙어서 "대상 제외"는 혜택을 없애는 것과 같다. 그래서 유지율이 실제 상품보다 낮게 나온다.

${fixTable}

"평소 실적 0원"을 가정하고 고른 수정안을 실적을 채우는 고객에게 적용해 봤더니 ${naive.length}번(전월 실적이 걸린 시장 ${naive.length / 2}개 × 허용 금액 2가지) 중 ${leaked.length}번이 뚫렸다. 이때 새는 돈의 중앙값은 ${won(median(leaked.map((r) => r.naive!.leak)))}원이다. 그래서 기본 가정을 "실적을 이미 채운 고객"으로 바꿨다.

## 5. 어디서 느려지나

1번과 같은 무작위 시장을 크기와 기간만 키웠다. 크기마다 4개, 한 번에 하나씩 쟀고 표의 시간은 중앙값이다. 이보다 큰 시장은 재지 않았다.

${scaleTable}

## 6. 개선 기록

첫 버전들은 개발용으로 심은 시장 중 전월 실적이 필요한 고리만 따로 본 결과다.

${histTable}

그 뒤 고리를 심지 않은 개발용 무작위 시장 ${before.length}개로 시험하자 v3의 약점이 드러났다. 찾은 계획을 장부에서 조금씩 고쳐 보는 단계를 넣고 같은 시장에서 다시 쟀다. 최종 버전을 처음 보는 시장에서 시험한 성적은 1번 표다.

${wildHistory}
`);

const start = '<!-- results:start -->';
const end = '<!-- results:end -->';
const readme = fs.readFileSync('README.md', 'utf8');
const [head, tail] = readme.split(start);
fs.writeFileSync('README.md', `${head}${start}\n고리를 심지 않고 규칙을 무작위로 뽑은 시장 ${wild.length}개에서 비교했습니다. 어느 방법으로든 고리가 확인된 시장은 ${loops.length}개이고, 언덕 오르기는 이 문제에 맞춰 만든 가장 강한 비교 방법입니다.\n\n${summary}\n\n- 작은 시장 ${known.length}개를 전수 탐색한 정답과 비교했을 때, 상한이 정답보다 낮았던 경우는 ${known.filter((r) => r.upper < r.truth).length}개입니다.\n- Java로 따로 만든 검산기와 ${cross.files}개 중 ${cross.agreed}개의 결과가 1원까지 같았습니다.\n${end}${tail.split(end)[1]}`);
