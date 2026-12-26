import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

function loadObsidianEnv(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const filename of ['.env', '.env.local']) {
    const filePath = path.resolve(import.meta.dirname, filename);
    if (!fs.existsSync(filePath)) continue;
    for (const rawLine of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const eqIndex = line.indexOf('=');
      if (eqIndex <= 0) continue;
      const key = line.slice(0, eqIndex).trim();
      if (!key.startsWith('OBSIDIAN_') || key in process.env) continue;
      let value = line.slice(eqIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      result[key] = value;
    }
  }
  return result;
}

const obsidianEnv = loadObsidianEnv();
for (const [key, value] of Object.entries(obsidianEnv)) {
  if (!(key in process.env)) {
    process.env[key] = value;
  }
}

export default defineConfig({
  test: {
    include: ['tests/e2e/**/*.e2e.test.ts'],
    globalSetup: ['tests/e2e/global-setup.ts'],
    env: obsidianEnv,
    fileParallelism: false,
    maxWorkers: 1,
    isolate: false,
    sequence: {
      concurrent: false,
    },
    testTimeout: 45_000,
    hookTimeout: 20_000,
    retry: {
      count: 1,
      delay: 500,
      condition:
        /timeout|timed out|超时|ETIMEDOUT|ECONNRESET|EAI_AGAIN|429|5\d{2}|still-pending|ambiguous-delivery|context-reset/i,
    },
  },
});
