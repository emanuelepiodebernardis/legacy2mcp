import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { importPinned } from './aiconnect.ts';

test('a file whose hash does not match is not imported', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'search-bench-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'module.mjs');
  await writeFile(file, 'globalThis.imported = true;\n');
  await assert.rejects(importPinned('https://invalid.invalid/', '0'.repeat(64), file), /SHA-256 mismatch/);
  assert.equal('imported' in globalThis, false);
});
