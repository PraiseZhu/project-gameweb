import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, readFileSync, readlinkSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function windowsBootIdentity() {
  const command = '(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToFileTimeUtc()';
  const value = execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',timeout:2000,windowsHide:true}).trim();
  return /^\d{15,20}$/.test(value) ? value : '';
}

let bootCache;

function bootIdentity() {
  if (bootCache !== undefined) return bootCache;
  try {
    const value = process.platform === 'darwin' ? execFileSync('/usr/sbin/sysctl',['-n','kern.bootsessionuuid'],{encoding:'utf8',timeout:2000}).trim()
      : process.platform === 'linux' ? readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()
      : process.platform === 'win32' ? windowsBootIdentity() : '';
    const pidSpace = process.platform === 'linux' ? readlinkSync('/proc/self/ns/pid') : '';
    const valid = process.platform === 'win32' ? Boolean(value) : uuid.test(value);
    bootCache = valid ? process.platform + ':' + value.toLowerCase() + ':' + pidSpace : null;
  } catch { bootCache = null; }
  return bootCache;
}

const busy = () => Object.assign(new Error('锁仍在使用，或无法确定原持有者已经退出'),{code:'EEXIST'});

function loadOwner(path) {
  if (!lstatSync(path).isFile()) throw busy();
  const owner = JSON.parse(readFileSync(path,'utf8'));
  if (owner.schema !== 'onepage-local-owner/v1' || !uuid.test(owner.token)
    || !Number.isSafeInteger(owner.pid) || owner.pid < 1 || !(owner.boot === null || typeof owner.boot === 'string')) throw busy();
  return owner;
}

function install(path,owner) {
  const temporary = path + '.install-' + owner.token;
  const fd = openSync(temporary,'wx',0o600);
  try {
    try { writeFileSync(fd,JSON.stringify(owner)); fsyncSync(fd); }
    finally { closeSync(fd); }
    linkSync(temporary,path);
  } finally { unlinkSync(temporary); }
}

function released(path,owner) {
  try {
    const marker = loadOwner(path + '.done');
    if (marker.token !== owner.token || marker.pid !== owner.pid || marker.boot !== owner.boot) throw busy();
    return true;
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function dead(owner,boot) {
  if (!boot || boot !== owner.boot) return false;
  try { process.kill(owner.pid,0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

export function acquireLocalLock(path) {
  const boot = bootIdentity();
  const owner = { schema:'onepage-local-owner/v1',pid:process.pid,boot,token:randomUUID() };
  const name = basename(path);
  const generations = readdirSync(dirname(path)).filter(entry => entry.startsWith(name + '.epoch-'))
    .map(entry => entry.slice(name.length + 7)).filter(value => /^[1-9]\d*$/.test(value)).map(Number);
  const generation = generations.reduce((latest,value) => Math.max(latest,value),0);
  if (!Number.isSafeInteger(generation + 1)) throw busy();
  const latest = generation ? path + '.epoch-' + generation : path;
  let previous;
  try { previous = loadOwner(latest); }
  catch (error) { if (error.code !== 'ENOENT' || generation) throw error; }
  if (previous && !released(latest,previous) && !dead(previous,boot)) throw busy();
  const claim = previous ? path + '.epoch-' + (generation + 1) : path;
  install(claim,owner);
  const scratch = (token) => join(dirname(path),name + '.work-' + token);
  const release = () => install(claim + '.done',owner);
  try {
    if (previous) removeScratch(scratch(previous.token));
  } catch (error) { release(); throw error; }
  return { scratch:scratch(owner.token),release,cleanup:() => removeScratch(scratch(owner.token)) };
}

function removeScratch(path) {
  try { if (!lstatSync(path).isDirectory()) throw busy(); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  rmSync(path,{recursive:true});
}

export function replaceCheckpoint(path,bytes,scratch) {
  const pending = join(scratch,'checkpoint-' + randomUUID());
  const fd = openSync(pending,'wx',0o600);
  try {
    try { writeFileSync(fd,bytes); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(pending,path);
  } finally {
    try { unlinkSync(pending); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
