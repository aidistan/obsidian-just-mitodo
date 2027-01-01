export async function requestUrl(): Promise<never> {
  throw new Error('requestUrl must be mocked in unit tests');
}

export function getLanguage(): string {
  return 'en';
}

export function normalizePath(path: string): string {
  return path
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

export const Platform = {
  isDesktopApp: true,
  isMobileApp: false,
};

export class TFile {
  path: string;
  extension: string;

  constructor(path = '', extension = 'md') {
    this.path = path;
    this.extension = extension;
  }
}

export class PluginSettingTab {
  app: unknown;
  plugin: unknown;
  containerEl: unknown;

  constructor(app: unknown, plugin: unknown) {
    this.app = app;
    this.plugin = plugin;
  }

  update(): void {}

  refreshDomState(): void {}

  display(): void {}

  hide(): void {}
}

export abstract class AbstractInputSuggest<T> {
  app: unknown;
  private value = '';

  constructor(app: unknown, _textInputEl: unknown) {
    this.app = app;
  }

  setValue(value: string): void {
    this.value = value;
  }

  getValue(): string {
    return this.value;
  }

  close(): void {}

  protected abstract getSuggestions(query: string): T[] | Promise<T[]>;
  abstract renderSuggestion(value: T, el: unknown): void;
  selectSuggestion(_value: T, _evt: unknown): void {}
}
