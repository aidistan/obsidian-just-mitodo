import type { TargetFileAdapter } from '../../../src/sync/engine';

export class InMemoryFileAdapter implements TargetFileAdapter {
  content: string;
  mtime: number;
  exists: boolean;
  writeCount = 0;

  constructor(initial = '', mtime = 1_700_000_000_000, exists = true) {
    this.content = initial;
    this.mtime = mtime;
    this.exists = exists;
  }

  read(): Promise<{ content: string; mtime: number; exists: boolean }> {
    return Promise.resolve({
      content: this.content,
      mtime: this.mtime,
      exists: this.exists,
    });
  }

  write(content: string): Promise<void> {
    this.content = content;
    this.exists = true;
    this.mtime += 1000;
    this.writeCount += 1;
    return Promise.resolve();
  }
}
