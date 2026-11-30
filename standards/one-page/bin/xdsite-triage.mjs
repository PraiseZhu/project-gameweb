import { main } from '../src/xdsite/xdsite-record.mjs';

process.exitCode = main('triage',process.argv.slice(2));
