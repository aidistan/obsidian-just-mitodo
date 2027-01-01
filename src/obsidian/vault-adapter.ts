import { normalizePath, TFile, type App } from 'obsidian';
import type {
  TargetFileAdapter,
  TargetFileReadResult,
} from '../sync/engine';
import { normalizeTargetFilePath } from '../sync/policy';

export class ObsidianVaultFileAdapter implements TargetFileAdapter {
  constructor(
    private readonly app: App,
    private readonly getTargetFilePath: () => string,
  ) {}

  private resolvePath(overridePath?: string): string {
    const normalized = normalizeTargetFilePath(
      overridePath ?? this.getTargetFilePath(),
    );
    if (!normalized) {
      throw new Error('Sync file path is not configured.');
    }
    return normalizePath(normalized);
  }

  private async ensureParentFolders(filePath: string): Promise<void> {
    const slashIdx = filePath.lastIndexOf('/');
    if (slashIdx <= 0) return;
    const segments = filePath.slice(0, slashIdx).split('/').filter(Boolean);
    let current = '';
    for (const seg of segments) {
      current = current ? `${current}/${seg}` : seg;
      if (!this.app.vault.getAbstractFileByPath(current)) {
        await this.app.vault.createFolder(current);
      }
    }
  }

  async read(): Promise<TargetFileReadResult> {
    const path = this.resolvePath();
    const abstractFile = this.app.vault.getAbstractFileByPath(path);
    if (abstractFile instanceof TFile) {
      const content = await this.app.vault.read(abstractFile);
      return {
        content,
        mtime: abstractFile.stat.mtime,
        exists: true,
        path,
      };
    }
    return { content: '', mtime: Date.now(), exists: false, path };
  }

  async write(content: string, targetPath?: string): Promise<void> {
    const path = this.resolvePath(targetPath);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, content);
      return;
    }
    await this.ensureParentFolders(path);
    await this.app.vault.create(path, content);
  }

  async process(
    updater: (latestContent: string) => string,
    targetPath?: string,
  ): Promise<{ written: boolean; content: string }> {
    const path = this.resolvePath(targetPath);
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      let written = false;
      let finalContent = '';
      await this.app.vault.process(existing, (latest) => {
        finalContent = updater(latest);
        written = finalContent !== latest;
        return finalContent;
      });
      return { written, content: finalContent };
    }

    const nextContent = updater('');
    if (nextContent === '') {
      return { written: false, content: '' };
    }
    await this.ensureParentFolders(path);
    await this.app.vault.create(path, nextContent);
    return { written: true, content: nextContent };
  }
}
