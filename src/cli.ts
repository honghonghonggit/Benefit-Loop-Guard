import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { analyze, growsForever } from './analyze.ts';
import type { CaseFile } from './case.ts';
import { exportProof } from './export.ts';
import { suggest, without } from './fix.ts';

/** 종료 코드: 0 안전, 1 고리 있음, 2 증명하지 못함, 3 입력 오류. 배포 전 자동 점검에 그대로 쓸 수 있다. */
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { fix: { type: 'boolean' }, json: { type: 'boolean' }, allowance: { type: 'string' }, proof: { type: 'string' } },
});
const won = (n: number) => `${n.toLocaleString('ko-KR')}`;

try {
  if (!positionals[0]) throw new Error('사용법: npm run check -- <규칙 파일.json> [--fix] [--allowance 금액] [--json] [--proof 저장할 파일]');
  const c: CaseFile = JSON.parse(fs.readFileSync(positionals[0], 'utf8'));
  const allowance = values.allowance === undefined ? (c.allowance ?? 0) : Number(values.allowance);
  if (!Number.isSafeInteger(allowance) || allowance < 0) throw new Error('--allowance는 0 이상의 정수여야 합니다');
  const a = await analyze(c.catalog, c.scenario, { allowance });
  if (values.proof) fs.writeFileSync(values.proof, JSON.stringify(exportProof(c.catalog, c.scenario, a)));
  if (values.json) {
    console.log(JSON.stringify({ verdict: a.verdict, lower: a.lower, upper: a.upper, plan: a.plan, parties: a.result.parties }, null, 2));
  } else {
    console.log(`${c.title}`);
    if (a.verdict === 'safe') console.log(`안전: ${c.scenario.days}일 동안 어떤 순서로 해도 이익이 ${won(a.upper)}을 넘지 않음을 증명했습니다.`);
    if (a.verdict === 'undecided') console.log(`판단 보류: 고리는 찾지 못했지만 이익이 최대 ${won(a.upper)}일 가능성을 없애지 못했습니다.`);
    if (a.verdict === 'loop') {
      const forever = await growsForever(c.catalog, c.scenario);
      console.log(`고리 발견: 한 사람이 ${c.scenario.days}일 동안 ${won(a.lower)}을 벌 수 있습니다. (증명한 상한 ${won(a.upper)})`);
      console.log(forever ? '한도가 없어 오래 돌릴수록 손실이 계속 커집니다.' : '월 한도 때문에 한 사람당 손실은 한 달 단위로 멈춥니다.');
      const names = new Map(c.catalog.steps.map((s) => [s.id, s]));
      console.log('\n처음 거래 10개');
      for (const t of a.plan.slice(0, 10)) {
        const s = names.get(t.step)!;
        const claims = t.claims.map((id) => c.catalog.benefits.find((b) => b.id === id)!.name).join(', ');
        console.log(`  ${String(t.day + 1).padStart(2)}일째  ${s.name}  ${won(t.units * s.inLot)} → ${won(t.units * s.outLot - (s.feePerTx ?? 0))}${claims ? `  [${claims}]` : ''}`);
      }
      console.log('\n회사별 손익(액면가 기준)');
      for (const [p, v] of Object.entries(a.result.parties).sort((x, y) => x[1] - y[1])) console.log(`  ${p}  ${won(v)}`);
      if (c.added?.length) {
        const before = await analyze(without(c.catalog, c.added), c.scenario, { allowance });
        console.log(`\n새 혜택을 빼면: ${before.verdict === 'loop' ? `그래도 ${won(before.lower)}의 고리가 있습니다.` : before.verdict === 'safe' ? '고리가 없습니다.' : '판단 보류'}`);
      }
    }
    if (values.fix && a.verdict === 'loop') {
      const impact = await suggest(c.catalog, c.scenario, c.added, a, c.personas ?? [], allowance);
      console.log('\n막는 방법(정상 고객 혜택이 많이 남는 순)');
      for (const f of impact.fixes) console.log(`  ${f.label}  수정 후 상한 ${won(f.upper)}${c.personas ? `, 정상 고객 혜택 ${Math.round(f.kept * 100)}% 유지` : ''}`);
      if (!impact.fixes.length) console.log('  새 혜택 하나만 고쳐서 막는 방법을 찾지 못했습니다.');
    }
  }
  process.exitCode = { safe: 0, loop: 1, undecided: 2 }[a.verdict];
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 3;
}
