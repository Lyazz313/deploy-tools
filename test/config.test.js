import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildDefaultConfig,
  detectProjectSetup,
  interpolateEnvVars,
  resolveDeploymentContext,
} from '../src/config.js';

describe('config module', () => {
  it('interpolates environment variables and tracks missing ones', () => {
    const missing = [];
    const result = interpolateEnvVars(
      {
        siteId: '${MY_SITE}',
        token: '${MISSING_TOKEN}',
        nested: ['ok', '${ANOTHER_MISSING}'],
      },
      { MY_SITE: 'site-123' },
      missing
    );

    assert.equal(result.siteId, 'site-123');
    assert.equal(result.token, '${MISSING_TOKEN}');
    assert.deepEqual(missing, ['MISSING_TOKEN', 'ANOTHER_MISSING']);
  });

  it('resolves multi-environment config and validates target fields', () => {
    const cfg = buildDefaultConfig({
      name: 'demo-app',
      outputDir: 'dist',
      target: 'local',
      envName: 'staging',
    });

    const ctx = resolveDeploymentContext(cfg, '/workspace/app', {
      envName: 'staging',
    });
    assert.equal(ctx.envName, 'staging');
    assert.equal(ctx.envConfig.target, 'local');
    assert.equal(ctx.outputDir, path.resolve('/workspace/app', 'dist'));

    assert.throws(
      () =>
        resolveDeploymentContext(
          { target: 'ssh', host: 'example.com' },
          '/workspace/app'
        ),
      /requires "user"/
    );
  });

  it('auto-detects Vite project setup from package.json and dist folder', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'webship-cfg-'));
    try {
      await fs.writeFile(
        path.join(tmp, 'package.json'),
        JSON.stringify({
          name: 'vite-site',
          scripts: { build: 'vite build' },
          devDependencies: { vite: '^6.0.0' },
        }),
        'utf8'
      );
      await fs.mkdir(path.join(tmp, 'dist'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'dist', 'index.html'), '<h1>Hi</h1>', 'utf8');

      const detected = await detectProjectSetup(tmp);
      assert.equal(detected.name, 'vite-site');
      assert.equal(detected.detectedFramework, 'Vite');
      assert.equal(detected.buildCommand, 'npm run build');
      assert.equal(detected.outputDir, 'dist');
      assert.equal(detected.spa, true);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });
});
