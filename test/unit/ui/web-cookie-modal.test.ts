import type { App } from 'obsidian';
import { describe, expect, it, vi } from 'vitest';
import type { MockDomElement } from '../../mocks/obsidian';
import { WebCookieModal } from '../../../src/ui/web-cookie-modal';

describe('ui/web-cookie-modal', () => {
  it('shows inline error and stays open when serviceToken is missing', () => {
    const onSave = vi.fn();
    const modal = new WebCookieModal({} as App, onSave);
    modal.open();

    const el = modal.contentEl as unknown as MockDomElement;
    const textarea = el.findAll((n) => n.tagName === 'textarea')[0]!;
    const saveBtn = el.findAll(
      (n) => n.tagName === 'button' && n.hasClass('mod-cta'),
    )[0]!;
    const errorEl = el.findAll((n) => n.hasClass('is-error'))[0]!;

    textarea.value = 'userId=12345; i.mi.com_ph=abc';
    saveBtn.trigger('click');

    expect(onSave).not.toHaveBeenCalled();
    expect(errorEl.hasClass('just-mitodo-hidden')).toBe(false);
    expect(errorEl.textContent).toContain('serviceToken');
    expect((modal as unknown as { isOpen: boolean }).isOpen).toBe(true);
  });

  it('parses valid cookie credentials, calls onSave, and closes modal', () => {
    const onSave = vi.fn();
    const modal = new WebCookieModal({} as App, onSave);
    modal.open();

    const el = modal.contentEl as unknown as MockDomElement;
    const textarea = el.findAll((n) => n.tagName === 'textarea')[0]!;
    const saveBtn = el.findAll(
      (n) => n.tagName === 'button' && n.hasClass('mod-cta'),
    )[0]!;

    textarea.value =
      'userId=10001; serviceToken=validTok123456; i.mi.com_ph=xsrf789';
    saveBtn.trigger('click');

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({
      userId: '10001',
      serviceToken: 'validTok123456',
      xsrfToken: 'xsrf789',
    });
    expect((modal as unknown as { isOpen: boolean }).isOpen).toBe(false);
  });
});
