import { main } from '../src/g-package/g-package.mjs';

process.exitCode = await main(process.argv.slice(2));
