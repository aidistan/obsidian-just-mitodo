import { describe, expect, it } from 'vitest';
import {
  attachMiIdToLine,
  computeTaskContentHash,
  formatRemoteTaskLines,
  parseDocumentTasks,
  parseLocalDateTime,
  patchLocalTaskLines,
} from '../../src/parser/markdown-tasks';
import type { RemoteTodoItem } from '../../src/types';

describe('Markdown / Obsidian Tasks parser & lossless serializer', () => {
  it('parses Emoji tasks, subtasks, notes, due date, recurrence, and ^mi-ID (plus legacy HTML comment)', () => {
    const md = [
      '---',
      'tags:',
      '  - just-mitodo',
      '---',
      '',
      '## 小米待办',
      '',
      '- [ ] 预约周五下午体检 ⏫ 📅 2026-12-25 14:30 🔁 every week ➕ 2026-12-23 #health [[体检]] <!-- mi:982736451 -->',
      '    - [ ] 带医保卡和身份证',
      '    - [x] 空腹 8 小时',
      '    - 医院在东门',
      '- [x] 买咖啡豆 ➕ 2026-12-26 ✅ 2026-12-26 ^mi-556677',
    ].join('\n');

    const doc = parseDocumentTasks(md, '## 小米待办');
    expect(doc.hasSectionHeading).toBe(true);
    expect(doc.tasks).toHaveLength(2);

    const first = doc.tasks[0]!;
    expect(first.miId).toBe('982736451');
    expect(first.completed).toBe(false);
    expect(first.title).toBe('预约周五下午体检 #health [[体检]]');
    // Date-only precision for Tasks compatibility
    expect(first.dueAt).toBe(parseLocalDateTime('2026-12-25'));
    expect(first.recurrence).toBe('weekly');
    expect(first.subtasks).toEqual([
      { title: '带医保卡和身份证', completed: false },
      { title: '空腹 8 小时', completed: true },
    ]);
    expect(first.notes).toEqual(['医院在东门']);

    const second = doc.tasks[1]!;
    expect(second.miId).toBe('556677');
    expect(second.completed).toBe(true);
    expect(second.title).toBe('买咖啡豆');
    expect(second.createdDate).toBe('2026-12-26');
    expect(second.doneDate).toBe('2026-12-26');
  });

  it('parses and formats Dataview format tasks while preserving private Dataview fields', () => {
    const md =
      '- [ ] 提交季度报告 #work [priority:: high] [start:: 2026-12-20] [due:: 2026-12-25] [repeat:: every month] [created:: 2026-12-01] ^mi-8801';
    const doc = parseDocumentTasks(md);
    expect(doc.tasks).toHaveLength(1);

    const local = doc.tasks[0]!;
    expect(local.miId).toBe('8801');
    expect(local.title).toBe('提交季度报告 #work');
    expect(local.dueAt).toBe(parseLocalDateTime('2026-12-25'));
    expect(local.recurrence).toBe('monthly');
    expect(local.createdDate).toBe('2026-12-01');

    const remote: RemoteTodoItem = {
      id: '8801',
      tag: 'v2',
      title: '提交 Q4 季度报告 #work',
      completed: true,
      completedAt: parseLocalDateTime('2026-12-26'),
      dueAt: parseLocalDateTime('2026-12-28', '15:30'),
      firstRemindAt: parseLocalDateTime('2026-12-28', '15:30'),
      recurrence: 'yearly',
      createdAt: parseLocalDateTime('2026-12-01')!,
      updatedAt: parseLocalDateTime('2026-12-26')!,
      subtasks: [],
      notes: [],
    };

    const patched = patchLocalTaskLines(local, remote, {
      taskFormat: 'dataview',
      writeCreatedDate: true,
      defaultTag: '',
    });

    expect(patched[0]).toContain('- [x] ');
    expect(patched[0]).toContain('提交 Q4 季度报告 #work');
    expect(patched[0]).toContain('[priority:: high]');
    expect(patched[0]).toContain('[start:: 2026-12-20]');
    expect(patched[0]).toContain('[due:: 2026-12-28]');
    expect(patched[0]).toContain('[repeat:: every year]');
    expect(patched[0]).toContain('[completion:: 2026-12-26]');
    expect(patched[0]).toMatch(/\^mi-8801$/);
    expect(patched[0]).not.toContain('15:30');
  });

  it('losslessly preserves Obsidian private metadata and migrates legacy HTML comment anchor to ^mi-ID', () => {
    const md =
      '- [ ] 买咖啡豆 ⏫ 🛫 2026-12-24 #inbox [[咖啡笔记]] <!-- mi:1001 -->';
    const doc = parseDocumentTasks(md);
    const local = doc.tasks[0]!;

    const remote: RemoteTodoItem = {
      id: '1001',
      tag: 'v2',
      title: '买咖啡豆和滤纸',
      completed: true,
      completedAt: parseLocalDateTime('2026-12-27'),
      dueAt: parseLocalDateTime('2026-12-28', '09:30'),
      firstRemindAt: parseLocalDateTime('2026-12-28', '09:30'),
      recurrence: 'daily',
      createdAt: parseLocalDateTime('2026-12-20')!,
      updatedAt: parseLocalDateTime('2026-12-27')!,
      subtasks: [{ title: '两袋耶加雪菲', completed: false }],
      notes: [],
    };

    const patched = patchLocalTaskLines(local, remote, {
      taskFormat: 'emoji',
      writeCreatedDate: true,
      defaultTag: '',
    });

    expect(patched[0]).toContain('- [x] ');
    expect(patched[0]).toContain('买咖啡豆和滤纸');
    expect(patched[0]).toContain('⏫');
    expect(patched[0]).toContain('🛫 2026-12-24');
    expect(patched[0]).toContain('#inbox');
    expect(patched[0]).toContain('[[咖啡笔记]]');
    expect(patched[0]).toContain('📅 2026-12-28');
    expect(patched[0]).not.toContain('09:30');
    expect(patched[0]).toContain('🔁 every day');
    expect(patched[0]).toContain('✅ 2026-12-27');
    expect(patched[0]).toMatch(/\^mi-1001$/);
    expect(patched[0]).not.toContain('<!-- mi:1001 -->');
    expect(patched[1]).toBe('    - [ ] 两袋耶加雪菲');
  });

  it('formats new remote tasks in both Emoji and Dataview formats with ^mi-ID anchor', () => {
    const remote: RemoteTodoItem = {
      id: '2002',
      tag: 'v1',
      title: '每日喝水',
      completed: false,
      completedAt: null,
      dueAt: parseLocalDateTime('2026-12-26', '09:00'),
      firstRemindAt: parseLocalDateTime('2026-12-26', '09:00'),
      recurrence: 'daily',
      createdAt: parseLocalDateTime('2026-12-20')!,
      updatedAt: parseLocalDateTime('2026-12-20')!,
      subtasks: [],
      notes: [],
    };

    const emojiLines = formatRemoteTaskLines(remote, {
      taskFormat: 'emoji',
      writeCreatedDate: true,
      defaultTag: '#xiaomi',
    });
    expect(emojiLines).toEqual([
      '- [ ] 每日喝水 #xiaomi 🔁 every day ➕ 2026-12-20 📅 2026-12-26 ^mi-2002',
    ]);

    const dvLines = formatRemoteTaskLines(remote, {
      taskFormat: 'dataview',
      writeCreatedDate: true,
      defaultTag: '#xiaomi',
    });
    expect(dvLines).toEqual([
      '- [ ] 每日喝水 #xiaomi [repeat:: every day] [created:: 2026-12-20] [due:: 2026-12-26] ^mi-2002',
    ]);
  });

  it('converts changed tokens to active format when patching cross-format lines', () => {
    const md = '- [ ] 交房租 ⏫ 📅 2026-12-25 10:00 ⏰ 10:00 🔁 every month ^mi-777';
    const doc = parseDocumentTasks(md);
    const local = doc.tasks[0]!;

    const remote: RemoteTodoItem = {
      id: '777',
      tag: 'v2',
      title: '交房租',
      completed: false,
      completedAt: null,
      dueAt: parseLocalDateTime('2027-01-25', '10:00'),
      firstRemindAt: parseLocalDateTime('2027-01-25', '10:00'),
      recurrence: 'monthly',
      createdAt: parseLocalDateTime('2026-12-01')!,
      updatedAt: parseLocalDateTime('2026-12-26')!,
      subtasks: [],
      notes: [],
    };

    const patched = patchLocalTaskLines(local, remote, {
      taskFormat: 'dataview',
      writeCreatedDate: false,
      defaultTag: '',
    });

    expect(patched[0]).toContain('⏫');
    expect(patched[0]).toContain('[due:: 2027-01-25]');
    expect(patched[0]).toContain('[repeat:: every month]');
    expect(patched[0]).not.toContain('📅');
    expect(patched[0]).not.toContain('⏰');
    expect(patched[0]).toMatch(/\^mi-777$/);
  });

  it('hashes dueAt at date-only precision and attaches ^mi-ID cleanly', () => {
    const hashDateOnly = computeTaskContentHash({
      title: '开会',
      completed: false,
      dueAt: parseLocalDateTime('2026-12-25'),
      recurrence: null,
      subtasks: [],
      notes: [],
    });
    const hashWithClockTime = computeTaskContentHash({
      title: '开会',
      completed: false,
      dueAt: parseLocalDateTime('2026-12-25', '14:30'),
      recurrence: null,
      subtasks: [],
      notes: [],
    });
    expect(hashDateOnly).toBe(hashWithClockTime);

    expect(attachMiIdToLine('- [ ] 新任务 📅 2026-12-30', '42')).toBe(
      '- [ ] 新任务 📅 2026-12-30 ^mi-42',
    );
    expect(
      attachMiIdToLine('- [ ] 旧任务 <!-- mi:10 -->', '42'),
    ).toBe('- [ ] 旧任务 ^mi-42');
  });

  it('preserves custom Obsidian-only recurrence when patching local tasks', () => {
    const md = '- [ ] 季度复盘 🔁 every 3 months ^mi-3003';
    const doc = parseDocumentTasks(md);
    const local = doc.tasks[0]!;
    expect(local.recurrence).toBeNull();

    const remote: RemoteTodoItem = {
      id: '3003',
      tag: 'v1',
      title: '季度复盘',
      completed: false,
      completedAt: null,
      dueAt: null,
      firstRemindAt: null,
      recurrence: null,
      createdAt: parseLocalDateTime('2026-12-20')!,
      updatedAt: parseLocalDateTime('2026-12-20')!,
      subtasks: [],
      notes: [],
    };

    const patched = patchLocalTaskLines(local, remote, {
      taskFormat: 'emoji',
      writeCreatedDate: false,
      defaultTag: '',
    });
    expect(patched[0]).toContain('🔁 every 3 months');
  });

  it('replaces title cleanly without leftover fragments when metadata splits title or extra spaces exist', () => {
    const content =
      '- [ ] 买  牛奶 ⏫ 去超市 🛫 2026-04-01 📅 2026-05-01 ^mi-split1';
    const doc = parseDocumentTasks(content);
    const local = doc.tasks[0]!;
    expect(local.title).toBe('买 牛奶 去超市');

    const remote: RemoteTodoItem = {
      id: 'split1',
      tag: 'e2',
      title: '买酸奶和面包',
      completed: false,
      completedAt: null,
      dueAt: parseLocalDateTime('2026-05-02'),
      firstRemindAt: parseLocalDateTime('2026-05-02'),
      recurrence: 'weekly',
      createdAt: parseLocalDateTime('2026-04-01')!,
      updatedAt: parseLocalDateTime('2026-04-02')!,
      subtasks: [],
      notes: [],
    };

    const patched = patchLocalTaskLines(local, remote, {
      taskFormat: 'emoji',
      writeCreatedDate: true,
      defaultTag: '#inbox',
    });

    expect(patched[0]).toContain('买酸奶和面包');
    expect(patched[0]).not.toContain('买  牛奶');
    expect(patched[0]).not.toContain('去超市');
    expect(patched[0]).toContain('⏫');
    expect(patched[0]).toContain('🛫 2026-04-01');
    expect(patched[0]).toContain('📅 2026-05-02');
    expect(patched[0]).toContain('🔁 every week');
    expect(patched[0]).toContain('➕ 2026-04-01');
    expect(patched[0]).toContain('#inbox');
    expect(patched[0]?.endsWith('^mi-split1')).toBe(true);
  });
});
