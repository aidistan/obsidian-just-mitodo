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
  stat: { mtime: number; ctime: number; size: number };

  constructor(path = '', extension = 'md', mtime = 1_700_000_000_000) {
    this.path = path;
    this.extension = extension;
    this.stat = { mtime, ctime: mtime, size: 0 };
  }
}

export class MockDomElement {
  readonly tagName: string;
  children: MockDomElement[] = [];
  parent: MockDomElement | null = null;
  textContent = '';
  value = '';
  disabled = false;
  width = 0;
  height = 0;
  attrs: Record<string, string> = {};
  classes = new Set<string>();
  listeners = new Map<string, Array<() => void>>();

  constructor(tagName = 'div') {
    this.tagName = tagName.toLowerCase();
  }

  empty(): void {
    this.children = [];
    this.textContent = '';
  }

  remove(): void {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }

  addClass(...cls: string[]): void {
    for (const c of cls) {
      for (const token of c.split(/\s+/).filter(Boolean)) {
        this.classes.add(token);
      }
    }
  }

  removeClass(...cls: string[]): void {
    for (const c of cls) {
      for (const token of c.split(/\s+/).filter(Boolean)) {
        this.classes.delete(token);
      }
    }
  }

  hasClass(cls: string): boolean {
    return this.classes.has(cls);
  }

  setText(text: string): void {
    this.textContent = text;
  }

  private appendEl(
    tag: string,
    opts?: { text?: string; cls?: string; attr?: Record<string, string> },
  ): MockDomElement {
    const el = new MockDomElement(tag);
    el.parent = this;
    if (opts?.text !== undefined) el.textContent = opts.text;
    if (opts?.cls) el.addClass(opts.cls);
    if (opts?.attr) {
      el.attrs = { ...opts.attr };
    }
    this.children.push(el);
    return el;
  }

  createEl(
    tag: string,
    opts?: { text?: string; cls?: string; attr?: Record<string, string> },
  ): MockDomElement {
    return this.appendEl(tag, opts);
  }

  createDiv(opts?: { text?: string; cls?: string }): MockDomElement {
    return this.appendEl('div', opts);
  }

  createSpan(opts?: { text?: string; cls?: string }): MockDomElement {
    return this.appendEl('span', opts);
  }

  prepend(el: MockDomElement): void {
    el.remove();
    el.parent = this;
    this.children.unshift(el);
  }

  addEventListener(event: string, cb: () => void): void {
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
  }

  trigger(event: string): void {
    for (const cb of this.listeners.get(event) ?? []) {
      cb();
    }
  }

  findAll(predicate: (el: MockDomElement) => boolean): MockDomElement[] {
    const out: MockDomElement[] = [];
    const visit = (node: MockDomElement) => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }
}

export class Modal {
  app: unknown;
  contentEl: MockDomElement;
  isOpen = false;

  constructor(app: unknown) {
    this.app = app;
    this.contentEl = new MockDomElement('div');
  }

  open(): void {
    this.isOpen = true;
    this.onOpen();
  }

  close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.onClose();
  }

  onOpen(): void {}
  onClose(): void {}
}

export class Notice {
  static messages: string[] = [];
  message: string;

  constructor(message: string) {
    this.message = message;
    Notice.messages.push(message);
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
