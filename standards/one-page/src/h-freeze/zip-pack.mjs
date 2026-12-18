import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { byteDigest } from '../handoff-check.mjs';
import { verifyDeliveryFiles } from '../c-patch-fingerprint.mjs';

const crcTable = Uint32Array.from({length:256}, (_,index) => {
  for (let bit = 0; bit < 8; bit++) index = (index >>> 1) ^ ((index & 1) ? 0xedb88320 : 0);
  return index;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

export function validZipPath(path) {
  return typeof path === 'string' && path.split('/').every(part => part && part !== '.' && part !== '..'
    && !/[\\:\p{Cc}<>"|?*]|[. ]$/u.test(part) && !/^\.|^(?:__macosx|thumbs\.db|desktop\.ini)$/i.test(part)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)) && Buffer.from(path).toString('utf8') === path;
}

export function readZipInput(root, path) {
  if (!validZipPath(path) || !lstatSync(root).isDirectory()) throw new Error('不安全的交付路径');
  let file = root;
  const parts = path.split('/');
  for (const [index,part] of parts.entries()) {
    file = join(file,part);
    const stat = lstatSync(file);
    if (!(index === parts.length - 1 ? stat.isFile() : stat.isDirectory()) || (stat.mode & 0o7000)) throw new Error('仅允许普通交付文件与目录');
  }
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('交付文件类型漂移');
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

export function packZip(root, files, archive) {
  const paths = Object.keys(files).sort();
  if (!paths.length || paths.length >= 65535) throw new Error('ZIP 条目数超出范围');
  if (!lstatSync(root).isDirectory()) throw new Error('不安全的交付路径');
  for (const path of paths) {
    if (!validZipPath(path)) throw new Error('不安全的交付路径');
    let cur = root;
    const parts = path.split('/');
    for (const [index, part] of parts.entries()) {
      cur = join(cur, part);
      let stat;
      try { stat = lstatSync(cur); }
      catch (error) {
        if (error.code === 'ENOENT') break;
        throw error;
      }
      if (!(index === parts.length - 1 ? stat.isFile() : stat.isDirectory()) || (stat.mode & 0o7000)) {
        throw new Error('仅允许普通交付文件与目录');
      }
    }
  }
  verifyDeliveryFiles(root, files, { label: 'H ZIP 打包源目录', messagePrefix: 'ZIP 输入目录漂移' });
  const local = [], central = [];
  let offset = 0;
  for (const path of paths) {
    const bytes = readZipInput(root,path);
    if (bytes.length !== files[path].bytes || byteDigest(bytes) !== files[path].sha256) throw new Error('ZIP 输入漂移：' + path + '；必须重新验收');
    const name = Buffer.from(path);
    if (name.length > 65535 || offset + bytes.length + name.length + 30 >= 0xffffffff) throw new Error('ZIP32 长度超限');
    const crc = crc32(bytes);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(0x800,6);
    header.writeUInt16LE(0x21,12);
    header.writeUInt32LE(crc,14);
    header.writeUInt32LE(bytes.length,18);
    header.writeUInt32LE(bytes.length,22);
    header.writeUInt16LE(name.length,26);
    local.push(header,name,bytes);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(0x314,4);
    header.copy(record,6,4,30);
    record.writeUInt32LE((0o100644 << 16) >>> 0,38);
    record.writeUInt32LE(offset,42);
    central.push(record,name);
    offset += header.length + name.length + bytes.length;
  }
  verifyDeliveryFiles(root, files, { label: 'H ZIP 打包源目录', messagePrefix: 'ZIP 输入目录漂移' });
  const size = central.reduce((sum,part) => sum + part.length,0);
  if (offset + size + 22 >= 0xffffffff) throw new Error('ZIP32 长度超限');
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(paths.length,8);
  end.writeUInt16LE(paths.length,10);
  end.writeUInt32LE(size,12);
  end.writeUInt32LE(offset,16);
  writeFileSync(archive,Buffer.concat([...local,...central,end]),{flag:'wx'});
}
