import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { copyDirectoryContents, walkFiles } from '../fs-utils.js';
import { execBinary } from '../runner.js';

async function resolveGitUser(cwd, runGit = execBinary) {
  let name = 'webship-bot';
  let email = 'webship-bot@users.noreply.github.com';
  try {
    const n = await runGit('git', ['config', 'user.name'], { cwd, capture: true });
    if (n.stdout) name = n.stdout;
  } catch {
    // Fallback to bot name.
  }
  try {
    const e = await runGit('git', ['config', 'user.email'], { cwd, capture: true });
    if (e.stdout) email = e.stdout;
  } catch {
    // Fallback to bot email.
  }
  return { name, email };
}

export const gitBranchAdapter = {
  name: 'git-branch',
  supportsRollback: false,

  async deploy(ctx) {
    const { cwd, outputDir, envConfig, releaseId, message, dryRun, logger } = ctx;
    const runGit = ctx.exec ?? execBinary;
    const branch = envConfig.branch || 'gh-pages';
    const remote = envConfig.remote || 'origin';
    const keepHistory = Boolean(envConfig.keepHistory);
    const nojekyll = envConfig.nojekyll !== false;
    const cname = envConfig.cname ? String(envConfig.cname).trim() : '';

    let remoteUrl = envConfig.remoteUrl ? String(envConfig.remoteUrl).trim() : '';
    if (!remoteUrl) {
      try {
        const res = await runGit('git', ['remote', 'get-url', remote], {
          cwd,
          capture: true,
        });
        remoteUrl = res.stdout;
      } catch (err) {
        throw new Error(
          `Could not resolve git remote "${remote}" in ${cwd}. Set "remoteUrl" in config or configure git remote. (${err.message})`
        );
      }
    }

    const files = await walkFiles(outputDir);
    const commitMsg = message || `Deploy website (${releaseId})`;

    if (dryRun) {
      logger.info(`[dry-run] Would push ${files.length} files to ${remoteUrl} (${branch})`);
      logger.dim(`keepHistory=${keepHistory}, nojekyll=${nojekyll}${cname ? `, CNAME=${cname}` : ''}`);
      logger.dim(`Commit message: "${commitMsg}"`);
      return {
        target: 'git-branch',
        location: `${remoteUrl}#${branch}`,
        fileCount: files.length,
        dryRun: true,
      };
    }

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'webship-git-'));
    try {
      const gitUser = await resolveGitUser(cwd, runGit);
      await runGit('git', ['init'], { cwd: tempDir, capture: true });
      await runGit('git', ['config', 'user.name', gitUser.name], {
        cwd: tempDir,
        capture: true,
      });
      await runGit('git', ['config', 'user.email', gitUser.email], {
        cwd: tempDir,
        capture: true,
      });

      if (keepHistory) {
        let fetched = false;
        try {
          await runGit(
            'git',
            ['fetch', '--depth', '1', remoteUrl, `${branch}:refs/heads/${branch}`],
            { cwd: tempDir, capture: true }
          );
          fetched = true;
        } catch {
          // Remote branch may not exist yet; fall back to new branch.
        }
        if (fetched) {
          await runGit('git', ['checkout', branch], { cwd: tempDir, capture: true });
          await runGit('git', ['rm', '-rfq', '--ignore-unmatch', '.'], {
            cwd: tempDir,
            capture: true,
          });
        } else {
          await runGit('git', ['checkout', '-B', branch], {
            cwd: tempDir,
            capture: true,
          });
        }
      } else {
        await runGit('git', ['checkout', '--orphan', branch], {
          cwd: tempDir,
          capture: true,
        });
      }

      await copyDirectoryContents(outputDir, tempDir, { excludeNames: ['.git'] });

      if (nojekyll) {
        await fs.writeFile(path.join(tempDir, '.nojekyll'), '', 'utf8');
      }
      if (cname) {
        await fs.writeFile(path.join(tempDir, 'CNAME'), `${cname}\n`, 'utf8');
      }

      await runGit('git', ['add', '-A'], { cwd: tempDir, capture: true });
      const status = await runGit('git', ['status', '--porcelain'], {
        cwd: tempDir,
        capture: true,
      });

      if (!status.stdout) {
        logger.info(`No changes detected compared to branch "${branch}". Skipping push.`);
        return {
          target: 'git-branch',
          location: `${remoteUrl}#${branch}`,
          fileCount: files.length,
          skipped: true,
        };
      }

      await runGit('git', ['commit', '-m', commitMsg], {
        cwd: tempDir,
        capture: true,
      });

      const pushArgs = ['push'];
      if (!keepHistory) pushArgs.push('--force');
      pushArgs.push(remoteUrl, `HEAD:refs/heads/${branch}`);
      await runGit('git', pushArgs, { cwd: tempDir, capture: true });

      return {
        target: 'git-branch',
        location: `${remoteUrl}#${branch}`,
        fileCount: files.length,
      };
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  },
};
