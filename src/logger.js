/**
 * Terminal logger with ANSI color support (respecting NO_COLOR) and formatters.
 */

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value.toFixed(value >= 100 ? 0 : 2)} ${units[unitIdx]}`;
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function createLogger(options = {}) {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const useColor =
    options.color ??
    (!process.env.NO_COLOR && Boolean(stdout.isTTY));

  const paint = (code, text) => (useColor ? `${code}${text}${ANSI.reset}` : text);

  return {
    useColor,
    paint,
    raw(line = '') {
      stdout.write(`${line}\n`);
    },
    heading(text) {
      stdout.write(`\n${paint(ANSI.bold + ANSI.cyan, text)}\n`);
    },
    step(index, total, text) {
      const prefix = paint(ANSI.cyan, `[${index}/${total}]`);
      stdout.write(`${prefix} ${paint(ANSI.bold, text)}\n`);
    },
    info(text) {
      stdout.write(`${paint(ANSI.blue, 'i')} ${text}\n`);
    },
    success(text) {
      stdout.write(`${paint(ANSI.green, '✓')} ${text}\n`);
    },
    warn(text) {
      stdout.write(`${paint(ANSI.yellow, '!')} ${paint(ANSI.yellow, text)}\n`);
    },
    error(text) {
      stderr.write(`${paint(ANSI.red, '✗')} ${paint(ANSI.red, text)}\n`);
    },
    dim(text) {
      stdout.write(`  ${paint(ANSI.gray, text)}\n`);
    },
    kv(label, value) {
      stdout.write(`  ${paint(ANSI.gray, `${label}:`)} ${value}\n`);
    },
  };
}
