import path from 'node:path';
import { shellQuotePosix } from '../fs-utils.js';
import { execBinary } from '../runner.js';

export function buildSshBaseArgs(envConfig) {
  const args = [];
  if (envConfig.port) {
    args.push('-p', String(envConfig.port));
  }
  if (envConfig.keyPath) {
    args.push('-i', String(envConfig.keyPath));
  }
  if (Array.isArray(envConfig.sshOptions)) {
    for (const opt of envConfig.sshOptions) {
      args.push('-o', String(opt));
    }
  }
  return args;
}

export function buildScpBaseArgs(envConfig) {
  const args = ['-r'];
  if (envConfig.port) {
    args.push('-P', String(envConfig.port));
  }
  if (envConfig.keyPath) {
    args.push('-i', String(envConfig.keyPath));
  }
  if (Array.isArray(envConfig.sshOptions)) {
    for (const opt of envConfig.sshOptions) {
      args.push('-o', String(opt));
    }
  }
  return args;
}

export function buildSshDeployPlan(options) {
  const { outputDir, envConfig, releaseId } = options;
  const targetHost = `${envConfig.user}@${envConfig.host}`;
  const remoteBase = path.posix.normalize(String(envConfig.remoteDir)).replace(/\/+$/, '');
  const atomic = envConfig.atomic !== false;
  const keepReleases = Math.max(1, Number(envConfig.keepReleases ?? 5));
  const sshBase = buildSshBaseArgs(envConfig);
  const scpBase = buildScpBaseArgs(envConfig);

  if (atomic) {
    const releasesDir = path.posix.join(remoteBase, 'releases');
    const releaseDir = path.posix.join(releasesDir, releaseId);
    const currentLink = path.posix.join(remoteBase, 'current');

    const prepareScript = `mkdir -p ${shellQuotePosix(releasesDir)} && rm -rf ${shellQuotePosix(releaseDir)}`;
    const pruneScript =
      `ln -sfn ${shellQuotePosix(releaseDir)} ${shellQuotePosix(currentLink)} && ` +
      `count=0; for d in $(ls -1dt ${shellQuotePosix(releasesDir)}/* 2>/dev/null); do ` +
      `count=$((count+1)); if [ "$count" -gt ${keepReleases} ]; then rm -rf "$d"; fi; done`;

    const commands = [
      { bin: 'ssh', args: [...sshBase, targetHost, prepareScript], label: 'Prepare remote release directory' },
      { bin: 'scp', args: [...scpBase, outputDir, `${targetHost}:${releaseDir}`], label: 'Upload build artifacts via SCP' },
      { bin: 'ssh', args: [...sshBase, targetHost, pruneScript], label: 'Activate release symlink & prune old releases' },
    ];
    if (envConfig.remotePostDeploy) {
      commands.push({
        bin: 'ssh',
        args: [...sshBase, targetHost, String(envConfig.remotePostDeploy)],
        label: 'Run remotePostDeploy command',
      });
    }

    return {
      atomic: true,
      targetHost,
      location: `${targetHost}:${currentLink}`,
      releaseDir,
      commands,
    };
  }

  const remoteParent = path.posix.dirname(remoteBase);
  const stageDir = `${remoteBase}.webship-stage-${releaseId}`;
  const prepareScript = `mkdir -p ${shellQuotePosix(remoteParent)} && rm -rf ${shellQuotePosix(stageDir)}`;
  const swapScript =
    `mkdir -p ${shellQuotePosix(remoteBase)} && ` +
    `find ${shellQuotePosix(remoteBase)} -mindepth 1 -maxdepth 1 -exec rm -rf {} + && ` +
    `cp -a ${shellQuotePosix(stageDir)}/. ${shellQuotePosix(remoteBase)}/ && ` +
    `rm -rf ${shellQuotePosix(stageDir)}`;

  const commands = [
    { bin: 'ssh', args: [...sshBase, targetHost, prepareScript], label: 'Prepare remote staging directory' },
    { bin: 'scp', args: [...scpBase, outputDir, `${targetHost}:${stageDir}`], label: 'Upload build artifacts via SCP' },
    { bin: 'ssh', args: [...sshBase, targetHost, swapScript], label: 'Swap staged files into target directory' },
  ];
  if (envConfig.remotePostDeploy) {
    commands.push({
      bin: 'ssh',
      args: [...sshBase, targetHost, String(envConfig.remotePostDeploy)],
      label: 'Run remotePostDeploy command',
    });
  }

  return {
    atomic: false,
    targetHost,
    location: `${targetHost}:${remoteBase}`,
    commands,
  };
}

export const sshAdapter = {
  name: 'ssh',
  supportsRollback: true,

  async deploy(ctx) {
    const { cwd, outputDir, envConfig, releaseId, dryRun, logger } = ctx;
    const plan = buildSshDeployPlan({ outputDir, envConfig, releaseId });

    for (const step of plan.commands) {
      if (dryRun) {
        logger.info(`[dry-run] ${step.label}`);
        logger.dim(`${step.bin} ${step.args.join(' ')}`);
      } else {
        logger.info(step.label);
        await execBinary(step.bin, step.args, { cwd });
      }
    }

    return {
      target: 'ssh',
      location: plan.location,
      releaseDir: plan.releaseDir,
      dryRun: Boolean(dryRun),
    };
  },

  async rollback(ctx) {
    const { cwd, envConfig, targetReleaseId, dryRun, logger } = ctx;
    if (envConfig.atomic === false) {
      throw new Error('Remote SSH rollback requires "atomic": true.');
    }

    const targetHost = `${envConfig.user}@${envConfig.host}`;
    const remoteBase = path.posix.normalize(String(envConfig.remoteDir)).replace(/\/+$/, '');
    const releasesDir = path.posix.join(remoteBase, 'releases');
    const currentLink = path.posix.join(remoteBase, 'current');
    const sshBase = buildSshBaseArgs(envConfig);

    if (dryRun && targetReleaseId) {
      const targetDir = path.posix.join(releasesDir, targetReleaseId);
      logger.info(`[dry-run] Would switch ${targetHost}:${currentLink} -> ${targetDir}`);
      return { releaseId: targetReleaseId, location: `${targetHost}:${currentLink}`, dryRun: true };
    }

    const inspectCmd =
      `basename "$(readlink ${shellQuotePosix(currentLink)} 2>/dev/null || true)"; ` +
      `ls -1t ${shellQuotePosix(releasesDir)} 2>/dev/null || true`;
    const res = await execBinary('ssh', [...sshBase, targetHost, inspectCmd], {
      cwd,
      capture: true,
    });
    const lines = res.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const currentId = lines[0] || '';
    const available = lines.slice(1);

    const chosenId =
      targetReleaseId || available.find((id) => id !== currentId);

    if (!chosenId || !available.includes(chosenId)) {
      throw new Error(
        `No target release available to roll back to on ${targetHost}. Available: ${available.join(', ') || 'none'}`
      );
    }

    const targetReleaseDir = path.posix.join(releasesDir, chosenId);
    const switchCmd = `ln -sfn ${shellQuotePosix(targetReleaseDir)} ${shellQuotePosix(currentLink)}`;

    if (dryRun) {
      logger.info(`[dry-run] Would switch ${targetHost}:${currentLink} -> ${targetReleaseDir}`);
      return { releaseId: chosenId, location: `${targetHost}:${currentLink}`, dryRun: true };
    }

    await execBinary('ssh', [...sshBase, targetHost, switchCmd], { cwd });
    return {
      releaseId: chosenId,
      previousReleaseId: currentId || null,
      location: `${targetHost}:${currentLink}`,
    };
  },
};
