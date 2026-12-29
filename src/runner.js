import { spawn } from 'node:child_process';

/**
 * Execute an external binary directly (no shell interpolation).
 */
export function execBinary(bin, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: options.cwd ?? process.cwd(),
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      shell: false,
    });

    let stdout = '';
    let stderr = '';

    if (options.capture) {
      child.stdout?.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr?.on('data', (chunk) => {
        stderr += chunk.toString();
      });
    }

    child.on('error', (err) => {
      reject(new Error(`Failed to run "${bin}": ${err.message}`));
    });

    child.on('close', (code) => {
      if (code !== 0 && !options.ignoreExitCode) {
        const detail = stderr.trim() || stdout.trim();
        reject(
          new Error(
            `"${bin} ${args.join(' ')}" exited with code ${code}${detail ? `: ${detail}` : ''}`
          )
        );
        return;
      }
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

/**
 * Execute a shell command string (buildCommand, preDeploy, postDeploy).
 */
export function runShellCommand(command, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd: options.cwd ?? process.cwd(),
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      shell: true,
    });

    let stdout = '';
    let stderr = '';

    if (options.capture) {
      child.stdout?.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr?.on('data', (chunk) => {
        stderr += chunk.toString();
      });
    }

    child.on('error', (err) => {
      reject(new Error(`Failed to run shell command "${command}": ${err.message}`));
    });

    child.on('close', (code) => {
      if (code !== 0) {
        const detail = stderr.trim() || stdout.trim();
        reject(
          new Error(
            `Command "${command}" failed with exit code ${code}${detail ? `: ${detail}` : ''}`
          )
        );
        return;
      }
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

/**
 * Best-effort lookup of current git branch and commit hash.
 */
export async function getGitMetadata(cwd) {
  try {
    const commitRes = await execBinary('git', ['rev-parse', 'HEAD'], {
      cwd,
      capture: true,
    });
    const branchRes = await execBinary(
      'git',
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      { cwd, capture: true }
    );
    const statusRes = await execBinary('git', ['status', '--porcelain'], {
      cwd,
      capture: true,
    });
    return {
      isGitRepo: true,
      commit: commitRes.stdout,
      shortCommit: commitRes.stdout.slice(0, 7),
      branch: branchRes.stdout,
      dirty: statusRes.stdout.length > 0,
    };
  } catch {
    return {
      isGitRepo: false,
      commit: null,
      shortCommit: null,
      branch: null,
      dirty: false,
    };
  }
}

/**
 * Check if a CLI binary exists and retrieve its first version line.
 */
export async function probeTool(bin, versionArgs = ['--version']) {
  try {
    const res = await execBinary(bin, versionArgs, {
      capture: true,
      ignoreExitCode: true,
    });
    const text = res.stdout || res.stderr || '';
    return {
      available: true,
      version: text.split(/\r?\n/)[0] || 'installed',
    };
  } catch {
    return { available: false, version: null };
  }
}
