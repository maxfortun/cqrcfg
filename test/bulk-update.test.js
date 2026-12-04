import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import { rm, mkdir } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import {
  parseBulkUpdateBody,
  buildBulkTransform,
  coerceValue,
  MAX_BULK_PATHS,
} from '../src/utils/bulkUpdate.js';

const execFileAsync = promisify(execFile);

describe('bulk update helpers', () => {
  it('validates the request body', () => {
    const ok = { paths: ['/config/a/x'], filters: { env: 'prod' }, set: { env: 'dev' } };
    assert.ok(!parseBulkUpdateBody(ok, '/config/a').error);
    assert.ok(parseBulkUpdateBody({ ...ok, paths: [] }, '/config/a').error);
    assert.ok(parseBulkUpdateBody({ ...ok, paths: ['/config/b/x'] }, '/config/a').error);
    assert.ok(parseBulkUpdateBody({ ...ok, paths: ['/config/a/../b'] }, '/config/a').error);
    assert.ok(parseBulkUpdateBody({ ...ok, paths: ['/config/a//x'] }, '/config/a').error);
    assert.ok(parseBulkUpdateBody({ ...ok, filters: {} }, '/config/a').error);
    assert.ok(parseBulkUpdateBody({ ...ok, set: { a: { b: 1 } } }, '/config/a').error);
    const tooMany = Array.from({ length: MAX_BULK_PATHS + 1 }, (_, i) => `/config/a/${i}`);
    assert.ok(parseBulkUpdateBody({ ...ok, paths: tooMany }, '/config/a').error);
  });

  it('does not accept a path that only shares a prefix with the base', () => {
    const body = { paths: ['/config/app10/x'], filters: { a: '1' }, set: { a: '2' } };
    assert.ok(parseBulkUpdateBody(body, '/config/app1').error);
  });

  it('coerces text to the existing type', () => {
    assert.strictEqual(coerceValue(80, '8080'), 8080);
    assert.strictEqual(coerceValue(80, 'abc'), 'abc');
    assert.strictEqual(coerceValue(true, 'false'), false);
    assert.strictEqual(coerceValue('s', '42'), '42');
  });

  it('transform: updates matches, skips non-matching, missing and unchanged', () => {
    const t = buildBulkTransform({ env: 'prod' }, { 'db.host': 'new' });
    assert.deepStrictEqual(t({ env: 'prod', db: { host: 'old' } }), { env: 'prod', db: { host: 'new' } });
    assert.strictEqual(t({ env: 'dev', db: { host: 'old' } }), null);
    assert.strictEqual(t({ env: 'prod', db: {} }), null);
    assert.strictEqual(t({ env: 'prod', db: { host: 'new' } }), null);
  });
});

describe('Git Storage - bulkUpdate', async () => {
  let storage;
  let bareRepoDir;
  let testDir;

  before(async () => {
    const { GitStorage } = await import('../src/storage/git.js');

    bareRepoDir = join(tmpdir(), `cqrcfg-git-bulk-bare-${randomUUID()}`);
    await mkdir(bareRepoDir, { recursive: true });
    await execFileAsync('git', ['init', '--bare', '--initial-branch=main'], { cwd: bareRepoDir });

    const initDir = join(tmpdir(), `cqrcfg-git-bulk-init-${randomUUID()}`);
    await execFileAsync('git', ['clone', bareRepoDir, initDir]);
    await execFileAsync('git', ['config', 'user.email', 'test@test.com'], { cwd: initDir });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: initDir });
    await execFileAsync('git', ['checkout', '-b', 'main'], { cwd: initDir });
    await execFileAsync('git', ['commit', '--allow-empty', '-m', 'Initial commit'], { cwd: initDir });
    await execFileAsync('git', ['push', '-u', 'origin', 'main'], { cwd: initDir });
    await rm(initDir, { recursive: true, force: true });

    testDir = join(tmpdir(), `cqrcfg-git-bulk-${randomUUID()}`);
    storage = new GitStorage({
      remoteUrl: bareRepoDir,
      localPath: testDir,
      branch: 'main',
      pullInterval: 0,
    });
    await storage.connect();
  });

  after(async () => {
    await storage.close();
    await rm(bareRepoDir, { recursive: true, force: true });
    await rm(testDir, { recursive: true, force: true });
  });

  it('commits and pushes the whole batch once, listing every file', async () => {
    for (let i = 0; i < 5; i++) {
      await storage.upsert(`/config/bulk/item${i}`, { pipeline: i < 4 ? 'Kafka' : 'Other', n: i });
    }
    const before = Number(await execFileAsync('git', ['rev-list', '--count', 'HEAD'], { cwd: testDir }).then(r => r.stdout));

    const transform = buildBulkTransform({ pipeline: 'Kafka' }, { pipeline: 'Kafka2' });
    const paths = [0, 1, 2, 3, 4].map((i) => `/config/bulk/item${i}`).concat('/config/bulk/missing');
    const result = await storage.bulkUpdate(paths, transform);

    assert.strictEqual(result.updated.length, 4);
    assert.deepStrictEqual(result.skipped.sort(), ['/config/bulk/item4', '/config/bulk/missing']);
    assert.ok(result.revision);

    const after = Number(await execFileAsync('git', ['rev-list', '--count', 'HEAD'], { cwd: testDir }).then(r => r.stdout));
    assert.strictEqual(after - before, 1, 'one commit for the whole batch');

    const { stdout: msg } = await execFileAsync('git', ['log', '-1', '--format=%B'], { cwd: testDir });
    assert.match(msg, /^Bulk update 4 configs/);
    for (let i = 0; i < 4; i++) assert.ok(msg.includes(`- /config/bulk/item${i}`));
    assert.ok(!msg.includes('item4'));

    // pushed to the remote
    const { stdout: remoteHead } = await execFileAsync('git', ['rev-parse', 'main'], { cwd: bareRepoDir });
    assert.strictEqual(remoteHead.trim(), result.revision);

    assert.strictEqual((await storage.getByPath('/config/bulk/item0')).data.pipeline, 'Kafka2');
    assert.strictEqual((await storage.getByPath('/config/bulk/item4')).data.pipeline, 'Other');
  });

  it('makes no commit when nothing matches', async () => {
    const head = (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: testDir })).stdout.trim();
    const result = await storage.bulkUpdate(
      ['/config/bulk/item0'],
      buildBulkTransform({ pipeline: 'Nope' }, { pipeline: 'X' }),
    );
    assert.strictEqual(result.updated.length, 0);
    assert.strictEqual(result.revision, null);
    assert.strictEqual((await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: testDir })).stdout.trim(), head);
  });
});
