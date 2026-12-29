import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runCli } from '../src/cli.js';

function createBufferStream() {
  let content = '';
  return {
    stream: {
      isTTY: false,
      write(chunk) {
        content += String(chunk);
        return true;
      },
    },
    read: () => content,
  };
}

describe('CLI end-to-end workflow', () => {
  it('runs init, check, deploy, history, rollback, and doctor cleanly', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'webship-cli-e2e-'));
    const siteDir = path.join(tmp, 'public');
    await fs.mkdir(siteDir, { recursive: true });
    await fs.writeFile(path.join(siteDir, 'index.html'), '<h1>Release 1</h1>', 'utf8');
    await fs.writeFile(path.join(siteDir, '404.html'), '<h1>Not Found</h1>', 'utf8');

    const run = async (args) => {
      const out = createBufferStream();
      const err = createBufferStream();
      const code = await runCli(args, {
        cwd: tmp,
        stdout: out.stream,
        stderr: err.stream,
        color: false,
      });
      return { code, stdout: out.read(), stderr: err.read() };
    };

    try {
      const helpRes = await run(['--help']);
      assert.equal(helpRes.code, 0);
      assert.match(helpRes.stdout, /webship v/);

      const initRes = await run(['init', '--yes', '--dir', 'public', '--target', 'local']);
      assert.equal(initRes.code, 0, initRes.stderr);

      const checkRes = await run(['check']);
      assert.equal(checkRes.code, 0, checkRes.stderr);
      assert.match(checkRes.stdout, /Pre-flight checks passed/);

      const deploy1 = await run(['deploy', '-m', 'First release']);
      assert.equal(deploy1.code, 0, deploy1.stderr);

      await fs.writeFile(path.join(siteDir, 'index.html'), '<h1>Release 2</h1>', 'utf8');
      const deploy2 = await run(['deploy', '-m', 'Second release']);
      assert.equal(deploy2.code, 0, deploy2.stderr);

      const liveHtml = await fs.readFile(
        path.join(tmp, '.deploy-preview', 'current', 'index.html'),
        'utf8'
      );
      assert.equal(liveHtml, '<h1>Release 2</h1>');

      const rollbackRes = await run(['rollback']);
      assert.equal(rollbackRes.code, 0, rollbackRes.stderr);

      const rolledHtml = await fs.readFile(
        path.join(tmp, '.deploy-preview', 'current', 'index.html'),
        'utf8'
      );
      assert.equal(rolledHtml, '<h1>Release 1</h1>');

      const historyRes = await run(['history', '--json']);
      assert.equal(historyRes.code, 0, historyRes.stderr);
      const historyJson = JSON.parse(historyRes.stdout);
      assert.equal(historyJson.length, 3);
      assert.equal(historyJson[0].status, 'rollback');

      const doctorRes = await run(['doctor']);
      assert.equal(doctorRes.code, 0, doctorRes.stderr);
      assert.match(doctorRes.stdout, /Config valid JSON/);

      const badCmd = await run(['unknown-cmd']);
      assert.equal(badCmd.code, 1);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
