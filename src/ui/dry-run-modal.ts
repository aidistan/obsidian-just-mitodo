import { App, Modal } from 'obsidian';
import { t } from '../i18n';
import type { DryRunActionType, DryRunPlan } from '../types';

function labelForAction(type: DryRunActionType): string {
  switch (type) {
    case 'create-local':
      return t('dryRunActionCreateLocal');
    case 'update-local':
      return t('dryRunActionUpdateLocal');
    case 'delete-local':
      return t('dryRunActionDeleteLocal');
    case 'create-remote':
      return t('dryRunActionCreateRemote');
    case 'update-remote':
      return t('dryRunActionUpdateRemote');
    case 'delete-remote':
      return t('dryRunActionDeleteRemote');
    case 'conflict':
      return t('dryRunActionConflict');
  }
}

export class DryRunModal extends Modal {
  private closed = false;

  constructor(
    app: App,
    private readonly runPreview: () => Promise<DryRunPlan>,
    private readonly onExecuteSync: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    this.closed = false;
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass('just-mitodo-dryrun-modal');

    contentEl.createEl('h2', { text: t('dryRunModalTitle') });
    const statusEl = contentEl.createDiv({
      cls: 'just-mitodo-qr-status',
      text: t('dryRunRunning'),
    });
    const listContainer = contentEl.createDiv({
      cls: 'just-mitodo-dryrun-list',
    });
    const actionsEl = contentEl.createDiv({ cls: 'just-mitodo-qr-actions' });

    const closeBtn = actionsEl.createEl('button', { text: t('dryRunClose') });
    closeBtn.addEventListener('click', () => this.close());

    void this.runPreview()
      .then((plan) => {
        if (this.closed) return;
        statusEl.remove();
        if (plan.actions.length === 0) {
          listContainer.createEl('p', { text: t('dryRunEmpty') });
          return;
        }

        const ul = listContainer.createEl('ul');
        for (const action of plan.actions) {
          const li = ul.createEl('li');
          li.createEl('strong', { text: `[${labelForAction(action.type)}] ` });
          li.createSpan({ text: action.title });
          if (action.detail) {
            li.createDiv({
              cls: 'just-mitodo-dryrun-detail',
              text: action.detail,
            });
          }
        }

        const execBtn = actionsEl.createEl('button', {
          text: t('dryRunExecuteNow'),
          cls: 'mod-cta',
        });
        actionsEl.prepend(execBtn);
        execBtn.addEventListener('click', () => {
          this.close();
          this.onExecuteSync();
        });
      })
      .catch((err) => {
        if (this.closed) return;
        const msg = err instanceof Error ? err.message : String(err);
        statusEl.addClass('is-error');
        statusEl.textContent = t('syncFailed')(msg);
      });
  }

  onClose(): void {
    this.closed = true;
    this.contentEl.empty();
  }
}
