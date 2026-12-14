// 一次性修复脚本（2026-12-14，数据损坏修复）：
// 撤销 08:59 那次跨 run 迁移——右 run 把左 run 的 visibility 答案从
// 1944:12251/13339 改绑到了右 run 的 1944:12322/12814。
// 做法：按 meta.migrations 里的审计记录逆向恢复——逐条 record 把
// answers.locations 与 bindings 的 node:/component: 键改回 from；
// 目标键上由迁移生成的绑定删除（它们本来不属于右 run 节点）；
// 恢复动作追加进 meta.migrations 作为审计记录。不手改 config，全部经由脚本。
// 用法: node tmp/repair-migration.mjs <configPath> [--apply]
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';

const [configPath, ...flags] = process.argv.slice(2);
const apply = flags.includes('--apply');
if (!configPath) { console.error('usage: node tmp/repair-migration.mjs <configPath> [--apply]'); process.exit(1); }

const config = JSON.parse(readFileSync(configPath, 'utf8'));
const migrations = config.meta?.migrations ?? [];
// 受损记录的特征：from 是左 run 节点（1944:12251 / 1944:13339），to 是右 run 同形节点。
// 不硬编码 id——凡 2026-12-14T08:59 的迁移批都按「跨 run 抢答案」处理（该批即事故批次），
// 记录里 from/to 全部逆向恢复。
const DAMAGED_AT = '2026-12-14T08:59:00.360Z';
const damaged = migrations.find((m) => m.at === DAMAGED_AT);
if (!damaged) {
  console.error('未找到受损迁移批次（' + DAMAGED_AT + '）——config 可能已修复或批次时间不同');
  process.exit(2);
}
console.log('受损批次记录数:', damaged.records.length);

const answers = { ...(config.meta?.answers ?? {}) };
const bindings = { ...(config.bindings ?? {}) };
const repairs = [];
for (const rec of damaged.records) {
  const { answerKey, cardId, from, to } = rec;
  const row = answers[answerKey];
  if (!row) { console.log('跳过（答案不存在）:', answerKey); continue; }
  // locations 逆向：to → from
  let touched = false;
  const locs = (row.locations || []).map((loc) => {
    if (loc?.nodeId === to) {
      touched = true;
      return { ...loc, nodeId: from, ref: typeof loc.ref === 'string' && loc.ref.endsWith(to) ? loc.ref.slice(0, loc.ref.length - to.length) + from : loc.ref };
    }
    return loc;
  });
  if (touched) {
    answers[answerKey] = { ...row, locations: locs };
    repairs.push({ answerKey, cardId, action: 'locations-restored', from: to, to: from });
  }
  // bindings 逆向：node:/component: 前缀两种键
  for (const prefix of ['node:', 'component:']) {
    const wrongKey = prefix + to;
    const rightKey = prefix + from;
    if (Object.prototype.hasOwnProperty.call(bindings, wrongKey)) {
      // 目标键上的绑定是迁移写入的（右 run 节点本不该有这条），移回 from。
      if (!Object.prototype.hasOwnProperty.call(bindings, rightKey)) {
        bindings[rightKey] = bindings[wrongKey];
      }
      delete bindings[wrongKey];
      repairs.push({ answerKey, cardId, action: 'binding-restored', key: rightKey, removedKey: wrongKey });
    }
  }
}
if (!repairs.length) {
  console.error('没有可恢复的绑定/位置——config 状态与受损记录不符，请人工核对');
  process.exit(3);
}
console.log('恢复动作:');
for (const r of repairs) console.log(' -', JSON.stringify(r));

const repaired = {
  ...config,
  bindings,
  meta: {
    ...config.meta,
    answers,
    migrations: [
      ...migrations,
      {
        at: new Date().toISOString(),
        repairOf: DAMAGED_AT,
        reason: '跨 run 迁移把左 run 答案改绑到右 run 同形节点（归属闸缺失），按审计记录逆向恢复',
        records: repairs,
      },
    ],
  },
};
if (!apply) {
  console.log('\n[dry-run] 未写文件。加 --apply 执行写入（会先备份）。');
  process.exit(0);
}
copyFileSync(configPath, configPath + '.bak-before-repair');
writeFileSync(configPath, JSON.stringify(repaired, null, 2) + '\n');
console.log('\n已写入', configPath, '（原文件备份为 .bak-before-repair）');
