import { describe, expect, it } from 'vitest';
import {
  computeSubtasksHash,
  computeTaskContentHash,
  findSyncSectionBounds,
  parseDocumentTasks,
} from '../../../src/markdown/parser';
import { formatLocalDate, parseLocalDateTime } from '../../../src/markdown/tokens';

describe('markdown/parser', () => {
  it('parses Emoji tasks, subtasks, notes, due date, recurrence, and ^mi-ID (plus legacy HTML comment)', () => {
    const md = [
      '# My Todos',
      '',
      '## 小米待办',
      '- [ ] 买牛奶 📅 2026-04-20 🔁 every week ➕ 2026-04-15 ^mi-123456',
      '    - [x] 全脂牛奶',
      '    - [ ] 燕麦奶',
      '    - 要保质期新鲜的',
      '- [x] 交电费 ✅ 2026-04-16 <!-- mi:legacy-99 -->',
      '- [ ] 新建未同步任务',
    ].join('\n');

    const parsed = parseDocumentTasks(md, '## 小米待办');
    expect(parsed.hasSectionHeading).toBe(true);
    expect(parsed.tasks).toHaveLength(3);

    const t1 = parsed.tasks[0]!;
    expect(t1.miId).toBe('123456');
    expect(t1.title).toBe('买牛奶');
    expect(t1.completed).toBe(false);
    expect(t1.dueAt).not.toBeNull();
    expect(formatLocalDate(t1.dueAt!)).toBe('2026-04-20');
    expect(t1.recurrence).toBe('weekly');
    expect(t1.createdDate).toBe('2026-04-15');
    expect(t1.subtasks).toEqual([
      { title: '全脂牛奶', completed: true },
      { title: '燕麦奶', completed: false },
    ]);
    expect(t1.notes).toEqual(['要保质期新鲜的']);

    const t2 = parsed.tasks[1]!;
    expect(t2.miId).toBe('legacy-99');
    expect(t2.completed).toBe(true);
    expect(t2.doneDate).toBe('2026-04-16');

    const t3 = parsed.tasks[2]!;
    expect(t3.miId).toBeNull();
    expect(t3.title).toBe('新建未同步任务');
  });

  it('parses Dataview format tasks and skips private Dataview fields in clean title', () => {
    const md =
      '- [ ] 提交周报 [priority:: high] [start:: 2026-04-18] [repeat:: every week] [due:: 2026-04-20] [created:: 2026-04-15] ^mi-dv-1';
    const parsed = parseDocumentTasks(md);
    expect(parsed.tasks).toHaveLength(1);
    const task = parsed.tasks[0]!;
    expect(task.miId).toBe('dv-1');
    expect(task.title).toBe('提交周报');
    expect(task.recurrence).toBe('weekly');
    expect(formatLocalDate(task.dueAt!)).toBe('2026-04-20');
    expect(task.createdDate).toBe('2026-04-15');
  });

  it('respects YAML frontmatter and sectionHeading bounds', () => {
    const lines = [
      '---',
      'tags: [todo]',
      '---',
      '- [ ] 标题外任务',
      '## 小米待办',
      '- [ ] 区块内任务 ^mi-1',
      '### 子标题仍属于区块',
      '- [ ] 子标题下任务 ^mi-2',
      '## 其他区块',
      '- [ ] 其他区块任务',
    ];
    const bounds = findSyncSectionBounds(lines, '## 小米待办');
    expect(bounds).toEqual({ start: 5, end: 8, found: true });

    const doc = parseDocumentTasks(lines.join('\n'), '## 小米待办');
    expect(doc.tasks.map((t) => t.title)).toEqual([
      '区块内任务',
      '子标题下任务',
    ]);

    const missing = parseDocumentTasks(lines.join('\n'), '## 不存在');
    expect(missing.hasSectionHeading).toBe(false);
    expect(missing.tasks).toHaveLength(0);
  });

  it('hashes dueAt at date-only precision and detects subtask changes', () => {
    const d1 = parseLocalDateTime('2026-06-01', '09:00');
    const d2 = parseLocalDateTime('2026-06-01', '18:30');
    const h1 = computeTaskContentHash({
      title: '测试',
      completed: false,
      dueAt: d1,
      recurrence: 'daily',
      subtasks: [{ title: 'A', completed: false }],
      notes: [],
    });
    const h2 = computeTaskContentHash({
      title: '测试',
      completed: false,
      dueAt: d2,
      recurrence: 'daily',
      subtasks: [{ title: 'A', completed: false }],
      notes: [],
    });
    expect(h1).toBe(h2);

    expect(
      computeSubtasksHash([{ title: 'A', completed: false }]),
    ).not.toBe(computeSubtasksHash([{ title: 'A', completed: true }]));
  });

  it('skips CommonMark fenced code blocks (backticks, tildes, nested lengths) when scanning sections and tasks', () => {
    const lines = [
      '## 小米待办',
      '- [ ] 真实任务 1',
      '```bash',
      '## 不是结束标题',
      '- [ ] 代码块内的假任务',
      '```',
      '- [ ] 真实任务 2',
      '````markdown',
      '```',
      '# 嵌套围栏里的注释',
      '- [ ] 嵌套围栏里的假任务',
      '```',
      '````',
      '~~~python',
      '# 波浪号代码块注释',
      '- [ ] 波浪号代码块里的假任务',
      '~~~',
      '- [ ] 真实任务 3',
      '## 下一个真实标题',
      '- [ ] 区块外任务',
    ];

    const doc = parseDocumentTasks(lines.join('\n'), '## 小米待办');
    expect(doc.hasSectionHeading).toBe(true);
    expect(doc.tasks.map((t) => t.title)).toEqual([
      '真实任务 1',
      '真实任务 2',
      '真实任务 3',
    ]);
  });
});
