import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

test('new Bitrix site uses current patched PHP and preserves existing containers', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'infra-bitrix-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'Caddyfile'), '');
  const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');
  // Execute the production provisioning functions without starting the HTTP server.
  // The fake Docker client records requests; it never touches a real Docker host.
  const start = source.indexOf('async function ensureImage(');
  const end = source.indexOf('/* ---------- HTTP server ---------- */', start);
  assert.ok(start >= 0 && end > start, 'provisioning source is present');
  const requests = [];
  const dockerJson = async (path, opts = {}) => {
    path = decodeURIComponent(path);
    requests.push({ path, ...opts });
    if (path === '/containers/json?all=1') {
      return { status: 200, data: [
        { Id: 'existing-db', Names: ['/aksite-db'] },
        { Id: 'existing-site', Names: ['/aksite-existing'] },
      ] };
    }
    if (path === '/containers/aksite-db/exec') return { status: 201, data: { Id: 'db-exec' } };
    if (path === '/containers/create?name=aksite-test-bitrix') return { status: 201, data: { Id: 'new-bitrix' } };
    throw new Error('Unexpected Docker JSON request: ' + path);
  };
  const dockerRequest = async (path, opts = {}) => {
    path = decodeURIComponent(path);
    requests.push({ path, ...opts });
    if (path.startsWith('/images/php:')) return { status: 404 };
    return { status: 200 };
  };
  const context = vm.createContext({
    crypto, Buffer, readFile, writeFile, mkdir, setTimeout, dockerJson, dockerRequest,
    HOST_DEPLOY: dir, DATA_DIR: dir, cache: { at: 1 },
    runProbe: async () => '', // simulation of Caddyfile append helper
    process: { env: {} },
  });
  const createSite = vm.runInContext(source.slice(start, end) + '\ncreateSite;', context);
  const result = await createSite('test-bitrix', 'bitrix.example.test', 'bitrix');
  assert.equal(result.db.host, 'aksite-db:3306');
  const site = requests.find(r => r.method === 'POST' && r.path === '/containers/create?name=aksite-test-bitrix');
  assert.ok(site, 'new site must be created');
  assert.equal(site.body.Image, 'php:8.4.29-apache');
  assert.ok(requests.some(r => r.method === 'POST' && r.path === '/images/create?fromImage=php:8.4.29-apache'));
  assert.ok(site.body.Cmd.join(' ').includes('bitrixsetup.php'));
  assert.deepEqual(Array.from(site.body.HostConfig.Binds), ['aksite-test-bitrix-data:/var/www/html']);
  assert.ok(requests.some(r => r.path === '/containers/new-bitrix/start'));
  assert.ok(!requests.some(r => r.path === '/containers/create?name=aksite-db'));
  assert.ok(!requests.some(r => /\/containers\/(existing-db|existing-site|aksite-db)\/(start|stop|restart|kill)$/.test(r.path)));
});
