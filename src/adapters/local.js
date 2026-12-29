import fs from 'node:fs/promises';
import path from 'node:path';
import { copyDirectoryContents, isDirectory, pathExists, walkFiles } from '../fs-utils.js';

async function updateCurrentLink(releasesDir, releaseId, currentLinkPath) {
  const targetReleaseDir = path.join(releasesDir, releaseId);
  const tempLinkPath = `${currentLinkPath}.tmp-${Date.now()}`;
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';

  let linked = false;
  try {
    await fs.symlink(targetReleaseDir, tempLinkPath, linkType);
    linked = true;
  } catch (err) {
    await fs.rm(tempLinkPath, { recursive: true, force: true }).catch(() => {});
    if (err.code !== 'EPERM' && err.code !== 'ENOTSUP' && err.code !== 'EACCES') {
      throw err;
    }
  }

  if (!linked) {
    // Fallback when symlinks/junctions are restricted by OS policy or sandbox.
    await copyDirectoryContents(targetReleaseDir, tempLinkPath);
  }

  if (await pathExists(currentLinkPath)) {
    await fs.rm(currentLinkPath, { recursive: true, force: true });
  }
  await fs.rename(tempLinkPath, currentLinkPath);
  await fs.writeFile(
    path.join(path.dirname(currentLinkPath), '.current-release'),
    `${releaseId}\n`,
    'utf8'
  );
}

async function listReleaseIds(releasesDir) {
  if (!(await isDirectory(releasesDir))) return [];
  const entries = await fs.readdir(releasesDir, { withFileTypes: true });
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .reverse();
}

async function pruneOldReleases(releasesDir, keepReleases, activeReleaseId) {
  const releaseIds = await listReleaseIds(releasesDir);
  const toDelete = releaseIds.slice(keepReleases).filter((id) => id !== activeReleaseId);
  for (const id of toDelete) {
    await fs.rm(path.join(releasesDir, id), { recursive: true, force: true });
  }
  return toDelete;
}

export const localAdapter = {
  name: 'local',
  supportsRollback: true,

  async deploy(ctx) {
    const { cwd, outputDir, envConfig, releaseId, dryRun, logger } = ctx;
    const destDir = path.resolve(cwd, envConfig.destDir);
    const atomic = envConfig.atomic !== false;
    const keepReleases = Math.max(1, Number(envConfig.keepReleases ?? 5));
    const files = await walkFiles(outputDir);

    if (dryRun) {
      logger.info(`[dry-run] Would deploy ${files.length} files to ${destDir}`);
      if (atomic) {
        logger.dim(`Atomic release folder: ${path.join(destDir, 'releases', releaseId)}`);
        logger.dim(`Current link: ${path.join(destDir, 'current')}`);
      }
      return {
        target: 'local',
        location: atomic ? path.join(destDir, 'current') : destDir,
        fileCount: files.length,
        dryRun: true,
      };
    }

    if (atomic) {
      const releasesDir = path.join(destDir, 'releases');
      const releaseDir = path.join(releasesDir, releaseId);
      const currentLink = path.join(destDir, 'current');

      await fs.mkdir(releasesDir, { recursive: true });
      await copyDirectoryContents(outputDir, releaseDir);
      await updateCurrentLink(releasesDir, releaseId, currentLink);
      const pruned = await pruneOldReleases(releasesDir, keepReleases, releaseId);
      if (pruned.length > 0) {
        logger.dim(`Pruned ${pruned.length} old release(s).`);
      }

      return {
        target: 'local',
        location: currentLink,
        releaseDir,
        fileCount: files.length,
      };
    }

    await fs.rm(destDir, { recursive: true, force: true });
    await copyDirectoryContents(outputDir, destDir);
    return {
      target: 'local',
      location: destDir,
      fileCount: files.length,
    };
  },

  async rollback(ctx) {
    const { cwd, envConfig, targetReleaseId, dryRun, logger } = ctx;
    if (envConfig.atomic === false) {
      throw new Error('Rollback is only available when "atomic": true on local target.');
    }

    const destDir = path.resolve(cwd, envConfig.destDir);
    const releasesDir = path.join(destDir, 'releases');
    const currentLink = path.join(destDir, 'current');
    const pointerFile = path.join(destDir, '.current-release');

    const releases = await listReleaseIds(releasesDir);
    if (releases.length < 2 && !targetReleaseId) {
      throw new Error(`Not enough releases in ${releasesDir} to roll back.`);
    }

    let currentId = null;
    if (await pathExists(pointerFile)) {
      currentId = (await fs.readFile(pointerFile, 'utf8')).trim();
    }

    const chosenId =
      targetReleaseId || releases.find((id) => id !== currentId) || releases[1];

    if (!chosenId || !releases.includes(chosenId)) {
      throw new Error(
        `Release "${targetReleaseId || chosenId}" not found in ${releasesDir}. Available: ${releases.join(', ')}`
      );
    }

    if (dryRun) {
      logger.info(`[dry-run] Would switch ${currentLink} -> release ${chosenId}`);
      return { releaseId: chosenId, location: currentLink, dryRun: true };
    }

    await updateCurrentLink(releasesDir, chosenId, currentLink);
    return {
      releaseId: chosenId,
      previousReleaseId: currentId,
      location: currentLink,
    };
  },
};
