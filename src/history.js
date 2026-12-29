import fs from 'node:fs/promises';
import path from 'node:path';
import { pathExists } from './fs-utils.js';

const HISTORY_REL_PATH = path.join('.webship', 'history.json');

let lastTimestampMs = 0;

/**
 * Generate a strictly monotonic UTC timestamp release ID, e.g. 20261227-061500123-a3f9.
 */
export function generateReleaseId(now = new Date()) {
  let msNow = now.getTime();
  if (msNow <= lastTimestampMs) {
    msNow = lastTimestampMs + 1;
  }
  lastTimestampMs = msNow;

  const dt = new Date(msNow);
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const datePart = `${dt.getUTCFullYear()}${pad(dt.getUTCMonth() + 1)}${pad(dt.getUTCDate())}`;
  const timePart = `${pad(dt.getUTCHours())}${pad(dt.getUTCMinutes())}${pad(dt.getUTCSeconds())}${pad(dt.getUTCMilliseconds(), 3)}`;
  const rand = Math.random().toString(16).slice(2, 6);
  return `${datePart}-${timePart}-${rand}`;
}

export async function readHistory(cwd) {
  const historyPath = path.join(cwd, HISTORY_REL_PATH);
  if (!(await pathExists(historyPath))) {
    return [];
  }
  try {
    const data = JSON.parse(await fs.readFile(historyPath, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function appendHistory(cwd, entry, maxEntries = 100) {
  const historyPath = path.join(cwd, HISTORY_REL_PATH);
  await fs.mkdir(path.dirname(historyPath), { recursive: true });
  const existing = await readHistory(cwd);
  const updated = [entry, ...existing].slice(0, maxEntries);
  await fs.writeFile(historyPath, JSON.stringify(updated, null, 2) + '\n', 'utf8');
  return updated;
}
