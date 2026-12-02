#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildDynamicRenamePlan, scanDynamicCandidates } from '../src/onepage/dynamic-wizard.mjs';

const help = `用法：dynamic-wizard.mjs scan|plan --snapshot <JSON> [--sample <JSON>] [--answers <JSON>] [--extra-fields <JSON>] [--config <JSON>] [--page <id>] [--file-key <key>] [--section-id <id>] [--out <新目录>]

scan 列出候选，未回答的项默认静态。--extra-fields 接受补充文字或图片的节点 id 数组。
plan 读取按节点 id 编写的回答，例如
  {"list-id":{"choice":"list","path":"players"},"text-id":{"choice":"dynamic","path":"playerName"}}
  列表可选 static、list、slots。变体可补 property 与 values，如 {"active":"已上线"}。
  有 --sample 时，每项动态回答应明确给出接口路径。无样本时可省略 path，使用建议字段名。
  计划需要真实快照的 fileKey，可从快照读取或用 --file-key 指定。
  将 apply-plan.json 内容粘贴到 Figma 命名插件的高级面板，预览后点击应用。
  binding-config.json 中包含槽位和状态映射，可用于下一次编译。`;
const read = path => path ? JSON.parse(readFileSync(path, 'utf8')) : undefined;
const json = value => JSON.stringify(value, null, 2) + '\n';

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean' }, snapshot: { type: 'string' }, sample: { type: 'string' },
      answers: { type: 'string' }, config: { type: 'string' }, 'extra-fields': { type: 'string' },
      page: { type: 'string' }, 'file-key': { type: 'string' }, 'section-id': { type: 'string' },
      out: { type: 'string' },
    },
  });
  const [command] = positionals;
  if (values.help) {
    console.log(help);
  } else {
    if (positionals.length !== 1 || !['scan', 'plan'].includes(command) || !values.snapshot) throw new Error(help);
    const snapshot = read(values.snapshot);
    const options = {
      apiSample: read(values.sample), answers: read(values.answers), config: read(values.config),
      extraFields: read(values['extra-fields']), requestedNodeId: values.page, fileKey: values['file-key'],
      sectionId: values['section-id'],
    };
    const result = command === 'scan' ? scanDynamicCandidates(snapshot, options) : buildDynamicRenamePlan(snapshot, options);
    if (values.out) {
      if (existsSync(values.out)) throw new Error('输出目录已存在，请指定新目录：' + values.out);
      mkdirSync(values.out, { recursive: true });
      const write = (file, content) => writeFileSync(join(values.out, file), content, { flag: 'wx' });
      if (command === 'scan') {
        write('candidates.json', json(result));
      } else {
        write('renames.md', result.markdown);
        write('preflight.json', json(result.preflight));
        write('binding-config.json', json(result.config));
        if (result.suggested) write('suggested-interface.json', json(result.suggested));
        if (result.plan) write('apply-plan.json', json(result.plan));
      }
    } else {
      process.stdout.write(json(result));
    }
    if (result.preflight && !result.preflight.ok) {
      console.error('动态数据编译预检失败，未生成插件计划。');
      process.exitCode = 1;
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
