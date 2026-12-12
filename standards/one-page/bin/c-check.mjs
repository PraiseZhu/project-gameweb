#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { runCCheck } from '../src/c-check/index.mjs';

try {
  const { values } = parseArgs({ options: { pack: { type: 'string' }, out: { type: 'string' }, 'expect-version': { type: 'string' },
    'scope-version': { type: 'string' }, references: { type: 'string' }, 'references-sha256': { type: 'string' },
    'handoff-pack': { type: 'string' }, 'consumer-contract': { type: 'string' }, waivers: { type: 'string' }, help: { type: 'boolean' } } });
  if (values.help) console.log('c:check --pack <C2> --expect-version <SHA> --scope-version <SHA> --out <证据目录> [--references <索引> --references-sha256 <SHA>] [--handoff-pack <B3 包目录> --consumer-contract <JSON>] [--waivers <豁免JSON>]\n'
    + '  不带 --handoff-pack/--consumer-contract 时 D02/D04/D09/D11/D13 无法独立对账，相应检查记为 not_run，总结论不算通过；结果开头的 notRun 会列出全部未跑的检查项。');
  else {
    let waivers;
    if (values.waivers) {
      const { readFileSync } = await import('node:fs');
      waivers = JSON.parse(readFileSync(values.waivers, 'utf8'));
      if (!Array.isArray(waivers) || !waivers.length) throw new Error('豁免文件必须是非空 JSON 数组');
    }
    const result = await runCCheck({ pack: values.pack, out: values.out, expectVersion: values['expect-version'], scopeVersion: values['scope-version'],
      references: values.references, referencesSha256: values['references-sha256'],
      handoffPack: values['handoff-pack'], consumerContract: values['consumer-contract'], waivers });
    console.log(JSON.stringify(result));
    if (result.status !== 'pass') process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
