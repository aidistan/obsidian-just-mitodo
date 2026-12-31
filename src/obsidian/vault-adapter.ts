import { normalizePath, TFile, type App } from 'obsidian';
import type { TargetFileAdapter } from '../sync/engine';

export class ObsidianVaultFileAdapter implements TargetFileAdapter {
  constructor(
    private readonly app: App,
    private readonly getTargetFilePath: () => string,
  ) {}

  private resolvePath(): string {
    return normalizePath(this.getTargetFilePath() || 'MiTodo.md');
  }

  async read(): Promise<{ content: string; mtime: number; exists: boolean }> {
    const path = this.resolvePath();
    const abstractFile = this.app.vault.getAbstractFileByPath(path);
    if (abstractFile instanceof TFile) {
      const content = await this.app.vault.read(abstractFile);
      return {
        content,
        mtime: abstractFile.stat.mtime,
        exists: true,
      };
    }
    return { content: '', mtime: Date.now(), exists: false };
  }

  async write(content: string): Promise<void> {
    const path = this.resolvePath();
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      await this.app.vault.modify(existing, content);
      return;
    }
    const slashIdx = path.lastIndexOf('/');
    if (slashIdx > 0) {
      const folderPath = path.slice(0, slashIdx);
      if (!this.app.vault.getAbstractFileByPath(folderPath)) {
        await this.app.vault.createFolder(folderPath);
      }
    }
    await this.app.vault.create(path, content);
  }
}
