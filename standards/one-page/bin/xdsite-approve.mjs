import { main } from '../src/xdsite/xdsite-record.mjs';

process.exitCode = main('approve',process.argv.slice(2));
