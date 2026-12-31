import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist']);

/**
 * Recursively collect all markdown files under the repository root.
 */
function collectMarkdownFiles(dir, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      collectMarkdownFiles(path.join(dir, entry.name), results);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      results.push(path.join(dir, entry.name));
    }
  }
  return results.sort();
}

/**
 * Strip fenced code blocks and inline code spans before scanning links.
 */
function stripCodeFromMarkdown(content) {
  const lines = content.split(/\r?\n/);
  const cleaned = [];
  let inFence = false;
  let fenceMarker = '';

  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        fenceMarker = '';
      }
      cleaned.push('');
      continue;
    }
    if (inFence) {
      cleaned.push('');
      continue;
    }
    // Remove inline code spans so code examples are not treated as links.
    cleaned.push(line.replace(/`[^`]*`/g, ''));
  }

  return cleaned;
}

/**
 * 1. Check all relative links across markdown files point to existing targets.
 */
function checkRelativeLinks(mdFiles) {
  const errors = [];
  const linkRe = /!?\[[^\]]*\]\(([^)]+)\)/g;

  for (const file of mdFiles) {
    const raw = fs.readFileSync(file, 'utf8');
    const lines = stripCodeFromMarkdown(raw);
    const relFile = path.relative(ROOT, file);

    lines.forEach((line, idx) => {
      linkRe.lastIndex = 0;
      let match;
      while ((match = linkRe.exec(line)) !== null) {
        const rawTarget = match[1].trim();
        if (!rawTarget) continue;

        // Strip optional markdown link title: path "title"
        const targetWithoutTitle = rawTarget.replace(/\s+["'][^"']*["']$/, '');
        const cleanTarget = targetWithoutTitle.replace(/^<|>$/g, '');

        // Skip external URLs, protocol links, and same-file anchors
        if (
          /^(https?:|mailto:|obsidian:|file:|#)/i.test(cleanTarget) ||
          cleanTarget.startsWith('data:')
        ) {
          continue;
        }

        const pathPart = cleanTarget.split('#')[0].split('?')[0];
        if (!pathPart) continue;

        const resolved = path.resolve(path.dirname(file), decodeURIComponent(pathPart));
        if (!fs.existsSync(resolved)) {
          errors.push(
            `${relFile}:${idx + 1} -> broken relative link "${cleanTarget}"`,
          );
        }
      }
    });
  }

  return errors;
}

/**
 * 2. Check all DEFAULT_SETTINGS keys in src/types.ts are documented in docs/design.md.
 */
function checkSettingsAlignment() {
  const errors = [];
  const typesPath = path.join(ROOT, 'src/types.ts');
  const designPath = path.join(ROOT, 'docs/design.md');
  const typesContent = fs.readFileSync(typesPath, 'utf8');
  const designContent = fs.readFileSync(designPath, 'utf8');

  const blockMatch =
    /export const DEFAULT_SETTINGS:\s*PluginSettings\s*=\s*\{([\s\S]*?)\};/.exec(
      typesContent,
    );
  if (!blockMatch) {
    return ['Could not locate DEFAULT_SETTINGS block in src/types.ts'];
  }

  const keys = [];
  for (const line of blockMatch[1].split(/\r?\n/)) {
    const keyMatch = /^\s*([A-Za-z0-9_]+)\s*:/.exec(line);
    if (keyMatch) {
      keys.push(keyMatch[1]);
    }
  }

  if (keys.length === 0) {
    return ['No setting keys extracted from DEFAULT_SETTINGS in src/types.ts'];
  }

  for (const key of keys) {
    if (!designContent.includes(`\`${key}\``)) {
      errors.push(
        `Setting \`${key}\` (src/types.ts) is missing from docs/design.md`,
      );
    }
  }

  return errors;
}

/**
 * 3. Check all command IDs registered in src/main.ts are documented in docs/design.md.
 */
