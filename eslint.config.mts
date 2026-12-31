import obsidianmd from 'eslint-plugin-obsidianmd';
import globals from 'globals';
import { globalIgnores, defineConfig } from 'eslint/config';
import eslintConfigPrettier from 'eslint-config-prettier';

export default defineConfig(
  globalIgnores([
    'node_modules',
    'dist',
    '.agents',
    'esbuild.config.mjs',
    'test-docs.mjs',
    'vitest.unit.config.ts',
    'vitest.e2e.config.ts',
    'version-bump.mjs',
    'versions.json',
    'main.js',
    'package.json',
    'pnpm-lock.yaml',
    'tsconfig.json',
  ]),
  {
    languageOptions: {
      globals: {
        ...globals.browser,
      },
      parserOptions: {
        projectService: {
          allowDefaultProject: ['eslint.config.mts', 'manifest.json'],
        },
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.json'],
      },
    },
  },
  ...obsidianmd.configs.recommended,
  {
    files: ['tests/e2e/**/*.ts', 'tests/unit/e2e-safety.test.ts'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
    rules: {
      'obsidianmd/no-nodejs-modules': 'off',
      'obsidianmd/hardcoded-config-path': 'off',
    },
  },
  eslintConfigPrettier,
);
