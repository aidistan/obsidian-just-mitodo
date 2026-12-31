import { describe, expect, it } from 'vitest';
import { parseDocumentTasks } from '../../../src/markdown/parser';
import { parseLocalDateTime } from '../../../src/markdown/tokens';
import {
  applyLineEdits,
  attachMiIdToLine,
  formatRemoteTaskLines,
  patchLocalTaskLines,
  reformatLocalTaskLine,
} from '../../../src/markdown/writer';
import { makeRemoteTodo } from '../helpers/fixtures';

describe('markdown/writer', () => {
  it('formats new remote tasks in both Emoji and Dataview formats with ^mi-ID anchor', () => {
    const remote = makeRemoteTodo({
      id: '333',
      title: '准备季度汇报',
      dueAt: parseLocalDateTime('2026-05-01', '09:00'),
      recurrence: 'monthly',
      createdAt: parseLocalDateTime('2026-04-01')!,
      updatedAt: parseLocalDateTime('2026-04-01')!,
      subtasks: [{ title: '收集数据', completed: false }],
      notes: ['附带图表'],
    });

    const emojiLines = formatRemoteTaskLines(remote, {
      taskFormat: 'emoji',
      writeCreatedDate: true,
      defaultTag: '#mitodo',
    });
    expect(emojiLines[0]).toBe(
      '- [ ] 准备季度汇报 #mitodo 🔁 every month ➕ 2026-04-01 📅 2026-05-01 ^mi-333',
    );
    expect(emojiLines[1]).toBe('    - [ ] 收集数据');
    expect(emojiLines[2]).toBe('    - 附带图表');

    const dvLines = formatRemoteTaskLines(remote, {
      taskFormat: 'dataview',
      writeCreatedDate: true,
      defaultTag: '#mitodo',
    });
    expect(dvLines[0]).toBe(
      '- [ ] 准备季度汇报 #mitodo [repeat:: every month] [created:: 2026-04-01] [due:: 2026-05-01] ^mi-333',
    );
  });

  it('losslessly preserves Obsidian private metadata and migrates legacy HTML comment anchor to ^mi-ID', () => {
    const original =
      '- [ ] 准备周报 #work ⏫ 🛫 2026-04-18 📅 2026-04-20 [[季度目标]] <!-- mi:777 -->';
    const parsed = parseDocumentTasks(original);
    const local = parsed.tasks[0]!;

    const updatedRemote = makeRemoteTodo({
      id: '777',
      title: '准备周报（已更新）',
      completed: true,
      completedAt: parseLocalDateTime('2026-04-19'),
      dueAt: parseLocalDateTime('2026-04-22', '10:30'),
      recurrence: 'weekly',
    });

    const patched = patchLocalTaskLines(local, updatedRemote, {
      taskFormat: 'emoji',
      writeCreatedDate: false,
      defaultTag: '',
    });

    expect(patched[0]).toContain('- [x] 准备周报（已更新）');
    expect(patched[0]).toContain('#work');
    expect(patched[0]).toContain('⏫');
    expect(patched[0]).toContain('🛫 2026-04-18');
    expect(patched[0]).toContain('[[季度目标]]');
    expect(patched[0]).toContain('📅 2026-04-22');
    expect(patched[0]).not.toContain('10:30');
    expect(patched[0]).toContain('🔁 every week');
    expect(patched[0]).toContain('✅ 2026-04-19');
    expect(patched[0]).toMatch(/\^mi-777$/);
    expect(patched[0]).not.toContain('<!-- mi:');
  });

  it('converts changed tokens to active format when patching cross-format lines', () => {
    const original =
      '- [ ] 跨格式任务 #tag ⏫ 📅 2026-04-20 🔁 every day ^mi-900';
    const local = parseDocumentTasks(original).tasks[0]!;
    const remote = makeRemoteTodo({
      id: '900',
      title: '跨格式任务 #tag',
      completed: true,
      completedAt: parseLocalDateTime('2026-04-21'),
      dueAt: parseLocalDateTime('2026-04-25', '15:00'),
      recurrence: 'weekly',
    });

    const patched = patchLocalTaskLines(local, remote, {
      taskFormat: 'dataview',
      writeCreatedDate: false,
      defaultTag: '',
    });
    expect(patched[0]).toContain('[due:: 2026-04-25]');
    expect(patched[0]).toContain('[repeat:: every week]');
    expect(patched[0]).toContain('[completion:: 2026-04-21]');
    expect(patched[0]).toContain('#tag');
    expect(patched[0]).toContain('⏫');
    expect(patched[0]).not.toContain('📅');
    expect(patched[0]).toMatch(/\^mi-900$/);
  });

  it('preserves custom Obsidian-only recurrence and replaces split titles cleanly', () => {
    const customRec =
      '- [ ] 复查账单 🔁 every 3 days when done 📅 2026-05-01 ^mi-rec1';
    const localRec = parseDocumentTasks(customRec).tasks[0]!;
    const patchedRec = patchLocalTaskLines(
      localRec,
      makeRemoteTodo({
        id: 'rec1',
        title: '复查月度账单',
        dueAt: parseLocalDateTime('2026-05-03'),
      }),
      { taskFormat: 'emoji', writeCreatedDate: false, defaultTag: '' },
    );
    expect(patchedRec[0]).toContain('复查月度账单');
    expect(patchedRec[0]).toContain('🔁 every 3 days when done');
    expect(patchedRec[0]).toContain('📅 2026-05-03');

    const splitOriginal =
      '- [ ] 前缀标题 ⏫ 后缀标题 #work [[项目]] 📅 2026-05-01 ^mi-split1';
    const localSplit = parseDocumentTasks(splitOriginal).tasks[0]!;
    const patchedSplit = patchLocalTaskLines(
      localSplit,
      makeRemoteTodo({
        id: 'split1',
        title: '全新远端标题',
        dueAt: parseLocalDateTime('2026-05-02'),
      }),
      { taskFormat: 'emoji', writeCreatedDate: false, defaultTag: '' },
    );
    expect(patchedSplit[0]).toContain('全新远端标题');
    expect(patchedSplit[0]).not.toContain('前缀标题');
    expect(patchedSplit[0]).not.toContain('后缀标题');
    expect(patchedSplit[0]).toContain('⏫');
    expect(patchedSplit[0]).toContain('#work');
    expect(patchedSplit[0]).toContain('[[项目]]');
  });

  it('reformats existing lines across Emoji/Dataview and writeCreatedDate/defaultTag changes', () => {
    const line =
      '- [x] 存量任务 #old 📅 2026-05-01 ➕ 2026-04-20 ✅ 2026-05-02 ^mi-rf1';
    const local = parseDocumentTasks(line, '', '#new', '#old').tasks[0]!;
    const reformatted = reformatLocalTaskLine(local, {
      taskFormat: 'dataview',
      writeCreatedDate: false,
      defaultTag: '#new',
      previousDefaultTag: '#old',
    });
    expect(reformatted).toBe(
      '- [x] 存量任务 #new [due:: 2026-05-01] [completion:: 2026-05-02] ^mi-rf1',
    );
  });

  it('attaches ^mi-ID cleanly and applies line edits with section creation', () => {
    expect(attachMiIdToLine('- [ ] 新增任务 #tag   ', '555')).toBe(
      '- [ ] 新增任务 #tag ^mi-555',
    );

    const createdSection = applyLineEdits(
      ['# 首页', '正文'],
      [],
      [['- [ ] 拉取任务 ^mi-1']],
      '## 小米待办',
      false,
      2,
    );
    expect(createdSection).toBe('# 首页\n正文\n\n## 小米待办\n\n- [ ] 拉取任务 ^mi-1\n');

    const edited = applyLineEdits(
      ['## 小米待办', '- [ ] A ^mi-1', '- [ ] B ^mi-2', '## 后续'],
      [{ start: 1, end: 1, replacement: [] }],
      [['- [ ] C ^mi-3']],
      '## 小米待办',
      true,
      3,
    );
    expect(edited).toBe('## 小米待办\n- [ ] B ^mi-2\n- [ ] C ^mi-3\n## 后续\n');
  });
});
