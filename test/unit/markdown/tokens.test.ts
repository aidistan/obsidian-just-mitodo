import { describe, expect, it } from 'vitest';
import {
  extractCleanTitle,
  extractMiId,
  formatCreatedToken,
  formatDoneToken,
  formatDueToken,
  formatLocalDate,
  formatMiAnchor,
  formatRecurrenceToken,
  normalizeDefaultTag,
  parseLocalDateTime,
  parseRecurrenceText,
  patchDefaultTagInBody,
  stripMiAnchors,
} from '../../../src/markdown/tokens';

describe('markdown/tokens', () => {
  it('formats and parses local dates and optional HH:mm times', () => {
    const ts = parseLocalDateTime('2026-04-20', '14:30');
    expect(ts).not.toBeNull();
    expect(formatLocalDate(ts!)).toBe('2026-04-20');
    expect(new Date(ts!).getHours()).toBe(14);
    expect(new Date(ts!).getMinutes()).toBe(30);
    expect(parseLocalDateTime('invalid')).toBeNull();
  });

  it('formats due, recurrence, created, and done tokens for both Emoji and Dataview formats', () => {
    const dueTs = parseLocalDateTime('2026-05-01')!;
    expect(formatDueToken(dueTs, 'emoji')).toBe('📅 2026-05-01');
    expect(formatDueToken(dueTs, 'dataview')).toBe('[due:: 2026-05-01]');
    expect(formatDueToken(null, 'emoji')).toBe('');

    expect(formatRecurrenceToken('daily', 'emoji')).toBe('🔁 every day');
    expect(formatRecurrenceToken('weekday', 'dataview')).toBe(
      '[repeat:: every weekday]',
    );
    expect(formatRecurrenceToken('weekly', 'emoji')).toBe('🔁 every week');
    expect(formatRecurrenceToken('monthly', 'dataview')).toBe(
      '[repeat:: every month]',
    );
    expect(formatRecurrenceToken('yearly', 'emoji')).toBe('🔁 every year');
    expect(formatRecurrenceToken(null, 'emoji')).toBe('');

    expect(formatCreatedToken(dueTs, 'emoji')).toBe('➕ 2026-05-01');
    expect(formatCreatedToken(dueTs, 'dataview')).toBe('[created:: 2026-05-01]');
    expect(formatDoneToken('2026-05-02', 'emoji')).toBe('✅ 2026-05-02');
    expect(formatDoneToken('2026-05-02', 'dataview')).toBe(
      '[completion:: 2026-05-02]',
    );
  });

  it('parses all 5 Xiaomi recurrence phrases case-insensitively and returns null for unknown rules', () => {
    expect(parseRecurrenceText('every day')).toBe('daily');
    expect(parseRecurrenceText('EVERY   WEEKDAY')).toBe('weekday');
    expect(parseRecurrenceText('Every Week')).toBe('weekly');
    expect(parseRecurrenceText('every month')).toBe('monthly');
    expect(parseRecurrenceText('every year')).toBe('yearly');
    expect(parseRecurrenceText('every 3 days')).toBeNull();
  });

  it('extracts and strips native ^mi-ID and legacy HTML comment anchors', () => {
    expect(formatMiAnchor('12345')).toBe('^mi-12345');
    expect(extractMiId('Buy milk 📅 2026-05-01 ^mi-12345')).toBe('12345');
    expect(extractMiId('Buy milk <!-- mi:old-99 -->')).toBe('old-99');
    expect(extractMiId('Plain task without anchor')).toBeNull();
    expect(
      stripMiAnchors('Buy milk ^mi-12345 <!-- mi:old-99 -->').trim(),
    ).toBe('Buy milk');
  });

  it('normalizes defaultTag, patches tags without duplication, and extracts clean titles', () => {
    expect(normalizeDefaultTag('inbox')).toBe('#inbox');
    expect(normalizeDefaultTag('#work ')).toBe('#work');
    expect(normalizeDefaultTag('   ')).toBe('');

    expect(
      patchDefaultTagInBody('Buy milk #old 📅 2026-05-01', 'new', 'old'),
    ).toBe('Buy milk #new 📅 2026-05-01');
    expect(
      patchDefaultTagInBody('Buy milk #keep #old 📅 2026-05-01', '', 'old'),
    ).toBe('Buy milk #keep 📅 2026-05-01');

    const clean = extractCleanTitle(
      '提交报销 #inbox ⏫ 🛫 2026-04-01 📅 2026-04-10 ➕ 2026-04-01 🔁 every week ^mi-77',
      '#inbox',
    );
    expect(clean).toBe('提交报销');
  });

  it('rejects overflow calendar dates, strips duplicate tokens globally, and preserves title after leading custom recurrence', () => {
    expect(parseLocalDateTime('2026-02-31')).toBeNull();
    expect(parseLocalDateTime('2026-13-01')).toBeNull();
    expect(parseLocalDateTime('2026-05-01', '25:00')).toBeNull();
    expect(parseLocalDateTime('2024-02-29')).not.toBeNull();

    // Duplicate due tokens on the same line should all be stripped
    expect(
      extractCleanTitle('双日期任务 📅 2026-05-01 📅 2026-05-02 ^mi-10'),
    ).toBe('双日期任务');

    // Leading/inline custom Tasks recurrence rules should not swallow following title text
    expect(
      extractCleanTitle('🔁 every 2 weeks 买牛奶 📅 2026-05-01'),
    ).toBe('买牛奶');
    expect(
      extractCleanTitle(
        '月度复盘 🔁 every 3rd Friday of the month when done 📅 2026-05-15',
      ),
    ).toBe('月度复盘');
    expect(
      extractCleanTitle('交房租 🔁 every January 15 📅 2027-01-15'),
    ).toBe('交房租');
  });
});
