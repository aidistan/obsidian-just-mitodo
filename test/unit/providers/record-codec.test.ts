import { describe, expect, it } from 'vitest';
import {
  buildFlatTodoRecordEnvelope,
  parseRemoteTodoRecord,
  resolvePreservedCreateTime,
} from '../../../src/providers/record-codec';
import type { RecurrenceRule } from '../../../src/types';

describe('providers/record-codec', () => {
  it('parses native todo record with JSON subTodoEntities, notes, reminder, and all 5 recurrence codes', () => {
    const cases: Array<{ code: number; expected: RecurrenceRule }> = [
      { code: 0, expected: null },
      { code: 1, expected: 'daily' },
      { code: 2, expected: 'weekly' },
      { code: 3, expected: 'weekday' },
      { code: 7, expected: 'monthly' },
      { code: 8, expected: 'yearly' },
      { code: 99, expected: null },
    ];

    for (const { code, expected } of cases) {
      const parsed = parseRemoteTodoRecord({
        id: '6380000123456789000',
        eTag: '543210987654321',
        status: 'normal',
        type: 'entity',
        contentJson: {
          listType: 1,
          content: JSON.stringify({
            title: '主待办标题\n备注一\n备注二',
            isExpand: false,
            subTodoEntities: [
              { id: 's1', content: '子任务A', isFinish: true },
              { content: '子任务B', isFinish: 0 },
              { content: '   ', isFinish: false },
            ],
          }),
          isFinish: 0,
          remindType: 2,
          remindTime: 1_777_000_000_000,
          firstRemindTime: 1_777_000_000_000,
          remindRepeatType: code,
          createTime: 1_776_000_000_000,
          lastModifiedTime: 1_776_500_000_000,
        },
      });

      expect(parsed).not.toBeNull();
      expect(parsed?.id).toBe('6380000123456789000');
      expect(parsed?.tag).toBe('543210987654321');
      expect(parsed?.title).toBe('主待办标题');
      expect(parsed?.notes).toEqual(['备注一', '备注二']);
      expect(parsed?.subtasks).toEqual([
        { id: 's1', title: '子任务A', completed: true },
        { id: undefined, title: '子任务B', completed: false },
      ]);
      expect(parsed?.dueAt).toBe(1_777_000_000_000);
      expect(parsed?.recurrence).toBe(expected);
      expect(parsed?.deleted).toBe(false);
    }
  });

  it('ignores entity.localStatus=2 and only marks deleted when outer status is deleted', () => {
    const active = parseRemoteTodoRecord({
      id: '101',
      status: 'normal',
      type: 'entity',
      contentJson: { content: '未删除任务', localStatus: 2, isFinish: 0 },
    });
    expect(active?.deleted).toBe(false);

    const deleted = parseRemoteTodoRecord({
      id: '102',
      status: 'deleted',
      type: 'entity',
      contentJson: { content: '已删除任务', localStatus: 0 },
    });
    expect(deleted?.deleted).toBe(true);
  });

  it('skips folder metadata records and records with id=0', () => {
    expect(
      parseRemoteTodoRecord({ id: '0', type: 'folder', status: 'normal' }),
    ).toBeNull();
    expect(
      parseRemoteTodoRecord({ id: '999', type: 'folder', status: 'normal' }),
    ).toBeNull();
    expect(parseRemoteTodoRecord({ status: 'normal' })).toBeNull();
  });

  it('builds flat todo record envelope with subtasks, notes, recurrence, and preserved createTime', () => {
    const withSubtasks = buildFlatTodoRecordEnvelope(
      {
        title: '带子待办任务',
        completed: true,
        dueAt: 1_777_000_000_000,
        recurrence: 'monthly',
        createdAt: 1_700_000_000_000,
        subtasks: [
          { title: '第一步', completed: true },
          { title: '第二步', completed: false },
        ],
        notes: ['补充说明'],
      },
      { createTime: 1_650_000_000_000, customField: 'keep' },
    );

    const cj = withSubtasks.contentJson as Record<string, unknown>;
    expect(withSubtasks.type).toBe('entity');
    expect(cj.listType).toBe(1);
    expect(cj.isFinish).toBe(1);
    expect(cj.remindType).toBe(2);
    expect(cj.remindTime).toBe(1_777_000_000_000);
    expect(cj.remindRepeatType).toBe(7);
    expect(cj.createTime).toBe(1_650_000_000_000);
    expect(cj.customField).toBe('keep');

    const contentObj = JSON.parse(String(cj.content)) as {
      title: string;
      subTodoEntities: Array<{ content: string; isFinish: boolean }>;
    };
    expect(contentObj.title).toBe('带子待办任务\n补充说明');
    expect(contentObj.subTodoEntities).toEqual([
      { content: '第一步', isFinish: true },
      { content: '第二步', isFinish: false },
    ]);

    expect(
      resolvePreservedCreateTime(
        { contentJson: { createTime: 111 } },
        { createTime: 222 },
        333,
        444,
      ),
    ).toBe(111);
    expect(
      resolvePreservedCreateTime(undefined, { createTime: 222 }, 333, 444),
    ).toBe(222);
    expect(resolvePreservedCreateTime(undefined, undefined, 333, 444)).toBe(
      333,
    );
  });
});
