#!/usr/bin/env node
import { main } from '../src/c-references.mjs';

process.exit(await main(process.argv.slice(2)));
