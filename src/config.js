import fs from 'node:fs/promises';
import path from 'node:path';
import { isDirectory, pathExists } from './fs-utils.js';

export const CONFIG_FILENAME = 'webship.config.json';
export const SUPPORTED_TARGETS = ['local', 'ssh', 'git-branch', 'netlify'];

/**
 * Inspect workspace directory to suggest smart defaults for `webship init`.
 */
export async function detectProjectSetup(cwd) {
  const dirName = path.basename(path.resolve(cwd)) || 'my-website';
  let name = dirName.toLowerCase().replace(/[^a-z0-9-_]+/g, '-');
  let buildCommand = '';
  let detectedFramework = 'Static HTML';
  let spa = false;
  let suggestedOutputDir = '';

  const pkgPath = path.join(cwd, 'package.json');
  if (await pathExists(pkgPath)) {
    try {
      const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
      if (pkg.name) name = String(pkg.name);
      if (pkg.scripts?.build) {
        buildCommand = 'npm run build';
      }
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps.vite) {
        detectedFramework = 'Vite';
        suggestedOutputDir = 'dist';
        spa = true;
      } else if (deps.next) {
        detectedFramework = 'Next.js (Static Export)';
        suggestedOutputDir = 'out';
      } else if (deps.astro) {
        detectedFramework = 'Astro';
        suggestedOutputDir = 'dist';
      } else if (deps['react-scripts']) {
        detectedFramework = 'Create React App';
        suggestedOutputDir = 'build';
        spa = true;
      } else if (deps.nuxt) {
        detectedFramework = 'Nuxt (Static)';
        suggestedOutputDir = '.output/public';
      } else if (deps.svelte || deps['@sveltejs/kit']) {
        detectedFramework = 'Svelte';
        suggestedOutputDir = 'build';
      }
    } catch {
      // Ignore malformed package.json during heuristic detection.
    }
  }

  const candidateDirs = [
    suggestedOutputDir,
    'dist',
    'build',
    'out',
    'public',
    '_site',
    'examples/demo-site',
    '.',
  ].filter(Boolean);

  let outputDir = suggestedOutputDir || 'dist';
  for (const candidate of candidateDirs) {
    const absCandidate = path.resolve(cwd, candidate);
    if (await isDirectory(absCandidate)) {
      if (await pathExists(path.join(absCandidate, 'index.html'))) {
        outputDir = candidate;
        break;
      }
    }
  }

  return {
    name,
    outputDir,
    buildCommand,
    spa,
    detectedFramework,
  };
}

/**
 * Replace `${ENV_VAR}` placeholders in strings recursively.
 */
export function interpolateEnvVars(value, env = process.env, missingVars = []) {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Z0-9_]+)\}/gi, (match, varName) => {
      const resolved = env[varName];
      if (resolved === undefined || resolved === '') {
        if (!missingVars.includes(varName)) {
          missingVars.push(varName);
        }
        return match;
      }
      return resolved;
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => interpolateEnvVars(item, env, missingVars));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = interpolateEnvVars(val, env, missingVars);
    }
    return out;
  }
  return value;
}

/**
 * Build a clean default config object for `webship init`.
 */
export function buildDefaultConfig(options = {}) {
  const target = options.target ?? 'local';
  const targetDefaults = {
    local: {
      target: 'local',
      destDir: './.deploy-preview',
      atomic: true,
      keepReleases: 5,
    },
    ssh: {
      target: 'ssh',
      host: 'example.com',
      user: 'deploy',
      port: 22,
      keyPath: '',
      remoteDir: `/var/www/${options.name || 'my-website'}`,
      atomic: true,
      keepReleases: 5,
      remotePostDeploy: '',
    },
    'git-branch': {
      target: 'git-branch',
      remote: 'origin',
      branch: 'gh-pages',
      keepHistory: false,
      nojekyll: true,
      cname: '',
    },
    netlify: {
      target: 'netlify',
      siteId: '${NETLIFY_SITE_ID}',
      token: '${NETLIFY_AUTH_TOKEN}',
      draft: false,
    },
  };

  const envBlock = targetDefaults[target] ?? targetDefaults.local;
  const envName = options.envName || 'production';

  return {
    name: options.name || 'my-website',
    outputDir: options.outputDir || 'dist',
    buildCommand: options.buildCommand ?? '',
    entryFile: 'index.html',
    spa: Boolean(options.spa),
    checks: {
      maxFileSizeMb: 5,
      maxTotalSizeMb: 50,
      checkBrokenLinks: true,
      blockSensitiveFiles: true,
    },
    defaultEnv: envName,
    environments: {
      [envName]: envBlock,
    },
  };
}

