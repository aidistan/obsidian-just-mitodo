import type { ObsidianClient } from 'obsidian-e2e';
import manifest from '../../../manifest.json';
import type {
  PluginPersistedData,
  PluginSettings,
  ProviderType,
  RecurrenceRule,
  RemoteSubtaskItem,
  RemoteTodoItem,
  TaskFormat,
} from '../../../src/types';
import { SANDBOX_ROOT } from './obsidian';
import {
  captureProviderBaselineIfMissing,
  snippetClearPendingTimers,
  snippetEnsureSafetyGuard,
} from './safety';

export const PLUGIN_ID = manifest.id;
export const PLUGIN_ID_LITERAL = JSON.stringify(PLUGIN_ID);
export const FORCE_LOGIN_TEST =
  process.env.OBSIDIAN_E2E_TEST_LOGIN === '1' ||
  process.env.OBSIDIAN_E2E_TEST_LOGIN === 'true';

const SYNC_NOW_CMD_LITERAL = JSON.stringify(`${PLUGIN_ID}:sync-now`);
const verifiedProvidersInRun = new Set<ProviderType>();
let cachedTaskFormat: TaskFormat | null = null;

export interface ProviderAuthCheck {
  authenticated: boolean;
  valid: boolean;
  error?: string;
}

export interface SessionControl {
  markRemoteCleaned(): void;
}

// ---------------------------------------------------------------------------
// Pure string / path helpers
// ---------------------------------------------------------------------------

export function makeE2ePrefix(label: string): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `[E2E-${label}-${ts}-${rand}]`;
}

export function makeSandboxPath(
  runLabel: string,
  fileName: string,
): { dirPath: string; filePath: string } {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  const dirPath = `${SANDBOX_ROOT}/${runLabel}-${ts}-${rand}`;
  return { dirPath, filePath: `${dirPath}/${fileName}` };
}

export function extractMiIdByTitle(
  content: string,
  titleSnippet: string,
): string | null {
  for (const line of content.split(/\r?\n/)) {
    if (!line.includes(titleSnippet)) continue;
    const match = line.match(/\^mi-([^\s]+)\s*$/);
    if (match?.[1]) return match[1];
  }
  return null;
}

export function replaceLineContaining(
  content: string,
  needle: string,
  replacement: string | ((line: string) => string),
): string {
  return content
    .split(/\r?\n/)
    .map((line) =>
      line.includes(needle)
        ? typeof replacement === 'function'
          ? replacement(line)
          : replacement
        : line,
    )
    .join('\n');
}

export function removeLinesContaining(content: string, needle: string): string {
  return content
    .split(/\r?\n/)
    .filter((line) => !line.includes(needle))
    .join('\n');
}

// ---------------------------------------------------------------------------
// Composable browser-side JS snippets (executed inside Obsidian via evalJsonAsync)
// ---------------------------------------------------------------------------

export const SNIPPET_CLOSE_MODALS = `
  for (const btn of Array.from(document.querySelectorAll('.modal-container .modal-close-button'))) {
    if (btn instanceof HTMLElement) btn.click();
  }
  if (app.setting && typeof app.setting.close === 'function') {
    app.setting.close();
  }
`;

const SNIPPET_ENSURE_PLUGIN = `
  if (!app.plugins.plugins[${PLUGIN_ID_LITERAL}]) {
    await app.plugins.enablePlugin(${PLUGIN_ID_LITERAL});
  }
  const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
`;

export function snippetWaitSyncIdle(
  timeoutMs: number,
  throwMessage?: string,
): string {
  const onTimeout = throwMessage
    ? `throw new Error(${JSON.stringify(throwMessage)});`
    : 'break;';
  return `
    {
      const _idleDeadline = Date.now() + ${timeoutMs};
      while (p.syncEngine.isSyncing()) {
        if (Date.now() > _idleDeadline) { ${onTimeout} }
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  `;
}

