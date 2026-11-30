import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

export async function interruptedProcess(source,args,observe) {
  const child = spawn(process.execPath,['--input-type=module','-e',source,...args],{stdio:['ignore','pipe','pipe']});
  const closed = once(child,'close');
  const error = [];
  child.stderr.on('data',chunk => error.push(chunk));
  const ready = new Promise((resolve,reject) => {
    child.stdout.once('data',resolve);
    child.once('close',() => reject(new Error('子进程未进入中断点：' + Buffer.concat(error))));
  });
  let timer;
  try {
    const timeout = new Promise((_,reject) => { timer = setTimeout(() => reject(new Error('子进程等待超时')),5000); });
    assert.match((await Promise.race([ready,timeout])).toString(),/^ready\n/);
    await observe();
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
  assert.deepEqual(await closed,[null,'SIGKILL']);
}
