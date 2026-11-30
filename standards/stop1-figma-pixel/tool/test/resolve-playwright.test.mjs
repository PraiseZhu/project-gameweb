import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { launchChromium } from '../src/resolve-playwright.mjs';

test('launchChromium delegates only the default headless route and retries only an absent shell', async (context) => {
  const tmp = fileURLToPath(new URL('../../../../_tmp/', import.meta.url));
  mkdirSync(tmp, { recursive:true });
  const root = mkdtempSync(join(tmp,'pw-launch-'));
  const pkg = join(root,'node_modules','playwright');
  const bundled = join(root,'chrome');
  const shell = join(root,'chromium_headless_shell-1208','chrome-headless-shell');
  const fallback = join(root,'system-chrome');
  const calls = [];
  const detached = [];
  const closed = [];
  const missing = new Error("browserType.launch: Executable doesn't exist at " + shell + '\ninstall hint');
  const unrelated = new Error('browserType.launch: Target closed\n<launching> ' + shell);
  let failure;
  let sessionFailure;
  let queryFailure;
  let commandLine = [shell,'--headless'];
  let closeFailure;
  const previous = Object.fromEntries(['QA_HIFI_MODULE_ROOT','CHROME_PATH','CI','GITHUB_ACTIONS'].map((key) => [key,process.env[key]]));
  context.after(() => {
    for (const [key,value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete globalThis.stop1LaunchFixture;
    rmSync(root,{ recursive:true,force:true });
  });
  mkdirSync(pkg,{ recursive:true });
  writeFileSync(join(root,'package.json'),'{}');
  writeFileSync(join(pkg,'package.json'),'{"main":"index.cjs"}');
  writeFileSync(join(pkg,'index.cjs'),'module.exports = { chromium: globalThis.stop1LaunchFixture };');
  writeFileSync(bundled,'fixture');
  writeFileSync(fallback,'fixture');
  globalThis.stop1LaunchFixture = {
    executablePath:() => bundled,
    async launch(options) {
      calls.push(options);
      if (!Object.hasOwn(options,'executablePath') && failure) throw failure;
      return {
        async newBrowserCDPSession() {
          if (sessionFailure) throw sessionFailure;
          return {
            async send(command) {
              assert.equal(command,'Browser.getBrowserCommandLine');
              if (queryFailure) throw queryFailure;
              return { arguments:commandLine };
            },
            async detach() { detached.push(true); },
          };
        },
        async close() { closed.push(true); if (closeFailure) throw closeFailure; },
      };
    },
  };
  process.env.QA_HIFI_MODULE_ROOT = root;
  delete process.env.CHROME_PATH;
  process.env.CI = '1';
  const args = ['--fixture'];
  const defaultLaunch = await launchChromium(null,{ args });
  assert.equal(defaultLaunch.executablePath,shell);
  assert.equal(defaultLaunch.modulePath,join(pkg,'index.cjs'));
  assert.deepEqual(calls.splice(0),[{ args:['--no-sandbox','--disable-dev-shm-usage',...args] }]);
  assert.deepEqual(detached,[true]);

  sessionFailure = new Error('CDP session unavailable');
  await assert.rejects(launchChromium(),{ message:/Cannot determine/, cause:sessionFailure });
  assert.equal(detached.length,1);
  sessionFailure = undefined;
  queryFailure = missing;
  await assert.rejects(launchChromium(),{ message:/Cannot determine/, cause:queryFailure });
  queryFailure = undefined;
  for (const invalid of [undefined,[],[''],[' ']]) {
    commandLine = invalid;
    await assert.rejects(launchChromium(),(error) => /Cannot determine/.test(error.message) && /no executable path/.test(error.cause.message));
  }
  assert.equal(closed.length,6);
  assert.equal(detached.length,6);
  assert.ok(calls.splice(0).every((options) => !Object.hasOwn(options,'executablePath')));
  closeFailure = new Error('browser close failed');
  await assert.rejects(launchChromium(),(error) => error instanceof AggregateError
    && /cleanup also failed/.test(error.message) && error.errors[1] === closeFailure);
  assert.equal(closed.length,7);
  assert.equal(calls.splice(0).length,1);
  closeFailure = undefined;
  commandLine = [shell,'--headless'];

  for (const ignoreDefaultArgs of [true,['--enable-automation']]) {
    assert.equal((await launchChromium(null,{ignoreDefaultArgs})).executablePath,bundled);
    assert.deepEqual(calls.splice(0),[{ executablePath:bundled,ignoreDefaultArgs,args:['--no-sandbox','--disable-dev-shm-usage'] }]);
  }

  failure = missing;
  assert.equal((await launchChromium()).executablePath,bundled);
  assert.deepEqual(calls.splice(0).map((options) => options.executablePath),[undefined,bundled]);
  failure = unrelated;
  await assert.rejects(launchChromium(),(error) => error === unrelated);
  assert.equal(calls.splice(0).length,1);

  assert.equal((await launchChromium(null,{ executablePath:fallback })).executablePath,fallback);
  assert.equal((await launchChromium(null,{ headless:false })).executablePath,bundled);
  process.env.CHROME_PATH = fallback;
  assert.equal((await launchChromium()).executablePath,bundled);
  rmSync(bundled);
  assert.equal((await launchChromium()).executablePath,fallback);
  assert.deepEqual(calls.map((options) => options.executablePath),[fallback,bundled,bundled,fallback]);
  assert.equal(calls[1].headless,false);
});
