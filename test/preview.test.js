import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startPreviewServer } from '../src/preview.js';

describe('preview static server', () => {
  it('serves static files, handles SPA fallback, and blocks traversal', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'webship-prev-'));
    const publicDir = path.join(tmp, 'dist');
    await fs.mkdir(publicDir, { recursive: true });
    await fs.writeFile(path.join(tmp, 'secret.txt'), 'top-secret', 'utf8');
    await fs.writeFile(path.join(publicDir, 'index.html'), '<h1>Home</h1>', 'utf8');
    await fs.writeFile(path.join(publicDir, 'app.js'), 'console.log(1);', 'utf8');

    const serverNonSpa = await startPreviewServer({
      dir: publicDir,
      port: 0,
      spa: false,
    });

    try {
      const homeRes = await fetch(`${serverNonSpa.url}/`);
      assert.equal(homeRes.status, 200);
      assert.match(homeRes.headers.get('content-type'), /text\/html/);
      assert.equal(await homeRes.text(), '<h1>Home</h1>');

      const jsRes = await fetch(`${serverNonSpa.url}/app.js`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type'), /application\/javascript/);

      const notFoundRes = await fetch(`${serverNonSpa.url}/about`);
      assert.equal(notFoundRes.status, 404);

      const traversalRes = await fetch(`${serverNonSpa.url}/..%2Fsecret.txt`);
      assert.equal(traversalRes.status, 403);
    } finally {
      await serverNonSpa.close();
    }

    const serverSpa = await startPreviewServer({
      dir: publicDir,
      port: 0,
      spa: true,
    });

    try {
      const spaRoute = await fetch(`${serverSpa.url}/users/profile`);
      assert.equal(spaRoute.status, 200);
      assert.equal(await spaRoute.text(), '<h1>Home</h1>');

      const missingAsset = await fetch(`${serverSpa.url}/missing.png`);
      assert.equal(missingAsset.status, 404);
    } finally {
      await serverSpa.close();
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
