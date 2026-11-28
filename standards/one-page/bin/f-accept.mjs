import { main } from '../src/f-accept.mjs';

process.exitCode = await main(process.argv[2],process.argv.slice(3));