function checkCommandsAlignment() {
  const errors = [];
  const mainPath = path.join(ROOT, 'src/main.ts');
  const designPath = path.join(ROOT, 'docs/design.md');
  const mainContent = fs.readFileSync(mainPath, 'utf8');
  const designContent = fs.readFileSync(designPath, 'utf8');

  const cmdRe = /this\.addCommand\(\{\s*id:\s*['"]([^'"]+)['"]/g;
  const ids = [];
  let match;
  while ((match = cmdRe.exec(mainContent)) !== null) {
    ids.push(match[1]);
  }

  if (ids.length === 0) {
    return ['No command IDs extracted from src/main.ts'];
  }

  for (const id of ids) {
    if (!designContent.includes(`\`${id}\``)) {
      errors.push(
        `Command \`${id}\` (src/main.ts) is missing from docs/design.md`,
      );
    }
  }

  return errors;
}

/**
 * Recursively collect files matching a suffix under a directory.
 */
function collectFilesBySuffix(dir, suffix, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFilesBySuffix(fullPath, suffix, results);
    } else if (entry.isFile() && entry.name.endsWith(suffix)) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

/**
 * 4. Check all unit and E2E test suites are documented in docs/testing.md.
 */
function checkTestSuitesAlignment() {
  const errors = [];
  const testingPath = path.join(ROOT, 'docs/testing.md');
  const testingContent = fs.readFileSync(testingPath, 'utf8');

  const unitDir = path.join(ROOT, 'test/unit');
  const e2eDir = path.join(ROOT, 'test/e2e');

  const unitSuites = collectFilesBySuffix(unitDir, '.test.ts').map((p) => ({
    name: path.relative(unitDir, p).replace(/\\/g, '/'),
    rel: path.relative(ROOT, p),
  }));
  const e2eSuites = collectFilesBySuffix(e2eDir, '.e2e.test.ts').map((p) => ({
    name: path.relative(e2eDir, p).replace(/\\/g, '/'),
    rel: path.relative(ROOT, p),
  }));

  const allSuites = [...unitSuites, ...e2eSuites];

  if (allSuites.length === 0) {
    return ['No test suites found under test/unit/ or test/e2e/'];
  }

  for (const suite of allSuites) {
    if (!testingContent.includes(`\`${suite.name}\``)) {
      errors.push(
        `Test suite \`${suite.name}\` (${suite.rel}) is missing from docs/testing.md`,
      );
    }
  }

  return errors;
}

/**
 * 5. Scan all markdown files for suspected plaintext credential leaks.
 */
function checkCredentialLeaks(mdFiles) {
  const errors = [];
  const secretRe =
    /\b(serviceToken|micloud_serviceToken|ssecurity|passToken|i\.mi\.com_ph)\s*[:=]\s*['"]?([A-Za-z0-9+/=_%-]{24,})/g;

  for (const file of mdFiles) {
    const raw = fs.readFileSync(file, 'utf8');
    const relFile = path.relative(ROOT, file);
    const lines = raw.split(/\r?\n/);

    lines.forEach((line, idx) => {
      secretRe.lastIndex = 0;
      let match;
      while ((match = secretRe.exec(line)) !== null) {
        const value = match[2];
        // Ignore obvious placeholders (all same char, xxxxx, etc.)
        if (/^(x+|0+|\*+|<.+>)$/i.test(value)) continue;
        errors.push(
          `${relFile}:${idx + 1} -> suspected plaintext credential for "${match[1]}"`,
        );
      }
    });
  }

  return errors;
}

function main() {
  const mdFiles = collectMarkdownFiles(ROOT);
  const checks = [
    { name: 'Relative links', run: () => checkRelativeLinks(mdFiles) },
    { name: 'Settings alignment', run: () => checkSettingsAlignment() },
    { name: 'Commands alignment', run: () => checkCommandsAlignment() },
    { name: 'Test suites alignment', run: () => checkTestSuitesAlignment() },
    { name: 'Credential leak scan', run: () => checkCredentialLeaks(mdFiles) },
  ];

  let totalErrors = 0;
  for (const check of checks) {
    const errors = check.run();
    if (errors.length === 0) {
      console.log(`PASS  ${check.name}`);
    } else {
      console.error(`FAIL  ${check.name} (${errors.length})`);
      for (const err of errors) {
        console.error(`  - ${err}`);
      }
      totalErrors += errors.length;
    }
  }

  if (totalErrors > 0) {
    console.error(`\nDocumentation alignment failed with ${totalErrors} issue(s).`);
    process.exit(1);
  }

  console.log(`\nAll ${checks.length} documentation alignment checks passed (${mdFiles.length} markdown files scanned).`);
}

main();