/**
 * Load and parse `webship.config.json`.
 */
export async function loadConfig(cwd, customPath) {
  const configPath = path.resolve(cwd, customPath || CONFIG_FILENAME);
  if (!(await pathExists(configPath))) {
    throw new Error(
      `Config file not found: ${configPath}. Run "webship init" first to create one.`
    );
  }
  const raw = await fs.readFile(configPath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${configPath}: ${err.message}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Config in ${configPath} must be a JSON object.`);
  }
  return { config: parsed, configPath };
}

/**
 * Validate target-specific fields for an environment config.
 */
export function validateEnvConfig(envConfig, envName) {
  if (!envConfig || typeof envConfig !== 'object') {
    throw new Error(`Environment "${envName}" configuration is missing or invalid.`);
  }
  const target = envConfig.target;
  if (!SUPPORTED_TARGETS.includes(target)) {
    throw new Error(
      `Unsupported target "${target}" in environment "${envName}". Supported: ${SUPPORTED_TARGETS.join(', ')}`
    );
  }

  if (target === 'local' && !envConfig.destDir) {
    throw new Error(`Environment "${envName}" (local) requires "destDir".`);
  }
  if (target === 'ssh') {
    if (!envConfig.host) throw new Error(`Environment "${envName}" (ssh) requires "host".`);
    if (!envConfig.user) throw new Error(`Environment "${envName}" (ssh) requires "user".`);
    if (!envConfig.remoteDir) {
      throw new Error(`Environment "${envName}" (ssh) requires "remoteDir".`);
    }
  }
  if (target === 'git-branch') {
    if (!envConfig.branch) {
      throw new Error(`Environment "${envName}" (git-branch) requires "branch".`);
    }
    if (!envConfig.remote && !envConfig.remoteUrl) {
      throw new Error(
        `Environment "${envName}" (git-branch) requires "remote" or "remoteUrl".`
      );
    }
  }
  if (target === 'netlify') {
    if (!envConfig.siteId) {
      throw new Error(`Environment "${envName}" (netlify) requires "siteId".`);
    }
  }
}

/**
 * Resolve effective environment, output directory, and interpolated values.
 */
export function resolveDeploymentContext(config, cwd, options = {}) {
  const envProcess = options.env ?? process.env;
  let envName = options.envName || config.defaultEnv;
  let rawEnvConfig;

  if (config.environments && typeof config.environments === 'object') {
    const keys = Object.keys(config.environments);
    if (keys.length === 0) {
      throw new Error('Config "environments" object cannot be empty.');
    }
    if (!envName) {
      envName = config.environments.production ? 'production' : keys[0];
    }
    rawEnvConfig = config.environments[envName];
    if (!rawEnvConfig) {
      throw new Error(
        `Environment "${envName}" not found. Available: ${keys.join(', ')}`
      );
    }
  } else if (config.target) {
    envName = envName || 'default';
    rawEnvConfig = config;
  } else {
    throw new Error('Config must define either "environments" or a top-level "target".');
  }

  const missingVars = [];
  const envConfig = interpolateEnvVars(rawEnvConfig, envProcess, missingVars);

  if (options.validateTarget !== false) {
    validateEnvConfig(envConfig, envName);
  }

  const effectiveOutputDir = options.outputDirOverride || envConfig.outputDir || config.outputDir || 'dist';
  const resolvedOutputDir = path.resolve(cwd, effectiveOutputDir);

  const checks = {
    maxFileSizeMb: 5,
    maxTotalSizeMb: 50,
    checkBrokenLinks: true,
    blockSensitiveFiles: true,
    ...(config.checks ?? {}),
    ...(envConfig.checks ?? {}),
  };

  return {
    name: config.name || path.basename(cwd),
    envName,
    envConfig,
    outputDir: resolvedOutputDir,
    outputDirLabel: effectiveOutputDir,
    buildCommand: envConfig.buildCommand ?? config.buildCommand ?? '',
    entryFile: envConfig.entryFile ?? config.entryFile ?? 'index.html',
    spa: envConfig.spa ?? config.spa ?? false,
    checks,
    missingVars,
  };
}
