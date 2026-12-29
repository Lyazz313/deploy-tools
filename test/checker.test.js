import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isSensitivePath, runPreflightChecks } from '../src/checker.js';

describe('pre-flight checker', () => {
  it('detects sensitive filenames while permitting web dotfiles', () => {
    assert.equal(isSensitivePath('.env'), true);
    assert.equal(isSensitivePath('.env.production'), true);
    assert.equal(isSensitivePath('.git/config'), true);
    assert.equal(isSensitivePath('certs/private.key'), true);
    assert.equal(isSensitivePath('.nojekyll'), false);
    assert.equal(isSensitivePath('.htaccess'), false);
    assert.equal(isSensitivePath('assets/app.js'), false);
  });

  it('passes valid website output and detects broken relative assets', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'webship-chk-'));
    try {
      await fs.writeFile(
        path.join(tmp, 'index.html'),
        '<link rel="stylesheet" href="./styles.css"><script src="./missing.js"></script><img src="https://example.com/a.png">',
        'utf8'
      );
      await fs.writeFile(path.join(tmp, 'styles.css'), 'body{}', 'utf8');
      await fs.writeFile(path.join(tmp, '404.html'), '<h1>404</h1>', 'utf8');

      const normal = await runPreflightChecks(tmp);
      assert.equal(normal.ok, true);
      assert.equal(normal.errors.length, 0);
      assert.equal(normal.warnings.length, 1);
      assert.match(normal.warnings[0], /missing\.js/);

      const strict = await runPreflightChecks(tmp, { strict: true });
      assert.equal(strict.ok, false);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('blocks sensitive files by default and fails missing index.html', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'webship-sec-'));
    try {
      await fs.writeFile(path.join(tmp, '.env'), 'SECRET=123', 'utf8');
      const blocked = await runPreflightChecks(tmp);
      assert.equal(blocked.ok, false);
      assert.ok(blocked.errors.some((e) => e.includes('Missing entry file')));
      assert.ok(blocked.errors.some((e) => e.includes('.env')));

      await fs.writeFile(path.join(tmp, 'index.html'), '<h1>OK</h1>', 'utf8');
      const allowed = await runPreflightChecks(tmp, { allowSensitive: true });
      assert.equal(allowed.ok, true);
      assert.ok(allowed.warnings.some((w) => w.includes('.env')));
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
