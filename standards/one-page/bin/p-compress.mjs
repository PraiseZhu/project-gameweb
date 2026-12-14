import { parseArgs } from 'node:util';
import { runPCompress } from '../src/p-compress/p-compress.mjs';

export async function main(argv) {
  try {
    const keys = ['approval', 'approval-version', 'check', 'page-pack', 'page-version', 'check-version',
      'scope-version', 'translations', 'output', 'evidence', 'quality', 'budget-bytes', 'python'];
    const { values } = parseArgs({ args: argv, options: { help: { type: 'boolean' },
      ...Object.fromEntries(keys.map((key) => [key, { type: 'string' }])) } });
    if (values.help) {
      console.log('p:compress ' + keys.map((key) => '--' + key + ' <值>').join(' '));
      return 0;
    }
    const options = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()), value]));
    console.log(JSON.stringify(runPCompress(options)));
    return 0;
  } catch (error) {
    console.error(JSON.stringify({ status: 'fail', reason: error.message }));
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
