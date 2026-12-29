import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { getAdapter, listAdapters } from './adapters/index.js';
import { runPreflightChecks } from './checker.js';
import {
  buildDefaultConfig,
  CONFIG_FILENAME,
  detectProjectSetup,
  loadConfig,
  resolveDeploymentContext,
  SUPPORTED_TARGETS,
} from './config.js';
import { isDirectory, pathExists } from './fs-utils.js';
import { appendHistory, generateReleaseId, readHistory } from './history.js';
import { createLogger, formatBytes, formatDuration } from './logger.js';
import { startPreviewServer } from './preview.js';
import { getGitMetadata, probeTool, runShellCommand } from './runner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_PATH = path.resolve(__dirname, '..', 'package.json');

async function readVersion() {
  try {
    const pkg = JSON.parse(await fs.readFile(PKG_PATH, 'utf8'));
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function printHelp(logger, version) {
  logger.raw(`webship v${version} - Zero-dependency Website Deploy CLI\n`);
  logger.raw('Usage:');
  logger.raw('  webship <command> [options]\n');
  logger.raw('Commands:');
  logger.raw('  init       Create webship.config.json (auto-detects framework)');
  logger.raw('  check      Run pre-flight checks on build output directory');
  logger.raw('  build      Run the configured build command');
  logger.raw('  preview    Serve build output locally to verify before deploying');
  logger.raw('  deploy     Build, validate, and deploy website to target');
  logger.raw('  history    Show deployment history from .webship/history.json');
  logger.raw('  rollback   Roll back to a previous release (local / ssh atomic)');
  logger.raw('  doctor     Inspect local tools (node, git, ssh, scp) and config');
  logger.raw('  help       Show this help message\n');
  logger.raw('Options:');
  logger.raw('  -e, --env <name>        Target environment from webship.config.json');
  logger.raw('  -c, --config <path>     Custom config file path (default: webship.config.json)');
  logger.raw('  -d, --dir <path>        Override website output directory');
  logger.raw('  -t, --target <type>     Target for init: local | ssh | git-branch | netlify');
  logger.raw('  -p, --port <port>       Port for preview server (default: 4173)');
  logger.raw('      --host <addr>       Host for preview server (default: 127.0.0.1)');
  logger.raw('      --spa               Enable SPA index.html fallback in preview/check');
  logger.raw('      --dry-run           Simulate build/deploy/rollback without making changes');
  logger.raw('      --skip-build        Skip buildCommand during deploy');
  logger.raw('      --skip-check        Skip pre-flight checks during deploy');
  logger.raw('      --allow-sensitive   Warn instead of blocking on sensitive files');
  logger.raw('      --strict            Treat pre-flight warnings as errors');
  logger.raw('  -m, --message <text>    Deployment note / git commit message');
  logger.raw('      --to <releaseId>    Specific release ID for rollback');
  logger.raw('      --limit <n>         Number of history entries to display (default: 10)');
  logger.raw('      --json              Output history as raw JSON');
  logger.raw('  -y, --yes               Accept defaults without interactive prompts');
  logger.raw('  -f, --force             Overwrite existing webship.config.json during init');
  logger.raw('  -h, --help              Show help');
  logger.raw('  -v, --version           Show version');
}

async function promptText(rl, label, defaultValue = '') {
  const suffix = defaultValue !== '' ? ` [${defaultValue}]` : '';
  const answer = (await rl.question(`${label}${suffix}: `)).trim();
  return answer === '' ? defaultValue : answer;
}

async function promptBool(rl, label, defaultValue = false) {
  const hint = defaultValue ? 'Y/n' : 'y/N';
  const answer = (await rl.question(`${label} (${hint}): `)).trim().toLowerCase();
  if (!answer) return defaultValue;
  return answer === 'y' || answer === 'yes' || answer === 'ya';
}

async function handleInit(flags, cwd, logger) {
  const configPath = path.resolve(cwd, flags.config || CONFIG_FILENAME);
  const exists = await pathExists(configPath);
  if (exists && !flags.force) {
    throw new Error(
      `${CONFIG_FILENAME} already exists at ${configPath}. Pass --force to overwrite.`
    );
  }

  const detected = await detectProjectSetup(cwd);
  logger.heading('Webship Init');
  logger.info(`Detected setup: ${detected.detectedFramework}`);

  const chosenTarget = flags.target || 'local';
  if (!SUPPORTED_TARGETS.includes(chosenTarget)) {
    throw new Error(
      `Unsupported target "${chosenTarget}". Supported: ${SUPPORTED_TARGETS.join(', ')}`
    );
  }

  const nonInteractive = Boolean(flags.yes || !process.stdin.isTTY);
  let config;

  if (nonInteractive) {
    config = buildDefaultConfig({
      name: detected.name,
      outputDir: flags.dir || detected.outputDir,
      buildCommand: detected.buildCommand,
      spa: flags.spa ?? detected.spa,
      target: chosenTarget,
      envName: flags.env || 'production',
    });
  } else {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      const name = await promptText(rl, 'Project name', detected.name);
      const outputDir = await promptText(
        rl,
        'Build output directory',
        flags.dir || detected.outputDir
      );
      const buildCommand = await promptText(
        rl,
        'Build command (leave empty for static site)',
        detected.buildCommand
      );
      const spa = await promptBool(rl, 'Single Page App (SPA) routing?', detected.spa);
      const envName = await promptText(rl, 'Default environment name', flags.env || 'production');
      const target = await promptText(
        rl,
        `Deploy target (${SUPPORTED_TARGETS.join(' / ')})`,
        chosenTarget
      );

      if (!SUPPORTED_TARGETS.includes(target)) {
        throw new Error(
          `Unsupported target "${target}". Supported: ${SUPPORTED_TARGETS.join(', ')}`
        );
      }

      config = buildDefaultConfig({
        name,
        outputDir,
        buildCommand,
        spa,
        target,
        envName,
      });

      const envBlock = config.environments[envName];
      if (target === 'local') {
        envBlock.destDir = await promptText(rl, 'Local deploy destination', envBlock.destDir);
      } else if (target === 'ssh') {
        envBlock.host = await promptText(rl, 'SSH host', envBlock.host);
        envBlock.user = await promptText(rl, 'SSH user', envBlock.user);
        envBlock.port = Number(await promptText(rl, 'SSH port', String(envBlock.port)));
        envBlock.remoteDir = await promptText(rl, 'Remote directory', envBlock.remoteDir);
        envBlock.keyPath = await promptText(rl, 'SSH private key path (optional)', '');
        envBlock.remotePostDeploy = await promptText(
          rl,
          'Remote SSH post-deploy command (optional)',
          ''
        );
      } else if (target === 'git-branch') {
        envBlock.remote = await promptText(rl, 'Git remote name', envBlock.remote);
        envBlock.branch = await promptText(rl, 'Target branch', envBlock.branch);
        envBlock.cname = await promptText(rl, 'Custom domain CNAME (optional)', '');
      } else if (target === 'netlify') {
        envBlock.siteId = await promptText(rl, 'Netlify Site ID (or ${NETLIFY_SITE_ID})', envBlock.siteId);
      }
    } finally {
      rl.close();
    }
  }

  await fs.mkdir(path.dirname(configPath), { recursive: true });
  await fs.writeFile(configPath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  logger.success(`Created ${configPath}`);
  logger.dim('Next: run "webship check", "webship preview", or "webship deploy --dry-run"');
  return 0;
}

function printPreflightReport(result, logger) {
  logger.kv('Files', String(result.stats.fileCount));
  logger.kv('HTML pages', String(result.stats.htmlCount));
  logger.kv('Total size', formatBytes(result.stats.totalBytes));

  if (result.stats.largestFiles.length > 0) {
    const top = result.stats.largestFiles[0];
    logger.kv('Largest file', `${top.relPath} (${formatBytes(top.size)})`);
  }

  for (const err of result.errors) {
    logger.error(err);
  }
  for (const warning of result.warnings) {
    logger.warn(warning);
  }
  for (const note of result.notes) {
    logger.dim(note);
  }
}

async function handleCheck(flags, cwd, logger) {
  let outputDir;
  let checkOpts = {
    strict: Boolean(flags.strict),
    allowSensitive: Boolean(flags['allow-sensitive']),
    spa: Boolean(flags.spa),
  };

  const configPath = path.resolve(cwd, flags.config || CONFIG_FILENAME);
  if (await pathExists(configPath)) {
    const { config } = await loadConfig(cwd, flags.config);
    const ctx = resolveDeploymentContext(config, cwd, {
      envName: flags.env,
      outputDirOverride: flags.dir,
      validateTarget: false,
    });
    outputDir = ctx.outputDir;
    checkOpts = {
      ...ctx.checks,
      entryFile: ctx.entryFile,
      spa: flags.spa ?? ctx.spa,
      strict: Boolean(flags.strict),
      allowSensitive: Boolean(flags['allow-sensitive']),
    };
  } else if (flags.dir) {
    outputDir = path.resolve(cwd, flags.dir);
  } else {
    throw new Error(
      `No ${CONFIG_FILENAME} found in ${cwd}. Pass --dir <path> or run "webship init".`
    );
  }

  logger.heading(`Pre-flight Check: ${outputDir}`);
  const result = await runPreflightChecks(outputDir, checkOpts);
  printPreflightReport(result, logger);

  if (result.ok) {
    logger.success('Pre-flight checks passed.');
    return 0;
  }
  logger.error('Pre-flight checks failed.');
  return 1;
}

async function handleBuild(flags, cwd, logger) {
  const { config } = await loadConfig(cwd, flags.config);
  const ctx = resolveDeploymentContext(config, cwd, {
    envName: flags.env,
    outputDirOverride: flags.dir,
    validateTarget: false,
  });

  if (!ctx.buildCommand) {
    logger.info('No "buildCommand" configured; nothing to build.');
    return 0;
  }

  logger.heading(`Building (${ctx.envName}): ${ctx.buildCommand}`);
  if (flags['dry-run']) {
    logger.info(`[dry-run] Would execute: ${ctx.buildCommand}`);
    return 0;
  }

  const startedAt = Date.now();
  await runShellCommand(ctx.buildCommand, { cwd });
  logger.success(`Build completed in ${formatDuration(Date.now() - startedAt)}.`);
  return 0;
}

async function handlePreview(flags, cwd, logger) {
  let dir = flags.dir ? path.resolve(cwd, flags.dir) : '';
  let spa = Boolean(flags.spa);

  const configPath = path.resolve(cwd, flags.config || CONFIG_FILENAME);
  if (await pathExists(configPath)) {
    const { config } = await loadConfig(cwd, flags.config);
    const ctx = resolveDeploymentContext(config, cwd, {
      envName: flags.env,
      outputDirOverride: flags.dir,
      validateTarget: false,
    });
    if (!dir) dir = ctx.outputDir;
    if (!flags.spa) spa = Boolean(ctx.spa);
  }

  if (!dir) {
    throw new Error(
      `No output directory specified. Pass --dir <path> or create ${CONFIG_FILENAME}.`
    );
  }
  if (!(await isDirectory(dir))) {
    throw new Error(`Preview directory does not exist: ${dir}`);
  }

  const port = flags.port ? Number(flags.port) : 4173;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port "${flags.port}".`);
  }

  const instance = await startPreviewServer({
    dir,
    host: flags.host || '127.0.0.1',
    port,
    spa,
    logger,
  });

  logger.heading('Webship Preview Server');
  logger.kv('URL', instance.url);
  logger.kv('Directory', dir);
  logger.kv('SPA mode', spa ? 'enabled' : 'disabled');
  logger.info('Press Ctrl+C to stop the preview server.');

  await new Promise((resolve) => {
    const shutdown = async () => {
      logger.info('Stopping preview server...');
      await instance.close();
      resolve();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });

  return 0;
}

async function handleDeploy(flags, cwd, logger) {
  const startedAt = Date.now();
  const { config } = await loadConfig(cwd, flags.config);
  const ctx = resolveDeploymentContext(config, cwd, {
    envName: flags.env,
    outputDirOverride: flags.dir,
  });

  const dryRun = Boolean(flags['dry-run']);
  if (ctx.missingVars.length > 0 && !dryRun) {
    throw new Error(
      `Missing environment variable(s) referenced in config: ${ctx.missingVars.join(', ')}`
    );
  }

  const releaseId = generateReleaseId();
  const adapter = getAdapter(ctx.envConfig.target);
  const git = await getGitMetadata(cwd);

  logger.heading(
    `Deploying "${ctx.name}" -> ${ctx.envName} (${ctx.envConfig.target})${dryRun ? ' [DRY RUN]' : ''}`
  );
  logger.kv('Release ID', releaseId);
  logger.kv('Output dir', ctx.outputDir);
  if (git.shortCommit) {
    logger.kv('Git', `${git.branch} @ ${git.shortCommit}${git.dirty ? ' (dirty)' : ''}`);
  }

  const shouldBuild = Boolean(ctx.buildCommand) && !flags['skip-build'];
  const shouldCheck = !flags['skip-check'];
  const totalSteps = 1 + (shouldBuild ? 1 : 0) + (shouldCheck ? 1 : 0);
  let currentStep = 0;

  try {
    if (shouldBuild) {
      currentStep += 1;
      logger.step(currentStep, totalSteps, `Running build: ${ctx.buildCommand}`);
      if (dryRun) {
        logger.info(`[dry-run] Would run build command: ${ctx.buildCommand}`);
      } else {
        await runShellCommand(ctx.buildCommand, { cwd });
      }
    }

    let checkStats = { fileCount: 0, totalBytes: 0 };
    if (shouldCheck) {
      currentStep += 1;
      logger.step(currentStep, totalSteps, 'Running pre-flight checks');
      const checkResult = await runPreflightChecks(ctx.outputDir, {
        ...ctx.checks,
        entryFile: ctx.entryFile,
        spa: ctx.spa,
        strict: Boolean(flags.strict),
        allowSensitive: Boolean(flags['allow-sensitive']),
      });
      checkStats = checkResult.stats;
      printPreflightReport(checkResult, logger);
      if (!checkResult.ok) {
        throw new Error('Aborted deployment due to failed pre-flight checks.');
      }
    }

    const preDeploy = ctx.envConfig.preDeploy ?? config.preDeploy;
    if (preDeploy) {
      logger.info(`Running preDeploy hook: ${preDeploy}`);
      if (!dryRun) await runShellCommand(preDeploy, { cwd });
    }

    currentStep += 1;
    logger.step(currentStep, totalSteps, `Uploading via "${adapter.name}" adapter`);
    const result = await adapter.deploy({
      cwd,
      outputDir: ctx.outputDir,
      envName: ctx.envName,
      envConfig: ctx.envConfig,
      releaseId,
      message: flags.message,
      dryRun,
      logger,
    });

    const postDeploy = ctx.envConfig.postDeploy ?? config.postDeploy;
    if (postDeploy) {
      logger.info(`Running postDeploy hook: ${postDeploy}`);
      if (!dryRun) {
        await runShellCommand(postDeploy, { cwd });
      }
    }

    const durationMs = Date.now() - startedAt;
    if (!dryRun) {
      await appendHistory(cwd, {
        releaseId,
        timestamp: new Date().toISOString(),
        status: result.skipped ? 'skipped' : 'success',
        env: ctx.envName,
        target: ctx.envConfig.target,
        location: result.location,
        fileCount: result.fileCount ?? checkStats.fileCount,
        totalBytes: checkStats.totalBytes,
        commit: git.shortCommit,
        branch: git.branch,
        message: flags.message || null,
        durationMs,
      });
    }

    logger.success(
      `${dryRun ? 'Dry-run finished' : 'Deployment succeeded'} in ${formatDuration(durationMs)}.`
    );
    if (result.location) {
      logger.kv('Target URL / Path', result.location);
    }
    return 0;
  } catch (err) {
    if (!dryRun) {
      await appendHistory(cwd, {
        releaseId,
        timestamp: new Date().toISOString(),
        status: 'failed',
        env: ctx.envName,
        target: ctx.envConfig.target,
        error: err.message,
        commit: git.shortCommit,
        branch: git.branch,
        message: flags.message || null,
        durationMs: Date.now() - startedAt,
      });
    }
    throw err;
  }
}

async function handleHistory(flags, cwd, logger) {
  const entries = await readHistory(cwd);
  const limit = flags.limit ? Math.max(1, Number(flags.limit)) : 10;
  const sliced = entries.slice(0, limit);

  if (flags.json) {
    logger.raw(JSON.stringify(sliced, null, 2));
    return 0;
  }

  logger.heading('Deployment History');
  if (sliced.length === 0) {
    logger.info('No deployments recorded yet.');
    return 0;
  }

  for (const item of sliced) {
    const statusBadge =
      item.status === 'success'
        ? 'OK'
        : item.status === 'rollback'
          ? 'ROLLBACK'
          : item.status === 'skipped'
            ? 'SKIP'
            : 'FAIL';
    const commitPart = item.commit ? ` (${item.commit})` : '';
    const sizePart = item.totalBytes ? ` · ${formatBytes(item.totalBytes)}` : '';
    logger.raw(
      `  [${statusBadge}] ${item.releaseId}  ${item.timestamp}  ${item.env}:${item.target}${commitPart}${sizePart}`
    );
    if (item.location) logger.dim(`    -> ${item.location}`);
    if (item.error) logger.dim(`    error: ${item.error}`);
  }
  return 0;
}

async function handleRollback(flags, cwd, logger) {
  const { config } = await loadConfig(cwd, flags.config);
  const ctx = resolveDeploymentContext(config, cwd, {
    envName: flags.env,
    outputDirOverride: flags.dir,
  });

  const adapter = getAdapter(ctx.envConfig.target);
  if (!adapter.supportsRollback || typeof adapter.rollback !== 'function') {
    throw new Error(
      `Target "${ctx.envConfig.target}" does not support automatic rollback. Redeploy the desired commit/version instead.`
    );
  }

  const dryRun = Boolean(flags['dry-run']);
  logger.heading(
    `Rolling back "${ctx.name}" (${ctx.envName}:${ctx.envConfig.target})${dryRun ? ' [DRY RUN]' : ''}`
  );

  const res = await adapter.rollback({
    cwd,
    envName: ctx.envName,
    envConfig: ctx.envConfig,
    targetReleaseId: flags.to,
    dryRun,
    logger,
  });

  if (!dryRun) {
    await appendHistory(cwd, {
      releaseId: res.releaseId,
      timestamp: new Date().toISOString(),
      status: 'rollback',
      env: ctx.envName,
      target: ctx.envConfig.target,
      location: res.location,
      message: `Rolled back from ${res.previousReleaseId || 'unknown'}`,
      durationMs: 0,
    });
  }

  logger.success(`Active release is now ${res.releaseId}.`);
  logger.kv('Location', res.location);
  return 0;
}

async function handleDoctor(flags, cwd, logger) {
  logger.heading('Webship Doctor');

  const nodeVer = process.version;
  logger.success(`node: ${nodeVer}`);

  const tools = [
    ['git', ['--version']],
    ['ssh', ['-V']],
    ['scp', []],
  ];

  for (const [bin, args] of tools) {
    const info = await probeTool(bin, args);
    if (info.available) {
      const displayVersion =
        /^usage:/i.test(info.version) ? 'available' : info.version;
      logger.success(`${bin}: ${displayVersion}`);
    } else {
      logger.warn(`${bin}: not found in PATH`);
    }
  }

  logger.kv('Adapters', listAdapters().join(', '));

  const configPath = path.resolve(cwd, flags.config || CONFIG_FILENAME);
  if (!(await pathExists(configPath))) {
    logger.warn(`Config not found: ${configPath} (run "webship init")`);
    return 0;
  }

  try {
    const { config } = await loadConfig(cwd, flags.config);
    logger.success(`Config valid JSON: ${configPath}`);
    const envNames = config.environments ? Object.keys(config.environments) : ['default'];
    for (const envName of envNames) {
      const ctx = resolveDeploymentContext(config, cwd, { envName });
      if (ctx.missingVars.length > 0) {
        logger.warn(
          `Environment "${envName}" (${ctx.envConfig.target}): missing env vars [${ctx.missingVars.join(', ')}]`
        );
      } else {
        logger.success(
          `Environment "${envName}" (${ctx.envConfig.target}) -> outputDir: ${ctx.outputDirLabel}`
        );
      }
    }
  } catch (err) {
    logger.error(`Config error: ${err.message}`);
    return 1;
  }

  return 0;
}

export async function runCli(argv = [], io = {}) {
  const cwd = io.cwd ? path.resolve(io.cwd) : process.cwd();
  const logger = createLogger({
    stdout: io.stdout ?? process.stdout,
    stderr: io.stderr ?? process.stderr,
    color: io.color,
  });

  const version = await readVersion();

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' },
        config: { type: 'string', short: 'c' },
        env: { type: 'string', short: 'e' },
        dir: { type: 'string', short: 'd' },
        target: { type: 'string', short: 't' },
        port: { type: 'string', short: 'p' },
        host: { type: 'string' },
        spa: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        'skip-build': { type: 'boolean' },
        'skip-check': { type: 'boolean' },
        'allow-sensitive': { type: 'boolean' },
        strict: { type: 'boolean' },
        yes: { type: 'boolean', short: 'y' },
        force: { type: 'boolean', short: 'f' },
        message: { type: 'string', short: 'm' },
        to: { type: 'string' },
        limit: { type: 'string' },
        json: { type: 'boolean' },
      },
    });
  } catch (err) {
    logger.error(err.message);
    logger.dim('Run "webship --help" to see valid options.');
    return 1;
  }

  const { values: flags, positionals } = parsed;
  const command = positionals[0];

  if (flags.version) {
    logger.raw(`webship v${version}`);
    return 0;
  }

  if (flags.help || !command || command === 'help') {
    printHelp(logger, version);
    return 0;
  }

  try {
    switch (command) {
      case 'init':
        return await handleInit(flags, cwd, logger);
      case 'check':
        return await handleCheck(flags, cwd, logger);
      case 'build':
        return await handleBuild(flags, cwd, logger);
      case 'preview':
        return await handlePreview(flags, cwd, logger);
      case 'deploy':
        return await handleDeploy(flags, cwd, logger);
      case 'history':
        return await handleHistory(flags, cwd, logger);
      case 'rollback':
        return await handleRollback(flags, cwd, logger);
      case 'doctor':
        return await handleDoctor(flags, cwd, logger);
      default:
        logger.error(`Unknown command "${command}".`);
        printHelp(logger, version);
        return 1;
    }
  } catch (err) {
    logger.error(err.message || String(err));
    return 1;
  }
}
