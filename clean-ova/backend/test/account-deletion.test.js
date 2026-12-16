import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, access, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('account deletion removes only job photos this server stored', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cleanova-photos-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  process.env.UPLOAD_DIR = dir;
  process.env.PUBLIC_API_BASE_URL = 'https://api.example.in';
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  const { deletePhotos } = await import('../src/services/photoStorage.js?deletion-test');

  const key = `bookings/7/before/${'ab'.repeat(16)}.jpg`;
  await mkdir(path.join(dir, 'bookings/7/before'), { recursive: true });
  await writeFile(path.join(dir, key), 'x');
  const outside = path.join(dir, 'keep.txt');
  await writeFile(outside, 'x');

  const removed = await deletePhotos([
    `https://api.example.in/uploads/${key}`,
    `https://api.example.in/uploads/${key}`,               // already gone: not an error
    'https://api.example.in/uploads/../keep.txt',           // path tricks are ignored
    `https://evil.example/uploads/${key}`,                  // someone else's URL is ignored
    null
  ]);
  assert.equal(removed, 1);
  await assert.rejects(access(path.join(dir, key)));
  await access(outside);
});
