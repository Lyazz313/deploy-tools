import fs from 'node:fs/promises';
import path from 'node:path';
import { formatBytes } from './logger.js';
import { isDirectory, pathExists, resolveInside, walkFiles } from './fs-utils.js';

const SENSITIVE_PATTERNS = [
  /^\.env(\..+)?$/i,
  /^\.git$/i,
  /^\.npmrc$/i,
  /^\.htpasswd$/i,
  /^id_(rsa|dsa|ed25519|ecdsa)(\.pub)?$/i,
  /^secrets?\.(json|ya?ml|toml)$/i,
  /^service-account.*\.json$/i,
  /\.(pem|key|p12|pfx)$/i,
];

const EXTERNAL_OR_IGNORED_REF =
  /^(https?:|\/\/|data:|blob:|mailto:|tel:|javascript:|#)/i;

export function isSensitivePath(relPath) {
  const segments = relPath.split('/');
  if (segments.includes('.git')) return true;
  const filename = segments[segments.length - 1];
  // Allow common legitimate public dotfiles like .nojekyll, .htaccess, .well-known
  if (filename === '.nojekyll' || filename === '.htaccess') return false;
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(filename));
}

function extractAssetRefs(htmlContent) {
  const refs = [];
  const attrRegex =
    /<(?:link|script|img|source|video|audio)\b[^>]*\b(?:href|src|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let match;
  while ((match = attrRegex.exec(htmlContent)) !== null) {
    const raw = (match[1] ?? match[2] ?? '').trim();
    if (raw) refs.push(raw);
  }
  return refs;
}

async function resolveAssetExists(outputDir, htmlRelPath, ref, fileSet) {
  const cleanRef = ref.split('#')[0].split('?')[0].trim();
  if (!cleanRef || EXTERNAL_OR_IGNORED_REF.test(cleanRef)) return true;
  if (cleanRef.includes('{{') || cleanRef.includes('${')) return true;

  let decoded;
  try {
    decoded = decodeURIComponent(cleanRef);
  } catch {
    decoded = cleanRef;
  }

  let targetAbs;
  if (decoded.startsWith('/')) {
    targetAbs = resolveInside(outputDir, decoded.slice(1));
  } else {
    const htmlDir = path.posix.dirname(htmlRelPath);
    const joined = htmlDir === '.' ? decoded : path.posix.join(htmlDir, decoded);
    targetAbs = resolveInside(outputDir, joined);
  }

  if (!targetAbs) return false;
  const relFromOutput = path.relative(outputDir, targetAbs).split(path.sep).join('/');
  if (fileSet.has(relFromOutput)) return true;
  if (fileSet.has(`${relFromOutput.replace(/\/$/, '')}/index.html`)) return true;

  return pathExists(targetAbs);
}

/**
 * Run pre-flight checks on a website build output directory.
 */
export async function runPreflightChecks(outputDir, options = {}) {
  const errors = [];
  const warnings = [];
  const notes = [];
  const entryFile = options.entryFile === undefined ? 'index.html' : options.entryFile;
  const maxFileSizeBytes = (options.maxFileSizeMb ?? 5) * 1024 * 1024;
  const maxTotalSizeBytes = (options.maxTotalSizeMb ?? 50) * 1024 * 1024;
  const checkBrokenLinks = options.checkBrokenLinks ?? true;
  const blockSensitiveFiles = options.blockSensitiveFiles ?? true;
  const allowSensitive = options.allowSensitive ?? false;

  if (!(await isDirectory(outputDir))) {
    errors.push(`Output directory does not exist: ${outputDir}`);
    return {
      ok: false,
      errors,
      warnings,
      notes,
      stats: { fileCount: 0, totalBytes: 0, htmlCount: 0, largestFiles: [] },
    };
  }

  const files = await walkFiles(outputDir);
  if (files.length === 0) {
    errors.push(`Output directory is empty: ${outputDir}`);
    return {
      ok: false,
      errors,
      warnings,
      notes,
      stats: { fileCount: 0, totalBytes: 0, htmlCount: 0, largestFiles: [] },
    };
  }

  const fileSet = new Set(files.map((f) => f.relPath));
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  const htmlFiles = files.filter((f) => /\.html?$/i.test(f.relPath));
  const largestFiles = [...files]
    .sort((a, b) => b.size - a.size)
    .slice(0, 5)
    .map((f) => ({ relPath: f.relPath, size: f.size }));

  if (entryFile && !fileSet.has(entryFile)) {
    errors.push(`Missing entry file "${entryFile}" in ${outputDir}.`);
  }

  for (const file of files) {
    if (isSensitivePath(file.relPath)) {
      const msg = `Sensitive file detected in build output: ${file.relPath}`;
      if (blockSensitiveFiles && !allowSensitive) {
        errors.push(msg);
      } else {
        warnings.push(msg);
      }
    }

    if (file.size > maxFileSizeBytes) {
      warnings.push(
        `Large file (${formatBytes(file.size)} > ${options.maxFileSizeMb ?? 5} MB): ${file.relPath}`
      );
    }
  }

  if (totalBytes > maxTotalSizeBytes) {
    warnings.push(
      `Total bundle size (${formatBytes(totalBytes)}) exceeds ${options.maxTotalSizeMb ?? 50} MB.`
    );
  }

  if (checkBrokenLinks) {
    for (const htmlFile of htmlFiles) {
      const content = await fs.readFile(htmlFile.absPath, 'utf8');
      const refs = extractAssetRefs(content);
      for (const ref of refs) {
        const ok = await resolveAssetExists(outputDir, htmlFile.relPath, ref, fileSet);
        if (!ok) {
          warnings.push(`Broken asset reference in ${htmlFile.relPath}: "${ref}"`);
        }
      }
    }
  }

  if (!options.spa && !fileSet.has('404.html')) {
    notes.push('Tip: Consider adding a custom 404.html page for non-SPA static hosting.');
  }

  const strict = Boolean(options.strict);
  const ok = errors.length === 0 && (!strict || warnings.length === 0);

  return {
    ok,
    errors,
    warnings,
    notes,
    stats: {
      fileCount: files.length,
      totalBytes,
      htmlCount: htmlFiles.length,
      largestFiles,
    },
  };
}
