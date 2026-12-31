import { main } from '../src/xdsite/xdsite-record.mjs';

process.exitCode = await main('deploy',process.argv.slice(2));
