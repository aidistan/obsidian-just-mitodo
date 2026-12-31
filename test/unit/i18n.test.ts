import * as obsidian from 'obsidian';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOCALES, t } from '../../src/i18n';

describe('i18n', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps en and zh dictionaries strictly aligned on all keys', () => {
    const enKeys = Object.keys(LOCALES.en).sort();
    const zhKeys = Object.keys(LOCALES.zh).sort();
    expect(zhKeys).toEqual(enKeys);
    expect(enKeys.length).toBeGreaterThan(20);
  });

  it('selects Simplified Chinese for zh* locales and falls back to English otherwise', () => {
    const langSpy = vi.spyOn(obsidian, 'getLanguage');

    langSpy.mockReturnValue('zh');
    expect(t('cmdSyncNow')).toBe(LOCALES.zh.cmdSyncNow);

    langSpy.mockReturnValue('zh-CN');
    expect(t('cmdSyncNow')).toBe(LOCALES.zh.cmdSyncNow);

    langSpy.mockReturnValue('zh-TW');
    expect(t('cmdSyncNow')).toBe(LOCALES.zh.cmdSyncNow);

    langSpy.mockReturnValue('en');
    expect(t('cmdSyncNow')).toBe(LOCALES.en.cmdSyncNow);

    langSpy.mockReturnValue('ja');
    expect(t('cmdSyncNow')).toBe(LOCALES.en.cmdSyncNow);

    langSpy.mockImplementation(() => {
      throw new Error('unavailable');
    });
    expect(t('cmdSyncNow')).toBe(LOCALES.en.cmdSyncNow);
  });
});
