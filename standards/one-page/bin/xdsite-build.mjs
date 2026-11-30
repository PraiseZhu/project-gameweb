import { main } from '../src/xdsite/xdsite-record.mjs';

process.exitCode = main('build',process.argv.slice(2));
