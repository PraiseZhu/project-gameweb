import { main } from '../src/orchestrator/auto-onepage.mjs';

process.exitCode = await main(process.argv.slice(2));
