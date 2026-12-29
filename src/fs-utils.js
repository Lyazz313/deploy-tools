import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Convert OS-specific path separators to POSIX forward slashes.
 */
export function toPosixPath(filePath) {
  return filePath.split(path.sep).join('/');
}

/**
 * Check if a filesystem path exists.
 */
export async function pathExists(targetPath) {
  try {
    await fs.lstat(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if a path exists and is a directory.
 */
export async function isDirectory(targetPath) {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Recursively walk all files under rootDir.
 * Returns objects sorted deterministically by POSIX relPath.
 */
export async function walkFiles(rootDir, options = {}) {
  const excludeTopDirs = new Set(options.excludeDirs ?? []);
  const results = [];

  async function visit(currentDir) {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const absPath = path.join(currentDir, entry.name);
      const relPath = toPosixPath(path.relative(rootDir, absPath));

      if (entry.isDirectory()) {
        if (excludeTopDirs.has(entry.name) || excludeTopDirs.has(relPath)) {
          continue;
        }
        await visit(absPath);
      } else if (entry.isFile()) {
        const stat = await fs.stat(absPath);
        results.push({
          absPath,
          relPath,
          name: entry.name,
          size: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  }

  await visit(rootDir);
  results.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return results;
}

/**
 * Compute SHA-1 hex digest of a file (used by Netlify File Digest API).
 */
export async function sha1File(filePath) {
  const content = await fs.readFile(filePath);
  return crypto.createHash('sha1').update(content).digest('hex');
}

/**
 * Copy all files from srcDir into destDir cleanly.
 */
export async function copyDirectoryContents(srcDir, destDir, options = {}) {
  const excludeNames = new Set(options.excludeNames ?? []);
  await fs.mkdir(destDir, { recursive: true });
  const entries = await fs.readdir(srcDir, { withFileTypes: true });

  for (const entry of entries) {
    if (excludeNames.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);

    if (entry.isDirectory()) {
      await copyDirectoryContents(srcPath, destPath, options);
    } else if (entry.isFile()) {
      await fs.copyFile(srcPath, destPath);
    }
  }
}

/**
 * Safely resolve a relative path inside baseDir, returning null on path traversal.
 */
export function resolveInside(baseDir, unsafeRelPath) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, unsafeRelPath);
  const rel = path.relative(resolvedBase, resolvedTarget);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return null;
  }
  return resolvedTarget;
}

/**
 * Escape a string for safe inclusion inside single quotes on POSIX shells (remote SSH).
 */
export function shellQuotePosix(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}
