import { readdirSync } from 'node:fs';
import { byteDigest } from '../handoff-check.mjs';
import { put } from '../g-package/assemble-dist.mjs';
import { crc32, validZipPath } from './zip-pack.mjs';

const utf8 = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
const requireZip = (condition, reason) => { if (!condition) throw new Error('ZIP 回验失败：' + reason + '；必须重新验收'); };

export function verifyZip(bytes, expected, extract) {
  const end = bytes.length - 22;
  requireZip(end >= 0 && bytes.readUInt32LE(end) === 0x06054b50 && bytes.readUInt32LE(end + 4) === 0
    && bytes.readUInt16LE(end + 20) === 0,'结束记录缺损或含尾部数据');
  const count = bytes.readUInt16LE(end + 10);
  const start = bytes.readUInt32LE(end + 16);
  requireZip(count && count < 65535 && count === Object.keys(expected).length && bytes.readUInt16LE(end + 8) === count
    && start + bytes.readUInt32LE(end + 12) === end,'条目数或中央目录不符');
  const entries = [];
  const names = new Set();
  const directories = new Map();
  let record = start, local = 0;
  for (let index = 0; index < count; index++) {
    requireZip(record + 46 <= end && bytes.readUInt32LE(record) === 0x02014b50 && bytes.readUInt16LE(record + 4) === 0x314
      && bytes.readUInt16LE(record + 6) === 20 && bytes.readUInt16LE(record + 8) === 0x800 && bytes.readUInt16LE(record + 10) === 0
      && bytes.readUInt32LE(record + 12) === 0x210000 && bytes.readUInt32LE(record + 30) === 0 && bytes.readUInt32LE(record + 34) === 0
      && bytes.readUInt32LE(record + 38) === ((0o100644 << 16) >>> 0) && bytes.readUInt32LE(record + 42) === local,'不支持的条目元数据或权限');
    const size = bytes.readUInt32LE(record + 24);
    const length = bytes.readUInt16LE(record + 28);
    const data = local + 30 + length;
    requireZip(length && record + 46 + length <= end && data + size <= start && size === bytes.readUInt32LE(record + 20)
      && bytes.readUInt32LE(local) === 0x04034b50 && bytes.subarray(local + 4,local + 30).equals(bytes.subarray(record + 6,record + 32)), '本地头与中央目录不一致');
    const nameBytes = bytes.subarray(record + 46,record + 46 + length);
    requireZip(nameBytes.equals(bytes.subarray(local + 30,data)),'条目名称不一致');
    const path = utf8.decode(nameBytes);
    const folded = path.normalize('NFC').toLowerCase();
    requireZip(validZipPath(path) && !names.has(folded) && !directories.has(folded) && Object.hasOwn(expected,path),'不安全、重复或未授权路径：' + path);
    const parts = path.split('/');
    for (let depth = 1; depth < parts.length; depth++) {
      const prefix = parts.slice(0,depth).join('/');
      const key = prefix.normalize('NFC').toLowerCase();
      requireZip(!names.has(key) && (!directories.has(key) || directories.get(key) === prefix),'不安全的目录别名');
      directories.set(key,prefix);
    }
    names.add(folded);
    const payload = bytes.subarray(data,data + size);
    requireZip(crc32(payload) === bytes.readUInt32LE(record + 16) && size === expected[path].bytes
      && byteDigest(payload) === expected[path].sha256,'CRC32 或 SHA-256 不符：' + path);
    entries.push([path,payload]);
    local = data + size;
    record += 46 + length;
  }
  requireZip(local === start && record === end,'目录或数据区含未声明字节');
  if (extract !== undefined) {
    requireZip(readdirSync(extract).length === 0,'解压目录必须为空');
    for (const [path,payload] of entries) put(extract,path,payload);
  }
}