function snippetWriteFile(pathLiteral: string, contentLiteral: string): string {
  return `
    {
      const _target = ${pathLiteral};
      const _slashIdx = _target.lastIndexOf('/');
      if (_slashIdx > 0) {
        let _cur = '';
        for (const _part of _target.slice(0, _slashIdx).split('/')) {
          _cur = _cur ? _cur + '/' + _part : _part;
          if (!app.vault.getAbstractFileByPath(_cur)) {
            await app.vault.createFolder(_cur);
          }
        }
      }
      const _existing = app.vault.getAbstractFileByPath(_target);
      if (_existing) {
        await app.vault.modify(_existing, ${contentLiteral});
      } else {
        await app.vault.create(_target, ${contentLiteral});
      }
    }
  `;
}

function snippetReadFileReturn(pathLiteral: string): string {
  return `
    {
      const _target = ${pathLiteral};
      const _file = app.vault.getAbstractFileByPath(_target);
      if (_file && 'stat' in _file) {
        return await app.vault.read(_file);
      }
      return (await app.vault.adapter.exists(_target))
        ? await app.vault.adapter.read(_target)
        : '';
    }
  `;
}

function snippetRunSyncNow(timeoutMs: number): string {
  return `
    {
      const _syncDeadline = Date.now() + ${timeoutMs};
      while (p.syncEngine.isSyncing()) {
        if (Date.now() > _syncDeadline) throw new Error('等待前一次同步结束超时');
        await new Promise((r) => setTimeout(r, 50));
      }
      const _beforeSyncAt = p.syncState.lastSyncAt;
      const _executed = app.commands.executeCommandById(${SYNC_NOW_CMD_LITERAL});
      if (!_executed) throw new Error('未能执行命令: ' + ${SYNC_NOW_CMD_LITERAL});
      await new Promise((r) => setTimeout(r, 30));
      while (p.syncEngine.isSyncing() || p.syncState.lastSyncAt <= _beforeSyncAt) {
        if (Date.now() > _syncDeadline) throw new Error('等待 sync-now 命令同步完成超时');
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  `;
}

function snippetApplyPluginState(
  settingsExpr: string,
  syncStateExpr?: string,
): string {
  return `
    p.settings = ${settingsExpr};
    ${syncStateExpr ? `p.syncState = ${syncStateExpr};` : ''}
    p.hyperConnectProvider.setHost(p.settings.cloudHost);
    p.webCookieProvider.setHost(p.settings.webCloudHost);
    p.refreshPeriodicTimer();
    await p.savePluginData();
  `;
}

function snippetRemoveDir(dirLiteral: string): string {
  return `
    {
      const _dir = ${dirLiteral};
      if (_dir) {
        try {
          if (await app.vault.adapter.exists(_dir)) {
            await app.vault.adapter.rmdir(_dir, true);
          }
        } catch {
          // ignore cleanup errors
        }
      }
    }
  `;
}

// ---------------------------------------------------------------------------
// Vault & plugin operations
// ---------------------------------------------------------------------------

export async function writeVaultFile(
  obsidian: ObsidianClient,
  vaultPath: string,
  content: string,
): Promise<void> {
  await obsidian.dev.evalJsonAsync(
    `(async () => {
      ${snippetWriteFile(JSON.stringify(vaultPath), JSON.stringify(content))}
      return true;
    })()`,
    { timeoutMs: 20_000 },
  );
}

export async function detectActiveTaskFormat(
  obsidian: ObsidianClient,
): Promise<TaskFormat> {
  if (cachedTaskFormat) return cachedTaskFormat;
  cachedTaskFormat = await obsidian.dev.evalJsonAsync<TaskFormat>(
    `(async () => {
      try {
        const path = app.vault.configDir + '/plugins/obsidian-tasks-plugin/data.json';
        if (await app.vault.adapter.exists(path)) {
          const parsed = JSON.parse(await app.vault.adapter.read(path));
          if (parsed && parsed.taskFormat === 'dataview') return 'dataview';
        }
      } catch {
        // fallback to emoji
      }
      return 'emoji';
    })()`,
  );
  return cachedTaskFormat;
}

