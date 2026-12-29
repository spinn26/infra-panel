import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';

const source = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const start = source.indexOf('const BITRIX_SETUP =');
const end = source.indexOf('const UBUNTU_SETUP', start);
assert.ok(start >= 0 && end > start);
const setup = vm.runInNewContext(source.slice(start, end) + '\nBITRIX_SETUP;');
const officialUrl = 'https://www.1c-bitrix.ru/download/scripts/bitrixsetup.php';

function fixture(t, download) {
  const dir = mkdtempSync(join(tmpdir(), 'bitrix-bootstrap-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin'), web = join(dir, 'web'), trace = join(dir, 'trace');
  mkdirSync(bin); mkdirSync(web);
  function stub(name, script) { writeFileSync(join(bin, name), '#!/bin/sh\n' + script + '\n', { mode: 0o755 }); }
  for (const command of ['apt-get', 'docker-php-ext-install', 'docker-php-ext-configure', 'php', 'chown']) stub(command, 'exit 0');
  stub('curl', 'echo "$*" >> "$TRACE"; while [ "$#" -gt 0 ]; do if [ "$1" = "-o" ]; then shift; printf "%s" "partial or valid installer" > "$1"; fi; shift; done; exit "$DOWNLOAD_STATUS"');
  stub('apache2-foreground', 'echo apache >> "$TRACE"; exit 0');
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH, TRACE: trace, DOWNLOAD_STATUS: String(download) };
  const run = () => spawnSync('bash', ['-c', setup.replaceAll('/var/www/html', web)], { env, encoding: 'utf8' });
  return { web, trace, run };
}

test('fresh install fetches documented Bitrix installer before starting Apache', t => {
  const f = fixture(t, 0);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(f.trace, 'utf8'), new RegExp(officialUrl.replaceAll('.', '\\.')));
  assert.ok(existsSync(join(f.web, 'bitrixsetup.php')));
  assert.match(readFileSync(f.trace, 'utf8'), /apache/);
});

test('a failed download cannot leave a partial installer or start Apache', t => {
  const f = fixture(t, 22);
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.equal(existsSync(join(f.web, 'bitrixsetup.php')), false);
  assert.deepEqual(readdirSync(f.web), []);
  assert.doesNotMatch(readFileSync(f.trace, 'utf8'), /apache/);
});

test('installed Bitrix starts without downloading the installer again', t => {
  const f = fixture(t, 22);
  mkdirSync(join(f.web, 'bitrix'));
  writeFileSync(join(f.web, 'bitrix', '.settings.php'), '<?php return [];');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(f.trace, 'utf8').trim(), 'apache');
  assert.equal(existsSync(join(f.web, 'bitrixsetup.php')), false);
});
