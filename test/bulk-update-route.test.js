import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { rm, mkdir } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { initTestKeys, createTestToken, startJwksServer, stopJwksServer } from './setup.js';

const execFileAsync = promisify(execFile);

const bareRepoDir = join(tmpdir(), `cqrcfg-bulk-route-bare-${randomUUID()}`);
const localDir = join(tmpdir(), `cqrcfg-bulk-route-${randomUUID()}`);

process.env.STORAGE_TYPE = 'git';
process.env.GIT_REMOTE_URL = bareRepoDir;
process.env.GIT_LOCAL_PATH = localDir;
process.env.GIT_BRANCH = 'main';
process.env.NOTIFICATIONS_TYPE = 'websocket';
// Keep the test hermetic: a developer .env must not change how ACLs are read
process.env.OIDC_ACL_CLAIM = 'cqrcfg_acl';

describe('POST ___bulk-update (git storage)', async () => {
  let fastify;
  let writeToken;
  let narrowToken;

  const post = (url, token, payload) => fastify.inject({
    method: 'POST',
    url,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    payload,
  });

  before(async () => {
    await mkdir(bareRepoDir, { recursive: true });
    await execFileAsync('git', ['init', '--bare', '--initial-branch=main'], { cwd: bareRepoDir });
    const initDir = join(tmpdir(), `cqrcfg-bulk-route-init-${randomUUID()}`);
    await execFileAsync('git', ['clone', bareRepoDir, initDir]);
    await execFileAsync('git', ['config', 'user.email', 't@t.com'], { cwd: initDir });
    await execFileAsync('git', ['config', 'user.name', 'T'], { cwd: initDir });
    await execFileAsync('git', ['checkout', '-b', 'main'], { cwd: initDir });
    await execFileAsync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: initDir });
    await execFileAsync('git', ['push', '-u', 'origin', 'main'], { cwd: initDir });
    await rm(initDir, { recursive: true, force: true });

    process.env.OIDC_JWKS_URIS = await startJwksServer();
    await initTestKeys();

    const { initStorage } = await import('../src/storage/index.js');
    const { initNotifications } = await import('../src/notifications/index.js');
    const configRoutes = (await import('../src/routes/config.js')).default;
    await initStorage();
    await initNotifications();

    fastify = Fastify({ logger: false });
    await fastify.register(websocket);
    await fastify.register(configRoutes, { prefix: '/config' });
    await fastify.ready();

    writeToken = await createTestToken({ cqrcfg_acl: [{ path: '/config', allow: ['read', 'write'] }] });
    narrowToken = await createTestToken({ cqrcfg_acl: [{ path: '/config/pipes/a', allow: ['read', 'write'] }] });
  });

  after(async () => {
    await fastify.close();
    await stopJwksServer();
    const { closeStorage } = await import('../src/storage/index.js');
    const { closeNotifications } = await import('../src/notifications/index.js');
    await closeNotifications();
    await closeStorage();
    await rm(bareRepoDir, { recursive: true, force: true });
    await rm(localDir, { recursive: true, force: true });
  });

  it('updates matching configs in one commit', async () => {
    for (const name of ['a', 'b', 'c']) {
      await fastify.inject({
        method: 'PUT',
        url: `/config/pipes/${name}`,
        headers: { Authorization: `Bearer ${writeToken}`, 'Content-Type': 'application/json' },
        payload: { pipeline: name === 'c' ? 'Other' : 'Kafka' },
      });
    }
    const count = async () => Number((await execFileAsync('git', ['rev-list', '--count', 'HEAD'], { cwd: localDir })).stdout);
    const before = await count();

    const res = await post('/config/pipes/___bulk-update', writeToken, {
      paths: ['/config/pipes/a', '/config/pipes/b', '/config/pipes/c'],
      filters: { pipeline: 'Kafka' },
      set: { pipeline: 'Kafka2' },
    });

    assert.strictEqual(res.statusCode, 200, res.body);
    const body = JSON.parse(res.body);
    assert.deepStrictEqual(body.updated.sort(), ['/config/pipes/a', '/config/pipes/b']);
    assert.deepStrictEqual(body.skipped, ['/config/pipes/c']);
    assert.strictEqual((await count()) - before, 1);

    const get = await fastify.inject({
      method: 'GET', url: '/config/pipes/a', headers: { Authorization: `Bearer ${writeToken}` },
    });
    assert.deepStrictEqual(JSON.parse(get.body), { pipeline: 'Kafka2' });
  });

  it('rejects the whole batch when any path lacks write permission', async () => {
    const res = await post('/config/pipes/___bulk-update', narrowToken, {
      paths: ['/config/pipes/a', '/config/pipes/b'],
      filters: { pipeline: 'Kafka2' },
      set: { pipeline: 'Kafka3' },
    });
    assert.strictEqual(res.statusCode, 403);
    const get = await fastify.inject({
      method: 'GET', url: '/config/pipes/a', headers: { Authorization: `Bearer ${writeToken}` },
    });
    assert.deepStrictEqual(JSON.parse(get.body), { pipeline: 'Kafka2' });
  });

  it('returns 400 for invalid bodies and out-of-base paths', async () => {
    assert.strictEqual((await post('/config/pipes/___bulk-update', writeToken, { paths: [] })).statusCode, 400);
    const outside = await post('/config/pipes/___bulk-update', writeToken, {
      paths: ['/config/other/x'], filters: { a: '1' }, set: { a: '2' },
    });
    assert.strictEqual(outside.statusCode, 400);
  });

  it('requires authentication', async () => {
    const res = await fastify.inject({ method: 'POST', url: '/config/pipes/___bulk-update', payload: {} });
    assert.strictEqual(res.statusCode, 401);
  });
});
