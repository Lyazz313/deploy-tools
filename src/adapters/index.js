import { localAdapter } from './local.js';
import { sshAdapter } from './ssh.js';
import { gitBranchAdapter } from './git-branch.js';
import { netlifyAdapter } from './netlify.js';

const ADAPTERS = new Map([
  ['local', localAdapter],
  ['ssh', sshAdapter],
  ['git-branch', gitBranchAdapter],
  ['netlify', netlifyAdapter],
]);

export function getAdapter(target) {
  const adapter = ADAPTERS.get(target);
  if (!adapter) {
    throw new Error(
      `Unknown deployment target "${target}". Available: ${Array.from(ADAPTERS.keys()).join(', ')}`
    );
  }
  return adapter;
}

export function listAdapters() {
  return Array.from(ADAPTERS.keys());
}
