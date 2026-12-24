import { spawnSync } from 'node:child_process';

// 시간을 재는 scale은 다른 실험과 겹치지 않게 마지막에 혼자 돌린다.
for (const file of ['wild', 'ablation', 'detection', 'exact', 'fixes', 'crosscheck', 'scale']) {
  const r = spawnSync(process.execPath, [`bench/${file}.ts`], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