export async function checkProviderAuth(
  obsidian: ObsidianClient,
  provider: ProviderType,
): Promise<ProviderAuthCheck> {
  const providerLiteral = JSON.stringify(provider);
  return obsidian.dev.evalJsonAsync<ProviderAuthCheck>(
    `(async () => {
      ${SNIPPET_ENSURE_PLUGIN}
      const target = ${providerLiteral} === 'webcookie'
        ? p.webCookieProvider
        : p.hyperConnectProvider;
      if (!target.isAuthenticated()) {
        return { authenticated: false, valid: false, error: 'not_authenticated' };
      }
      try {
        await target.fetchChanges(null);
        return { authenticated: true, valid: true };
      } catch (err) {
        return {
          authenticated: true,
          valid: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })()`,
    { timeoutMs: 30_000 },
  );
}

export async function ensureProviderAuthenticated(
  obsidian: ObsidianClient,
  provider: ProviderType,
  options: { forceLogin?: boolean; timeoutMs?: number } = {},
): Promise<{ performedInteractiveLogin: boolean }> {
  const forceLogin = options.forceLogin ?? FORCE_LOGIN_TEST;
  const timeoutMs = options.timeoutMs ?? 150_000;

  if (!forceLogin) {
    if (verifiedProvidersInRun.has(provider)) {
      return { performedInteractiveLogin: false };
    }
    const check = await checkProviderAuth(obsidian, provider);
    if (check.authenticated && check.valid) {
      await captureProviderBaselineIfMissing(obsidian, provider);
      verifiedProvidersInRun.add(provider);
      return { performedInteractiveLogin: false };
    }
  }

  const providerLiteral = JSON.stringify(provider);

  await obsidian.dev.evalJsonAsync(
    `(async () => {
      ${SNIPPET_CLOSE_MODALS}
      ${SNIPPET_ENSURE_PLUGIN}
      p.settings.provider = ${providerLiteral};
      p.openQrLoginModal();
      const deadline = Date.now() + 20000;
      while (Date.now() < deadline) {
        const img = document.querySelector('.just-mitodo-qr-modal .just-mitodo-qr-box img');
        if (img instanceof HTMLImageElement && img.src) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('等待 ${provider} 二维码加载超时');
    })()`,
    { timeoutMs: 25_000 },
  );

  console.warn(
    `[E2E] 请在已打开的 Obsidian 窗口中扫码完成 ${provider} 通道登录（超时 ${Math.round(timeoutMs / 1000)}s）...`,
  );

  const outcome = await obsidian.waitFor(
    async () => {
      const state = await obsidian.dev.evalJson<{
        modalOpen: boolean;
        authenticated: boolean;
        errorText: string;
      }>(
        `(() => {
          const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
          const target = ${providerLiteral} === 'webcookie'
            ? p.webCookieProvider
            : p.hyperConnectProvider;
          const modal = document.querySelector('.just-mitodo-qr-modal');
          const errEl = modal?.querySelector('.just-mitodo-qr-status.is-error');
          return {
            modalOpen: Boolean(modal),
            authenticated: Boolean(target.isAuthenticated()),
            errorText: errEl?.textContent?.trim() ?? '',
          };
        })()`,
      );
      if (state.errorText) {
        return { status: 'error' as const, errorText: state.errorText };
      }
      if (!state.modalOpen) {
        return state.authenticated
          ? { status: 'done' as const }
          : { status: 'cancelled' as const };
      }
      return false;
    },
    {
      timeoutMs,
      intervalMs: 500,
      message: `等待 ${provider} 通道扫码登录完成超时`,
    },
  );

  if (outcome.status === 'error') {
    throw new Error(`${provider} 扫码登录失败: ${outcome.errorText}`);
  }
  if (outcome.status === 'cancelled') {
    throw new Error(`${provider} 扫码登录弹窗已关闭且未完成登录`);
  }

  // Wait for post-login auto sync to settle and verify credentials in one IPC
  const verify = await obsidian.dev.evalJsonAsync<ProviderAuthCheck>(
    `(async () => {
      ${SNIPPET_ENSURE_PLUGIN}
      ${snippetWaitSyncIdle(20_000, '等待同步引擎进入空闲状态超时')}
      const target = ${providerLiteral} === 'webcookie'
        ? p.webCookieProvider
        : p.hyperConnectProvider;
      if (!target.isAuthenticated()) {
        return { authenticated: false, valid: false, error: 'not_authenticated' };
      }
      try {
        await target.fetchChanges(null);
        return { authenticated: true, valid: true };
      } catch (err) {
        return {
          authenticated: true,
          valid: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    })()`,
    { timeoutMs: 35_000 },
  );

  if (!verify.authenticated || !verify.valid) {
    throw new Error(
      `${provider} 扫码登录后凭据校验失败: ${verify.error ?? 'unknown'}`,
    );
  }

  await captureProviderBaselineIfMissing(obsidian, provider);
  verifiedProvidersInRun.add(provider);
  return { performedInteractiveLogin: true };
}

