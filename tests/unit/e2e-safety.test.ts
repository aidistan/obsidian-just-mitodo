import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  diffBaselineSnapshots,
  evaluateTeardownAudit,
  formatSafetyAuditReport,
  isE2eTodoTitle,
  snippetEnsureSafetyGuard,
  snippetUninstallSafetyGuard,
} from '../e2e/helpers/safety';

describe('E2E 安全防护与快照审计', () => {
  it('isE2eTodoTitle 精确匹配 E2E 前缀且不误伤日常待办', () => {
    expect(isE2eTodoTitle('[E2E-hyperconnect-m1abc-xy12] 初始标题')).toBe(true);
    expect(isE2eTodoTitle('[E2E-fields-m9z2-ab34] 复合任务')).toBe(true);
    expect(isE2eTodoTitle('前缀 [E2E-ui-1a2b-3c4d] 后缀')).toBe(true);

    expect(isE2eTodoTitle('买牛奶')).toBe(false);
    expect(isE2eTodoTitle('[E2E] 手动记录的日常待办')).toBe(false);
    expect(isE2eTodoTitle('[E2E-onlytwo] 缺少随机段')).toBe(false);
  });

  it('diffBaselineSnapshots 与 evaluateTeardownAudit 准确检测日常待办变动与残留', () => {
    const baseline = [
      { id: '1', title: '日常待办 A', completed: false },
      { id: '2', title: '日常待办 B', completed: false },
      { id: '3', title: '日常待办 C', completed: true },
    ];

    // No changes -> clean
    const cleanAudit = evaluateTeardownAudit({
      cleaned: [{ provider: 'hyperconnect', id: 'e1', title: '[E2E-x-1-a]' }],
      cleanupErrors: [],
      guardViolations: [],
      restoredPluginData: true,
      snapshotChecks: [
        {
          provider: 'hyperconnect',
          baseline,
          current: [...baseline],
          remainingE2e: [],
        },
      ],
    });
    expect(cleanAudit.hasIssues).toBe(false);
    expect(cleanAudit.cleanedCount).toBe(1);

    // Removed + modified + added + remaining E2E -> issues reported
    const current = [
      { id: '1', title: '日常待办 A（被误改）', completed: false },
      { id: '3', title: '日常待办 C', completed: false },
      { id: '4', title: '意外新增非E2E', completed: false },
    ];
    const diff = diffBaselineSnapshots('hyperconnect', baseline, current, [
      { id: 'e2', title: '[E2E-leftover-1a-2b] 残留' },
    ]);
    expect(diff.removed).toEqual([
      { id: '2', title: '日常待办 B', completed: false },
    ]);
    expect(diff.added).toEqual([
      { id: '4', title: '意外新增非E2E', completed: false },
    ]);
    expect(diff.modified).toHaveLength(2);
    expect(diff.remainingE2e).toHaveLength(1);

    const dirtyAudit = evaluateTeardownAudit({
      cleaned: [],
      cleanupErrors: [{ provider: 'webcookie', message: '网络超时' }],
      guardViolations: ['[E2E Safety Guard] 拦截到越权 deleteTodo'],
      restoredPluginData: true,
      snapshotChecks: [
        {
          provider: 'hyperconnect',
          baseline,
          current,
          remainingE2e: [{ id: 'e2', title: '[E2E-leftover-1a-2b] 残留' }],
        },
      ],
    });
    expect(dirtyAudit.hasIssues).toBe(true);
    const report = formatSafetyAuditReport(dirtyAudit);
    expect(report).toContain('日常待办缺失 (1 条)');
    expect(report).toContain('多出非 E2E 待办 (1 条)');
    expect(report).toContain('日常待办内容变动 (2 条)');
    expect(report).toContain('仍有残留 E2E 测试待办未删净 (1 条)');
    expect(report).toContain('网络超时');
    expect(report).toContain('拦截到越权 deleteTodo');
  });

  it('运行时写保护守卫拦截日常待办写入，放行 E2E 待办，并可完整卸载', async () => {
    const fakeWindow: Record<string, unknown> = {};
    const origFetch = vi.fn().mockResolvedValue({
      syncTag: 't1',
      items: [
        { id: 'user-1', title: '我的日常待办', completed: false, deleted: false },
        {
          id: 'e2e-existing',
          title: '[E2E-old-1a2b-3c4d] 旧测试待办',
          completed: false,
          deleted: false,
        },
      ],
    });
    const origCreate = vi.fn().mockImplementation(async (input: { title: string }) => ({
      id: 'e2e-created',
      title: input.title,
      tag: 'tag-1',
      completed: false,
    }));
    const origUpdate = vi.fn().mockImplementation(async (input: { id: string; title: string }) => ({
      ...input,
      completed: true,
    }));
    const origDelete = vi.fn().mockResolvedValue(undefined);

    const makeProvider = () => ({
      fetchChanges: origFetch,
      createTodo: origCreate,
      updateTodo: origUpdate,
      deleteTodo: origDelete,
    });

    const plugin = {
      hyperConnectProvider: makeProvider(),
      webCookieProvider: makeProvider(),
    };

    const sandbox = { window: fakeWindow, p: plugin };
    vm.runInNewContext(snippetEnsureSafetyGuard('p'), sandbox);

    // 1. fetchChanges populates knownTitles & allowedIds
    await plugin.hyperConnectProvider.fetchChanges(null);

    // 2. Non-E2E createTodo is blocked
    await expect(
      plugin.hyperConnectProvider.createTodo({ title: '普通日常待办' }),
    ).rejects.toThrow(/E2E Safety Guard/);
    expect(origCreate).not.toHaveBeenCalled();

    // 3. E2E createTodo is allowed & registers ID in allowedIds
    await plugin.hyperConnectProvider.createTodo({
      title: '[E2E-test-1a2b-3c4d] 新建测试',
    });
    expect(origCreate).toHaveBeenCalledTimes(1);

    // 4. Updating/deleting user's daily todo is blocked (even if trying to rename to [E2E-...])
    await expect(
      plugin.hyperConnectProvider.updateTodo({
        id: 'user-1',
        title: '[E2E-spoof-1a2b-3c4d] 企图伪装',
      }),
    ).rejects.toThrow(/E2E Safety Guard/);
    await expect(
      plugin.hyperConnectProvider.deleteTodo('user-1', 'tag-user'),
    ).rejects.toThrow(/E2E Safety Guard/);
    expect(origUpdate).not.toHaveBeenCalled();
    expect(origDelete).not.toHaveBeenCalled();

    // 5. Updating/deleting E2E todos (newly created or fetched) is allowed
    await plugin.hyperConnectProvider.updateTodo({
      id: 'e2e-created',
      title: '[E2E-test-1a2b-3c4d] 已修改',
    });
    await plugin.hyperConnectProvider.deleteTodo('e2e-created', 'tag-1');
    await plugin.hyperConnectProvider.deleteTodo('e2e-existing', 'tag-2');
    expect(origUpdate).toHaveBeenCalledTimes(1);
    expect(origDelete).toHaveBeenCalledTimes(2);

    // 6. Uninstall restores original methods
    vm.runInNewContext(snippetUninstallSafetyGuard('p'), sandbox);
    await plugin.hyperConnectProvider.deleteTodo('user-1', 'tag-user');
    expect(origDelete).toHaveBeenCalledTimes(3);
  });
});
