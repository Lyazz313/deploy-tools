import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from '../src/logger.js';
import { localAdapter } from '../src/adapters/local.js';
import { buildSshDeployPlan } from '../src/adapters/ssh.js';
import { gitBranchAdapter } from '../src/adapters/git-branch.js';
import { netlifyAdapter } from '../src/adapters/netlify.js';
import { execBinary } from '../src/runner.js';

function createNullLogger() {
  return createLogger({
    color: false,
    stdout: { write: () => true, isTTY: false },
    stderr: { write: () => true, isTTY: false },
  });
}

describe('deploy adapters', () => {
  it('local adapter supports atomic releases, pruning, and rollback', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'webship-local-'));
    const siteDir = path.join(tmp, 'dist');
    const destDir = path.join(tmp, 'deploy-target');
    const logger = createNullLogger();

    try {
      await fs.mkdir(siteDir, { recursive: true });
      await fs.writeFile(path.join(siteDir, 'index.html'), '<h1>v1</h1>', 'utf8');
      await localAdapter.deploy({
        cwd: tmp,
        outputDir: siteDir,
        envConfig: { target: 'local', destDir, atomic: true, keepReleases: 2 },
        releaseId: '20261229-000001-aaaa',
        dryRun: false,
        logger,
      });

      await fs.writeFile(path.join(siteDir, 'index.html'), '<h1>v2</h1>', 'utf8');
      await localAdapter.deploy({
        cwd: tmp,
        outputDir: siteDir,
        envConfig: { target: 'local', destDir, atomic: true, keepReleases: 2 },
        releaseId: '20261229-000002-bbbb',
        dryRun: false,
        logger,
      });

      const currentHtmlV2 = await fs.readFile(
        path.join(destDir, 'current', 'index.html'),
        'utf8'
      );
      assert.equal(currentHtmlV2, '<h1>v2</h1>');

      await fs.writeFile(path.join(siteDir, 'index.html'), '<h1>v3</h1>', 'utf8');
      await localAdapter.deploy({
        cwd: tmp,
        outputDir: siteDir,
        envConfig: { target: 'local', destDir, atomic: true, keepReleases: 2 },
        releaseId: '20261229-000003-cccc',
        dryRun: false,
        logger,
      });

      const remaining = await fs.readdir(path.join(destDir, 'releases'));
      assert.equal(remaining.length, 2);
      assert.ok(!remaining.includes('20261229-000001-aaaa'));

      const rollbackRes = await localAdapter.rollback({
        cwd: tmp,
        envConfig: { target: 'local', destDir, atomic: true },
        dryRun: false,
        logger,
      });
      assert.equal(rollbackRes.releaseId, '20261229-000002-bbbb');
      const rolledBackHtml = await fs.readFile(
        path.join(destDir, 'current', 'index.html'),
        'utf8'
      );
      assert.equal(rolledBackHtml, '<h1>v2</h1>');
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  });

  it('ssh adapter builds safe ssh/scp commands with POSIX quoting', () => {
    const plan = buildSshDeployPlan({
      outputDir: 'C:\\proj\\dist',
      releaseId: '20261229-120000-abcd',
      envConfig: {
        target: 'ssh',
        host: '198.51.100.10',
        user: 'deploy',
        port: 2222,
        keyPath: 'C:\\keys\\id_ed25519',
        remoteDir: "/var/www/my'site",
        atomic: true,
        keepReleases: 4,
        remotePostDeploy: 'sudo systemctl reload nginx',
      },
    });

    assert.equal(plan.commands.length, 4);
    assert.equal(plan.commands[0].bin, 'ssh');
    assert.ok(plan.commands[0].args.includes('-p'));
    assert.ok(plan.commands[0].args.includes('2222'));
    assert.match(plan.commands[0].args.at(-1), /'\/var\/www\/my'\\''site\/releases'/);

    assert.equal(plan.commands[1].bin, 'scp');
    assert.ok(plan.commands[1].args.includes('-P'));
    assert.ok(plan.commands[1].args.includes('2222'));
    assert.equal(plan.commands[3].args.at(-1), 'sudo systemctl reload nginx');
  });

  it('git-branch adapter builds orphan commit with .nojekyll and CNAME and invokes push', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'webship-git-test-'));
    const siteDir = path.join(tmp, 'dist');
    const logger = createNullLogger();
    const pushCalls = [];
    let committedHtml = '';
    let committedCname = '';
    let committedHasNojekyll = false;

    try {
      await fs.mkdir(siteDir, { recursive: true });
      await fs.writeFile(path.join(siteDir, 'index.html'), '<h1>Git Deploy</h1>', 'utf8');

      const res = await gitBranchAdapter.deploy({
        cwd: tmp,
        outputDir: siteDir,
        envConfig: {
          target: 'git-branch',
          remoteUrl: 'https://github.com/example/site.git',
          branch: 'gh-pages',
          nojekyll: true,
          cname: 'webship.example.com',
        },
        releaseId: '20261229-010203-ff00',
        message: 'Test deploy',
        dryRun: false,
        logger,
        async exec(bin, args, opts) {
          if (bin === 'git' && args[0] === 'push') {
            pushCalls.push(args);
            const html = await execBinary('git', ['show', 'HEAD:index.html'], {
              cwd: opts.cwd,
              capture: true,
            });
            const cname = await execBinary('git', ['show', 'HEAD:CNAME'], {
              cwd: opts.cwd,
              capture: true,
            });
            const tree = await execBinary('git', ['ls-tree', '--name-only', 'HEAD'], {
              cwd: opts.cwd,
              capture: true,
            });
            committedHtml = html.stdout;
            committedCname = cname.stdout;
            committedHasNojekyll = tree.stdout.split(/\r?\n/).includes('.nojekyll');
            return { code: 0, stdout: '', stderr: '' };
          }
          return execBinary(bin, args, opts);
        },
      });

      assert.equal(res.target, 'git-branch');
      assert.equal(res.fileCount, 1);
      assert.equal(res.location, 'https://github.com/example/site.git#gh-pages');
      assert.deepEqual(pushCalls, [
        ['push', '--force', 'https://github.com/example/site.git', 'HEAD:refs/heads/gh-pages'],
      ]);
      assert.equal(committedHtml, '<h1>Git Deploy</h1>');
      assert.equal(committedCname, 'webship.example.com');
      assert.equal(committedHasNojekyll, true);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('netlify adapter submits SHA-1 manifest and uploads required files', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'webship-netlify-'));
    const siteDir = path.join(tmp, 'dist');
    const logger = createNullLogger();
    const uploaded = new Map();
    let manifestReceived = null;

    const mockServer = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);

      if (
        req.method === 'POST' &&
        req.url === '/api/v1/sites/my-site-id/deploys'
      ) {
        manifestReceived = JSON.parse(body.toString('utf8'));
        const requiredHash = manifestReceived.files['/index.html'];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'dep-999',
            required: [requiredHash],
            deploy_ssl_url: 'https://dep-999--my-site.netlify.app',
          })
        );
        return;
      }

      if (
        req.method === 'PUT' &&
        req.url.startsWith('/api/v1/deploys/dep-999/files/')
      ) {
        const rel = req.url.replace('/api/v1/deploys/dep-999/files/', '');
        uploaded.set(rel, body.toString('utf8'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{}');
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const port = mockServer.address().port;

    try {
      await fs.mkdir(siteDir, { recursive: true });
      await fs.writeFile(path.join(siteDir, 'index.html'), '<h1>Netlify</h1>', 'utf8');
      await fs.writeFile(path.join(siteDir, 'cached.txt'), 'already-on-cdn', 'utf8');

      const result = await netlifyAdapter.deploy({
        cwd: tmp,
        outputDir: siteDir,
        envConfig: {
          target: 'netlify',
          siteId: 'my-site-id',
          token: 'secret-token',
          apiBaseUrl: `http://127.0.0.1:${port}/api/v1`,
        },
        dryRun: false,
        logger,
      });

      assert.equal(result.deployId, 'dep-999');
      assert.equal(result.uploadedFiles, 1);
      assert.equal(result.fileCount, 2);
      assert.equal(result.location, 'https://dep-999--my-site.netlify.app');
      assert.ok(manifestReceived.files['/index.html']);
      assert.ok(manifestReceived.files['/cached.txt']);
      assert.equal(uploaded.get('index.html'), '<h1>Netlify</h1>');
      assert.equal(uploaded.has('cached.txt'), false);
    } finally {
      mockServer.closeAllConnections?.();
      await new Promise((resolve) => mockServer.close(resolve));
      await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
});