/**
 * Single IPC: write vault file -> trigger sync-now command -> wait for sync -> return updated file content.
 */
export async function writeAndSync(
  obsidian: ObsidianClient,
  vaultPath: string,
  content: string,
  timeoutMs = 25_000,
): Promise<string> {
  const pathLiteral = JSON.stringify(vaultPath);
  return obsidian.dev.evalJsonAsync<string>(
    `(async () => {
      const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
      ${snippetWriteFile(pathLiteral, JSON.stringify(content))}
      ${snippetRunSyncNow(timeoutMs)}
      ${snippetReadFileReturn(pathLiteral)}
    })()`,
    { timeoutMs: timeoutMs + 5_000 },
  );
}

/**
 * Single IPC: trigger sync-now command -> wait for sync -> return updated file content.
 */
export async function syncAndRead(
  obsidian: ObsidianClient,
  vaultPath: string,
  timeoutMs = 25_000,
): Promise<string> {
  const pathLiteral = JSON.stringify(vaultPath);
  return obsidian.dev.evalJsonAsync<string>(
    `(async () => {
      const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
      ${snippetRunSyncNow(timeoutMs)}
      ${snippetReadFileReturn(pathLiteral)}
    })()`,
    { timeoutMs: timeoutMs + 5_000 },
  );
}

export async function fetchRemoteTodosByPrefix(
  obsidian: ObsidianClient,
  provider: ProviderType,
  prefix: string,
): Promise<RemoteTodoItem[]> {
  const providerLiteral = JSON.stringify(provider);
  const prefixLiteral = JSON.stringify(prefix);
  return obsidian.dev.evalJsonAsync<RemoteTodoItem[]>(
    `(async () => {
      const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
      const target = ${providerLiteral} === 'webcookie'
        ? p.webCookieProvider
        : p.hyperConnectProvider;
      const res = await target.fetchChanges(null);
      return res.items.filter((item) => !item.deleted && item.title.includes(${prefixLiteral}));
    })()`,
    { timeoutMs: 30_000 },
  );
}

export async function updateRemoteTodoDirect(
  obsidian: ObsidianClient,
  provider: ProviderType,
  input: {
    id: string;
    tag: string;
    title: string;
    completed: boolean;
    dueAt?: number | null;
    recurrence?: RecurrenceRule;
    subtasks?: RemoteSubtaskItem[];
    notes?: string[];
    rawEntity?: Record<string, unknown>;
  },
): Promise<RemoteTodoItem> {
  const normalized = {
    dueAt: null,
    recurrence: null,
    subtasks: [],
    notes: [],
    ...input,
  };
  const providerLiteral = JSON.stringify(provider);
  const inputLiteral = JSON.stringify(normalized);
  return obsidian.dev.evalJsonAsync<RemoteTodoItem>(
    `(async () => {
      const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
      const target = ${providerLiteral} === 'webcookie'
        ? p.webCookieProvider
        : p.hyperConnectProvider;
      return await target.updateTodo(${inputLiteral});
    })()`,
    { timeoutMs: 30_000 },
  );
}

