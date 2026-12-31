import { App, Modal, Notice } from 'obsidian';
import { parseWebCookieCredentials } from '../obsidian/credentials';
import { t } from '../i18n';
import type { WebCookieCredentials } from '../types';

export class WebCookieModal extends Modal {
  private textareaEl!: HTMLTextAreaElement;
  private errorEl!: HTMLElement;

  constructor(
    app: App,
    private readonly onSave: (creds: WebCookieCredentials) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('just-mitodo-cookie-modal');

    contentEl.createEl('h2', { text: t('webCookieModalTitle') });
    contentEl.createEl('p', { text: t('webCookieModalHint') });

    this.textareaEl = contentEl.createEl('textarea', {
      cls: 'just-mitodo-cookie-input',
      attr: {
        rows: '5',
        placeholder: t('webCookiePlaceholder'),
      },
    });

    this.errorEl = contentEl.createDiv({
      cls: 'just-mitodo-qr-status is-error just-mitodo-hidden',
    });

    const actionsEl = contentEl.createDiv({ cls: 'just-mitodo-qr-actions' });
    const saveBtn = actionsEl.createEl('button', {
      text: t('webCookieSave'),
      cls: 'mod-cta',
    });
    saveBtn.addEventListener('click', () => {
      const parsed = parseWebCookieCredentials(this.textareaEl.value);
      if (!parsed) {
        this.errorEl.textContent = t('webCookieInvalid');
        this.errorEl.removeClass('just-mitodo-hidden');
        return;
      }
      this.onSave(parsed);
      new Notice(t('webCookieSaved'));
      this.close();
    });

    const cancelBtn = actionsEl.createEl('button', { text: t('qrCancel') });
    cancelBtn.addEventListener('click', () => {
      this.close();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
