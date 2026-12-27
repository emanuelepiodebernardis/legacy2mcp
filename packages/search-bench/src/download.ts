// A file fetched once into the cache and used only if its SHA-256 matches, fresh or cached.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function download(address: string, sha256: string, file: URL | string): Promise<Buffer> {
  const path = typeof file === 'string' ? file : fileURLToPath(file);
  let bytes = await readFile(path).catch(() => null);
  const cached = bytes !== null;
  if (!bytes) {
    const response = await fetch(address);
    if (!response.ok) throw new Error(`${address}: HTTP ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
  }
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== sha256) throw new Error(`SHA-256 mismatch for ${path}: expected ${sha256}, got ${actual}`);
  if (!cached) {
    // Processes may download at once, and none may read a file another is still writing.
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.${process.pid}`, bytes);
    await rename(`${path}.${process.pid}`, path);
  }
  return bytes;
}
