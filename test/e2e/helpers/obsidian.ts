import { createObsidianTest } from 'obsidian-e2e/vitest';
import 'obsidian-e2e/matchers';
import { SANDBOX_ROOT } from './safety';

export const OBSIDIAN_VAULT = process.env.OBSIDIAN_VAULT || 'Obsidian Sandbox';
export const OBSIDIAN_BIN = process.env.OBSIDIAN_BIN || 'obsidian';
export { SANDBOX_ROOT };

export const test = createObsidianTest({
  vault: OBSIDIAN_VAULT,
  bin: OBSIDIAN_BIN,
  sandboxRoot: SANDBOX_ROOT,
  intervalMs: 50,
});
