import fs from 'node:fs/promises';
import { sha1File, walkFiles } from '../fs-utils.js';

const DEFAULT_API_BASE = 'https://api.netlify.com/api/v1';

function encodeNetlifyFilePath(relPath) {
  return relPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

async function runWithConcurrency(items, limit, worker) {
  let index = 0;
  async function next() {
    while (index < items.length) {
      const current = items[index];
      index += 1;
      await worker(current);
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
}

export const netlifyAdapter = {
  name: 'netlify',
  supportsRollback: false,

  async deploy(ctx) {
    const { outputDir, envConfig, dryRun, logger } = ctx;
    const apiBaseUrl = (envConfig.apiBaseUrl || DEFAULT_API_BASE).replace(/\/+$/, '');
    const siteId = envConfig.siteId || process.env.NETLIFY_SITE_ID;
    const token = envConfig.token || process.env.NETLIFY_AUTH_TOKEN;

    if (!siteId || siteId.includes('${')) {
      throw new Error('Netlify target requires "siteId" (or NETLIFY_SITE_ID env var).');
    }

    const files = await walkFiles(outputDir);
    const digestMap = {};
    const fileRecords = [];

    for (const file of files) {
      const hash = await sha1File(file.absPath);
      digestMap[`/${file.relPath}`] = hash;
      fileRecords.push({ ...file, sha1: hash });
    }

    if (dryRun) {
      logger.info(`[dry-run] Would create Netlify deploy for site "${siteId}" with ${files.length} files.`);
      return {
        target: 'netlify',
        location: `netlify://${siteId}`,
        fileCount: files.length,
        dryRun: true,
      };
    }

    if (!token || token.includes('${')) {
      throw new Error(
        'Netlify target requires "token" in config or NETLIFY_AUTH_TOKEN environment variable.'
      );
    }

    const createRes = await fetch(
      `${apiBaseUrl}/sites/${encodeURIComponent(siteId)}/deploys`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          files: digestMap,
          draft: Boolean(envConfig.draft),
        }),
      }
    );

    if (!createRes.ok) {
      const bodyText = await createRes.text();
      throw new Error(`Netlify deploy creation failed (${createRes.status}): ${bodyText}`);
    }

    const deploy = await createRes.json();
    const requiredSet = new Set(Array.isArray(deploy.required) ? deploy.required : []);
    const toUpload = fileRecords.filter((record) => requiredSet.has(record.sha1));

    logger.info(
      `Netlify requested ${toUpload.length}/${fileRecords.length} file(s) to upload.`
    );

    await runWithConcurrency(toUpload, 6, async (record) => {
      const buffer = await fs.readFile(record.absPath);
      const encodedPath = encodeNetlifyFilePath(record.relPath);
      const uploadRes = await fetch(
        `${apiBaseUrl}/deploys/${encodeURIComponent(deploy.id)}/files/${encodedPath}`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/octet-stream',
          },
          body: buffer,
        }
      );
      if (!uploadRes.ok) {
        const errBody = await uploadRes.text();
        throw new Error(
          `Failed uploading "${record.relPath}" to Netlify (${uploadRes.status}): ${errBody}`
        );
      }
    });

    const url =
      deploy.deploy_ssl_url ||
      deploy.ssl_url ||
      deploy.url ||
      `https://app.netlify.com/sites/${siteId}/deploys/${deploy.id}`;

    return {
      target: 'netlify',
      location: url,
      deployId: deploy.id,
      fileCount: fileRecords.length,
      uploadedFiles: toUpload.length,
    };
  },
};
