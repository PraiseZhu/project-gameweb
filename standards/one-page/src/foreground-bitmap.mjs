import { spawnSync } from 'node:child_process';

export function readRgba(file) {
  const script = ['import sys', 'from PIL import Image', 'im=Image.open(sys.argv[1]).convert("RGBA")', 'w,h=im.size', 'sys.stdout.buffer.write(w.to_bytes(4,"little")+h.to_bytes(4,"little")+im.tobytes())'].join('\n');
  const proc = spawnSync('python3', ['-c', script, file], { maxBuffer: 80 * 1024 * 1024 });
  if (proc.status !== 0 || !proc.stdout || proc.stdout.length < 8) return null;
  const width = proc.stdout.readUInt32LE(0);
  const height = proc.stdout.readUInt32LE(4);
  const bytes = proc.stdout.subarray(8);
  if (bytes.length !== width * height * 4) return null;
  return { width, height, data: new Uint8ClampedArray(bytes.buffer, bytes.byteOffset, bytes.length) };
}
