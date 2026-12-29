// Disposable runtime check. Requires Docker and network access to Docker Hub,
// Debian package repositories and the official Bitrix installer.
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const source = await readFile(new URL('../server.js', import.meta.url), 'utf8');
const start = source.indexOf('const PRESETS = {');
const end = source.indexOf('const UBUNTU_SETUP', start);
assert.ok(start >= 0 && end > start);
const { image, setup } = vm.runInNewContext(source.slice(start, end) + '\n({ image: PRESETS.bitrix.image, setup: BITRIX_SETUP });');
assert.match(image, /^php:8\.4\.\d+-apache$/);

const name = 'infra-bitrix-smoke-' + randomBytes(6).toString('hex');
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 600_000 }).trim();
let started = false;
try {
  docker('pull', image);
  docker('run', '-d', '--name', name, '-p', '127.0.0.1::80', image, 'bash', '-c', setup);
  started = true;
  const port = docker('port', name, '80/tcp').split(':').pop();
  let ready = false;
  const deadline = Date.now() + 600_000;
  while (Date.now() < deadline) {
    if (docker('inspect', '-f', '{{.State.Running}}', name) !== 'true') break;
    try {
      const response = await fetch('http://127.0.0.1:' + port + '/bitrixsetup.php', { signal: AbortSignal.timeout(3000) });
      const html = await response.text();
      if (response.ok && /bitrix|битрикс/i.test(html) && !/Fatal error|Parse error/i.test(html)) {
        ready = true;
        break;
      }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  assert.ok(ready, 'Bitrix installer did not return a usable page');
  const runtime = docker('exec', name, 'php', '-r',
    'echo PHP_VERSION, PHP_EOL; foreach (["mysqli","mbstring","zip","gd","Zend OPcache"] as $ext) { if (!extension_loaded($ext)) { fwrite(STDERR, "Missing ".$ext.PHP_EOL); exit(1); } }');
  assert.equal(runtime, image.match(/^php:(.+)-apache$/)[1]);
  console.log('PHP', runtime, 'required extensions loaded; installer page responded.');
} catch (error) {
  if (started) {
    try { console.error(docker('logs', '--tail', '80', name)); } catch {}
  }
  throw error;
} finally {
  if (started) docker('rm', '-f', '-v', name);
}
