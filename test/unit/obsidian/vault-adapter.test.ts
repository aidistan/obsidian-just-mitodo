import { TFile, type App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import { ObsidianVaultFileAdapter } from '../../../src/obsidian/vault-adapter';

function createMockTFile(path: string, mtime: number): TFile {
  const file = new TFile();
  file.path = path;
  file.extension = 'md';
  file.stat = { mtime, ctime: mtime, size: 0 };
  return file;
}

function createMockVaultApp(initialFiles: Record<string, string> = {}) {
  const files = new Map<string, { file: TFile; content: string }>();
  const folders = new Set<string>();

  for (const [path, content] of Object.entries(initialFiles)) {
    files.set(path, {
      file: createMockTFile(path, 1_700_000_000_000),
      content,
    });
  }

  const createFolder = vi.fn(async (folderPath: string) => {
    folders.add(folderPath);
  });
  const create = vi.fn(async (filePath: string, content: string) => {
    const file = createMockTFile(filePath, 1_700_000_001_000);
    files.set(filePath, { file, content });
    return file;
  });
  const modify = vi.fn(async (file: TFile, content: string) => {
    const entry = files.get(file.path);
    if (entry) {
      entry.content = content;
      entry.file.stat.mtime += 1000;
    }
  });
  const process = vi.fn(
    async (file: TFile, fn: (data: string) => string) => {
      const entry = files.get(file.path);
      const current = entry?.content ?? '';
      const next = fn(current);
      if (entry) {
        entry.content = next;
        entry.file.stat.mtime += 1000;
      }
      return next;
    },
  );

  const app = {
    vault: {
      getAbstractFileByPath: vi.fn((path: string) => {
        const entry = files.get(path);
        if (entry) return entry.file;
        if (folders.has(path)) return { path };
        return null;
      }),
      read: vi.fn(async (file: TFile) => files.get(file.path)?.content ?? ''),
      createFolder,
      create,
      modify,
      process,
    },
  } as unknown as App;

  return { app, files, folders, createFolder, create, modify, process };
}

describe('obsidian/vault-adapter', () => {
  it('reads existing files with normalized paths and handles missing files gracefully', async () => {
    const { app } = createMockVaultApp({ 'Tasks/MiTodo.md': '- [ ] Test\n' });
    let targetPath = ' /Tasks//MiTodo.md ';
    const adapter = new ObsidianVaultFileAdapter(app, () => targetPath);

    const existing = await adapter.read();
    expect(existing.exists).toBe(true);
    expect(existing.path).toBe('Tasks/MiTodo.md');
    expect(existing.content).toBe('- [ ] Test\n');

    targetPath = 'Missing/Note.md';
    const missing = await adapter.read();
    expect(missing.exists).toBe(false);
    expect(missing.path).toBe('Missing/Note.md');
    expect(missing.content).toBe('');
  });

  it('creates missing nested parent folders step-by-step and modifies existing files', async () => {
    const { app, files, createFolder, create, modify } = createMockVaultApp();
    const adapter = new ObsidianVaultFileAdapter(app, () => 'A/B/C/MiTodo.md');

    await adapter.write('- [ ] Created\n');
    expect(createFolder.mock.calls.map((c) => c[0])).toEqual([
      'A',
      'A/B',
      'A/B/C',
    ]);
    expect(create).toHaveBeenCalledWith('A/B/C/MiTodo.md', '- [ ] Created\n');
    expect(files.get('A/B/C/MiTodo.md')?.content).toBe('- [ ] Created\n');

    await adapter.write('- [ ] Updated\n');
    expect(modify).toHaveBeenCalledTimes(1);
    expect(files.get('A/B/C/MiTodo.md')?.content).toBe('- [ ] Updated\n');
  });

  it('uses vault.process for atomic updates and respects explicit targetPath override', async () => {
    const { app, files, process } = createMockVaultApp({
      'Original.md': '- [ ] Line 1\n',
    });
    let currentSettingPath = 'Original.md';
    const adapter = new ObsidianVaultFileAdapter(app, () => currentSettingPath);

    // Setting changes before write, but targetPath locks to Original.md
    currentSettingPath = 'Switched.md';
    const res = await adapter.process(
      (latest) => `${latest}- [ ] Line 2\n`,
      'Original.md',
    );

    expect(process).toHaveBeenCalledTimes(1);
    expect(res.written).toBe(true);
    expect(files.get('Original.md')?.content).toBe(
      '- [ ] Line 1\n- [ ] Line 2\n',
    );
    expect(files.has('Switched.md')).toBe(false);
  });
});
