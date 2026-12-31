import { App, Modal, Notice } from 'obsidian';
import { t } from '../i18n';
import type { QrLoginSession } from '../providers/xiaomi-auth';

export interface QrLoginFlow<TCreds> {
  init: () => Promise<QrLoginSession>;
  poll: (session: QrLoginSession) => Promise<TCreds>;
  onSuccess: (creds: TCreds) => void;
}

export class QrLoginModal<TCreds = unknown> extends Modal {
  private cancelled = false;
  private flowSeq = 0;
  private statusEl!: HTMLElement;
  private qrContainerEl!: HTMLElement;
  private refreshBtnEl!: HTMLButtonElement;

  constructor(
    app: App,
    private readonly flow: QrLoginFlow<TCreds>,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('just-mitodo-qr-modal');

    contentEl.createEl('h2', { text: t('qrModalTitle') });
    contentEl.createEl('p', { text: t('qrModalHint') });

    this.qrContainerEl = contentEl.createDiv({ cls: 'just-mitodo-qr-box' });
    this.statusEl = contentEl.createDiv({
      cls: 'just-mitodo-qr-status',
      text: t('qrLoading'),
    });

    const actionsEl = contentEl.createDiv({ cls: 'just-mitodo-qr-actions' });
    this.refreshBtnEl = actionsEl.createEl('button', {
      text: t('qrRefresh'),
    });
    this.refreshBtnEl.addEventListener('click', () => {
      void this.startFlow();
    });

    const cancelBtn = actionsEl.createEl('button', { text: t('qrCancel') });
    cancelBtn.addEventListener('click', () => {
      this.close();
    });

    void this.startFlow();
  }

  onClose(): void {
    this.cancelled = true;
    this.flowSeq += 1;
    this.contentEl.empty();
  }

  private setStatus(text: string, variant?: 'success' | 'error'): void {
    this.statusEl.textContent = text;
    this.statusEl.removeClass('is-success', 'is-error');
    if (variant === 'success') {
      this.statusEl.addClass('is-success');
    } else if (variant === 'error') {
      this.statusEl.addClass('is-error');
    }
  }

  private async startFlow(): Promise<void> {
    this.cancelled = false;
    const seq = ++this.flowSeq;
    const isStale = (): boolean => this.cancelled || seq !== this.flowSeq;

    this.refreshBtnEl.disabled = true;
    this.qrContainerEl.empty();
    this.setStatus(t('qrLoading'));

    try {
      const session = await this.flow.init();
      if (isStale()) return;

      if (session.qrImgUrl) {
        const img = this.qrContainerEl.createEl('img', {
          attr: {
            src: session.qrImgUrl,
            alt: 'Xiaomi QR Login',
          },
        });
        img.width = 220;
        img.height = 220;
      }

      this.setStatus(t('qrWaiting'));
      this.refreshBtnEl.disabled = false;

      const creds = await this.flow.poll(session);
      if (isStale()) return;

      this.setStatus(t('qrSuccess'), 'success');
      this.flow.onSuccess(creds);
      new Notice(t('qrSuccess'));

      window.setTimeout(() => {
        if (!isStale()) {
          this.close();
        }
      }, 800);
    } catch (err) {
      if (isStale()) return;
      this.refreshBtnEl.disabled = false;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus(t('qrFailed')(msg), 'error');
    }
  }
}