export async function withIsolatedPluginSession<T>(
  obsidian: ObsidianClient,
  options: {
    provider?: ProviderType;
    targetFilePath?: string;
    sandboxDirToClean?: string;
    resetSyncState?: boolean;
    settingsOverrides?: Partial<PluginSettings>;
    cleanupPrefixes?: string[];
    cleanupProviders?: ProviderType[];
  },
  fn: (session: SessionControl) => Promise<T>,
): Promise<T> {
  let remoteAlreadyCleaned = false;
  const control: SessionControl = {
    markRemoteCleaned: () => {
      remoteAlreadyCleaned = true;
    },
  };

  const baseOverrides: Partial<PluginSettings> = {
    sectionHeading: '',
    defaultTag: '',
    writeCreatedDate: true,
    completedSyncScope: 'incomplete-only',
    completedSinceDate: '',
    deleteRemoteCompleted: false,
    syncOnStartup: false,
    autoSyncEnabled: false,
    debounceSyncEnabled: false,
    requestIntervalMs: 100,
    ...(options.provider ? { provider: options.provider } : {}),
    ...(options.targetFilePath
      ? { targetFilePath: options.targetFilePath }
      : {}),
    ...(options.settingsOverrides ?? {}),
  };

  const overridesLiteral = JSON.stringify(baseOverrides);
  const resetSyncState = options.resetSyncState ?? true;

  // Single IPC: ensure plugin enabled, ensure safety guard, close modals, wait idle, snapshot state & apply isolated config
  const original = await obsidian.dev.evalJsonAsync<PluginPersistedData>(
    `(async () => {
      ${SNIPPET_CLOSE_MODALS}
      ${SNIPPET_ENSURE_PLUGIN}
      ${snippetEnsureSafetyGuard('p')}
      ${snippetClearPendingTimers('p')}
      ${snippetWaitSyncIdle(15_000)}
      const snapshot = {
        settings: JSON.parse(JSON.stringify(p.settings)),
        syncState: JSON.parse(JSON.stringify(p.syncState)),
      };
      ${snippetApplyPluginState(
        `{ ...snapshot.settings, ...(${overridesLiteral}) }`,
        resetSyncState ? '{ syncTag: null, lastSyncAt: 0, records: {} }' : undefined,
      )}
      return snapshot;
    })()`,
    { timeoutMs: 30_000 },
  );

  try {
    return await fn(control);
  } finally {
    const cleanupPrefixesLiteral = JSON.stringify(
      remoteAlreadyCleaned ? [] : (options.cleanupPrefixes ?? []),
    );
    const defaultCleanupProviders = options.provider ? [options.provider] : [];
    const cleanupProvidersLiteral = JSON.stringify(
      options.cleanupProviders ?? defaultCleanupProviders,
    );
    const sandboxDirLiteral = JSON.stringify(options.sandboxDirToClean ?? '');
    const originalLiteral = JSON.stringify(original);

    // Single IPC: close modals, wait idle, clean remote todos (with retry), delete sandbox dir & restore original state
    await obsidian.dev
      .evalJsonAsync(
        `(async () => {
          ${SNIPPET_CLOSE_MODALS}
          const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
          if (!p) return true;
          ${snippetClearPendingTimers('p')}
          ${snippetWaitSyncIdle(15_000)}

          const prefixes = ${cleanupPrefixesLiteral};
          const providers = ${cleanupProvidersLiteral};
          for (const provName of providers) {
            const target = provName === 'webcookie' ? p.webCookieProvider : p.hyperConnectProvider;
            if (!target.isAuthenticated() || prefixes.length === 0) continue;
            try {
              const res = await target.fetchChanges(null);
              const matches = res.items.filter(
                (item) => !item.deleted && prefixes.some((pre) => item.title.includes(pre)),
              );
              for (const item of matches) {
                for (let attempt = 0; attempt < 2; attempt++) {
                  try {
                    await target.deleteTodo(item.id, item.tag);
                    break;
                  } catch {
                    if (attempt === 0) {
                      await new Promise((r) => setTimeout(r, 300));
                    }
                  }
                }
              }
            } catch {
              // globalTeardown will perform final sweep & audit
            }
          }

          ${snippetRemoveDir(sandboxDirLiteral)}

          const orig = ${originalLiteral};
          ${snippetApplyPluginState('orig.settings', 'orig.syncState')}
          return true;
        })()`,
        { timeoutMs: 25_000 },
      )
      .catch((err) => {
        console.warn(
          `[E2E] 单用例清理未完成（将由全局 teardown 兜底清理）: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
  }
}


// ---------------------------------------------------------------------------
// Shared E2E task assertion & remote creation helpers
// ---------------------------------------------------------------------------

export function findLineContaining(
  content: string,
  needle: string,
): string | undefined {
  return content.split(/\r?\n/).find((line) => line.includes(needle));
}

export async function createRemoteTodoDirect(
  obsidian: ObsidianClient,
  provider: ProviderType,
  input: {
    title: string;
    completed?: boolean;
    dueAt?: number | null;
    recurrence?: RecurrenceRule;
    createdAt?: number;
    subtasks?: RemoteSubtaskItem[];
    notes?: string[];
  },
): Promise<{ id: string; tag: string; createdAt: number }> {
  const providerProp =
    provider === 'webcookie' ? 'webCookieProvider' : 'hyperConnectProvider';
  const payload = {
    title: input.title,
    completed: input.completed ?? false,
    dueAt: input.dueAt ?? null,
    recurrence: input.recurrence ?? null,
    createdAt: input.createdAt,
    subtasks: input.subtasks ?? [],
    notes: input.notes ?? [],
  };

  return obsidian.dev.evalJsonAsync<{
    id: string;
    tag: string;
    createdAt: number;
  }>(
    `(async () => {
      const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
      const created = await p.${providerProp}.createTodo(${JSON.stringify(payload)});
      return { id: created.id, tag: created.tag, createdAt: created.createdAt };
    })()`,
    { timeoutMs: 30_000 },
  );
}

export async function waitForVaultTaskAnchored(
  obsidian: ObsidianClient,
  targetPath: string,
  snippet: string,
  options?: { afterLastSyncAt?: number; timeoutMs?: number },
): Promise<{ content: string; lastSyncAt: number }> {
  const timeoutMs = options?.timeoutMs ?? 25_000;
  const afterSyncAt = options?.afterLastSyncAt ?? 0;

  return obsidian.dev.evalJsonAsync<{ content: string; lastSyncAt: number }>(
    `(async () => {
      const p = app.plugins.plugins[${PLUGIN_ID_LITERAL}];
      const target = ${JSON.stringify(targetPath)};
      const snippet = ${JSON.stringify(snippet)};
      const minSyncAt = ${afterSyncAt};
      const deadline = Date.now() + ${timeoutMs};
      while (Date.now() < deadline) {
        if (!p.syncEngine.isSyncing() && p.syncState.lastSyncAt >= minSyncAt) {
          const file = app.vault.getAbstractFileByPath(target);
          const content = file && 'stat' in file ? await app.vault.read(file) : '';
          if (content.includes(snippet) && /\\^mi-[^\\s]+/.test(content)) {
            return { content, lastSyncAt: p.syncState.lastSyncAt };
          }
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('等待目标文件回写 ^mi-ID 超时');
    })()`,
    { timeoutMs: timeoutMs + 5_000 },
  );
}
