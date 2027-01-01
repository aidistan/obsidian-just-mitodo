import type { App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import type { MockDomElement } from '../../mocks/obsidian';
import { DryRunModal } from '../../../src/ui/dry-run-modal';
import type { DryRunPlan } from '../../../src/types';

function makeEmptyPlan(): DryRunPlan {
  return {
    actions: [],
    summary: {
      createdRemote: 0,
      updatedRemote: 0,
      deletedRemote: 0,
      createdLocal: 0,
      updatedLocal: 0,
      deletedLocal: 0,
      conflictsResolved: 0,
      errors: [],
    },
  };
}

describe('ui/dry-run-modal', () => {
  it('renders empty state when there are no sync actions', async () => {
    const onExecute = vi.fn();
    const modal = new DryRunModal(
      {} as App,
      async () => makeEmptyPlan(),
      onExecute,
    );

    modal.open();
    await Promise.resolve();
    await Promise.resolve();

    const el = modal.contentEl as unknown as MockDomElement;
    const paragraphs = el.findAll((node) => node.tagName === 'p');
    expect(paragraphs.some((p) => p.textContent.includes('No changes'))).toBe(
      true,
    );
    const buttons = el.findAll((node) => node.tagName === 'button');
    expect(buttons).toHaveLength(1); // Only Close button
  });

  it('groups actions by type in semantic order with summary counts and executes sync on click', async () => {
    const onExecute = vi.fn();
    const plan: DryRunPlan = {
      ...makeEmptyPlan(),
      actions: [
        { type: 'create-remote', title: 'New local task' },
        { type: 'conflict', title: 'Conflicted task', detail: 'Cloud newer' },
        { type: 'create-local', title: 'New cloud task' },
        { type: 'update-local', title: 'Updated cloud task' },
      ],
    };

    const modal = new DryRunModal({} as App, async () => plan, onExecute);
    modal.open();
    await Promise.resolve();
    await Promise.resolve();

    const el = modal.contentEl as unknown as MockDomElement;
    const summaryEl = el.findAll((n) =>
      n.hasClass('just-mitodo-dryrun-summary'),
    )[0];
    expect(summaryEl?.textContent).toContain('Total 4 changes');
    expect(summaryEl?.textContent).toContain('1 conflicts');
    expect(summaryEl?.textContent).toContain('2 local');
    expect(summaryEl?.textContent).toContain('1 cloud');

    const headings = el
      .findAll((n) => n.tagName === 'h3')
      .map((h) => h.textContent);
    expect(headings).toEqual([
      'Conflict (keep latest) (1)',
      'Pull to Obsidian (new) (1)',
      'Update in Obsidian (1)',
      'Push to the cloud (new) (1)',
    ]);

    const execBtn = el.findAll(
      (n) => n.tagName === 'button' && n.hasClass('mod-cta'),
    )[0];
    expect(execBtn).toBeDefined();
    execBtn!.trigger('click');
    expect(onExecute).toHaveBeenCalledTimes(1);
    expect((modal as unknown as { isOpen: boolean }).isOpen).toBe(false);
  });

  it('ignores late preview resolution after modal is closed', async () => {
    let resolvePlan!: (plan: DryRunPlan) => void;
    const pendingPlan = new Promise<DryRunPlan>((resolve) => {
      resolvePlan = resolve;
    });
    const onExecute = vi.fn();
    const modal = new DryRunModal({} as App, () => pendingPlan, onExecute);

    modal.open();
    modal.close();

    resolvePlan({
      ...makeEmptyPlan(),
      actions: [{ type: 'create-local', title: 'Late item' }],
    });
    await Promise.resolve();
    await Promise.resolve();

    const el = modal.contentEl as unknown as MockDomElement;
    expect(el.children).toHaveLength(0);
    expect(onExecute).not.toHaveBeenCalled();
  });
});
