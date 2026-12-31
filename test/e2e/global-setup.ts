import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createObsidianClient } from 'obsidian-e2e';
import type { PluginPersistedData } from '../../src/types';
import {
  evaluateTeardownAudit,
  formatSafetyAuditReport,
  initializeE2eSafetyBaseline,
  runGracefulTeardownInObsidian,
  SANDBOX_ROOT,
} from './helpers/safety';

const DEFAULT_LAUNCH_TIMEOUT_MS = 10_000;
const LAUNCH_POLL_INTERVAL_MS = 1_000;
const PROBE_TIMEOUT_MS = 5_000;

interface ProbeResult {
  connected: boolean;
  cliDisabled?: boolean;
  spawnError?: string;
  timedOut?: boolean;
  output: string;
  status: number | null;
}

function isObsidianProcessRunning(): boolean {
  if (process.platform === 'win32') {
    const res = spawnSync('tasklist', ['/FI', 'IMAGENAME eq Obsidian.exe'], {
      encoding: 'utf8',
      timeout: 3_000,
    });
    return Boolean(res.stdout && /Obsidian\.exe/i.test(res.stdout));
  }
  // Exact process-name match (`-x`) avoids matching vitest/node processes in
  // directories like `obsidian-just-mitodo`.
  const res = spawnSync('pgrep', ['-x', '-i', 'obsidian'], {
    encoding: 'utf8',
    timeout: 3_000,
  });
  if (res.error) {
    // If pgrep is unavailable, assume running and let CLI probe decide.
    return true;
  }
  return res.status === 0 && Boolean(res.stdout?.trim());
}

function probeVaultConnection(bin: string, vault: string): ProbeResult {
  const result = spawnSync(bin, [`vault=${vault}`, 'eval', 'code=1'], {
    encoding: 'utf8',
    timeout: PROBE_TIMEOUT_MS,
  });

  if (result.error) {
    const errCode = (result.error as { code?: string }).code;
    if (errCode === 'ETIMEDOUT') {
      return {
        connected: false,
        timedOut: true,
        output: result.error.message,
        status: result.status,
      };
    }
    return {
      connected: false,
      spawnError: result.error.message,
      output: '',
      status: result.status,
    };
  }

  const combined = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
  if (/Command line interface is not enabled/i.test(combined)) {
    return {
      connected: false,
      cliDisabled: true,
      output: combined,
      status: result.status,
    };
  }

  if (result.status === 0 && combined.includes('1')) {
    return {
      connected: true,
      output: combined,
      status: result.status,
    };
  }

  return {
    connected: false,
    output: combined,
    status: result.status,
  };
}

function resolveLinuxObsidianAppBin(cliBin: string): string {
  const base = path.basename(cliBin);
  if (base === 'obsidian-cli') {
    const sibling = path.join(path.dirname(cliBin), 'obsidian');
    if (fs.existsSync(sibling)) {
      return sibling;
    }
    return 'obsidian';
  }
  return cliBin;
}

function launchObsidianVault(cliBin: string, vault: string): void {
  const uri = `obsidian://open?vault=${encodeURIComponent(vault)}`;

  let command: string;
  let args: string[];

  if (process.platform === 'darwin') {
    command = 'open';
    args = [uri];
  } else if (process.platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', uri];
  } else {
    // On Linux / WSL2, invoke the local Obsidian binary directly instead of
    // xdg-open so WSL2 does not forward the obsidian:// URI to Windows Obsidian.
    command = resolveLinuxObsidianAppBin(cliBin);
    args = [uri];
  }

  const child = spawn(command, args, {
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', (err) => {
    console.warn(
      `[E2E] 启动 Obsidian 命令 (${command} ${uri}) 失败: ${err.message}`,
    );
  });
  child.unref();
}

function closeVaultWindow(bin: string, vault: string): void {
  // Schedule window.close() slightly asynchronously so the CLI IPC can reply
  // cleanly before Electron tears down the window.
  spawnSync(
    bin,
    [
      `vault=${vault}`,
      'eval',
      'code=(setTimeout(() => window.close(), 150), "closing")',
    ],
    {
      encoding: 'utf8',
      timeout: 10_000,
    },
  );
}

export default async function globalSetup(): Promise<() => Promise<void>> {
  const bin = process.env.OBSIDIAN_BIN || 'obsidian';
  const vault = process.env.OBSIDIAN_VAULT || 'Obsidian Sandbox';
  const launchTimeoutMs = Number(
    process.env.OBSIDIAN_LAUNCH_TIMEOUT_MS || DEFAULT_LAUNCH_TIMEOUT_MS,
  );

  let launchedByE2e = false;

  // 1. Check whether target vault is already open; auto-launch if not.
  //    Avoid calling `obsidian` CLI while no Obsidian process is running, because
  //    `/usr/bin/obsidian` launches the GUI in the foreground and blocks until timeout.
  let probe: ProbeResult = isObsidianProcessRunning()
    ? probeVaultConnection(bin, vault)
    : {
        connected: false,
        output: 'Obsidian process is not running',
        status: null,
      };

  if (probe.spawnError) {
    throw new Error(
      `[E2E 预检失败] 无法执行 Obsidian CLI (${bin}): ${probe.spawnError}\n` +
        '请确认已安装 Obsidian v1.12+ 并正确配置 OBSIDIAN_BIN。',
    );
  }
  if (probe.cliDisabled) {
    throw new Error(
      '[E2E 预检失败] Obsidian 命令行界面（CLI）尚未启用。\n' +
        '请在 Obsidian 中打开「设置 → 通用 → 高级」，启用「命令行界面（Command line interface）」后重试。',
    );
  }

  if (!probe.connected) {
    console.warn(
      `[E2E] 未检测到已打开 Vault "${vault}" 的 Obsidian，正在通过 obsidian:// URI 自动启动...`,
    );
    const wasRunningBeforeLaunch = isObsidianProcessRunning();
    launchObsidianVault(bin, vault);
    launchedByE2e = true;

    const deadline = Date.now() + launchTimeoutMs;

    // If Obsidian was not running at all, wait for the main process to appear
    // and initialize its single-instance IPC socket before probing via CLI.
    if (!wasRunningBeforeLaunch) {
      while (Date.now() < deadline && !isObsidianProcessRunning()) {
        await sleep(500);
      }
      if (isObsidianProcessRunning()) {
        await sleep(2_000);
      }
    }

    while (Date.now() < deadline) {
      probe = probeVaultConnection(bin, vault);
      if (probe.spawnError) {
        throw new Error(
          `[E2E 预检失败] 无法执行 Obsidian CLI (${bin}): ${probe.spawnError}\n` +
            '请确认已安装 Obsidian v1.12+ 并正确配置 OBSIDIAN_BIN。',
        );
      }
      if (probe.cliDisabled) {
        throw new Error(
          '[E2E 预检失败] Obsidian 已启动，但命令行界面（CLI）尚未启用。\n' +
            '请在 Obsidian 中打开「设置 → 通用 → 高级」，启用「命令行界面（Command line interface）」后重试。',
        );
      }
      if (probe.connected) {
        break;
      }
      await sleep(LAUNCH_POLL_INTERVAL_MS);
    }

    if (!probe.connected) {
      throw new Error(
        `[E2E 预检失败] 自动启动 Obsidian 后在 ${Math.round(launchTimeoutMs / 1000)}s 内仍未能连接到 Vault "${vault}"（exit=${String(probe.status)}）。\n` +
          `原始输出: ${probe.output || '(空)'}\n` +
          '请确认目标 Vault 已在 Obsidian 中注册、已启用 CLI，且 OBSIDIAN_BIN 指向有效的 Obsidian 可执行文件。',
      );
    }

    console.warn(`[E2E] 已成功连接自动启动的 Obsidian Vault "${vault}"。`);
  }

  // 2. Verify plugin is installed in the target vault (poll briefly if freshly launched)
  const pluginDeadline = Date.now() + (launchedByE2e ? 15_000 : 1_000);
  let pluginInstalled = false;
  while (Date.now() <= pluginDeadline) {
    const pluginCheck = spawnSync(
      bin,
      [
        `vault=${vault}`,
        'eval',
        'code=JSON.stringify({ installed: Boolean(app.plugins?.manifests?.["just-mitodo"]), enabled: Boolean(app.plugins?.plugins?.["just-mitodo"]) })',
      ],
      { encoding: 'utf8', timeout: 15_000 },
    );
    const pluginOut = `${pluginCheck.stdout ?? ''}\n${pluginCheck.stderr ?? ''}`;
    if (pluginOut.includes('"installed":true')) {
      pluginInstalled = true;
      break;
    }
    if (!launchedByE2e) break;
    await sleep(500);
  }

  if (!pluginInstalled) {
    if (launchedByE2e) {
      closeVaultWindow(bin, vault);
    }
    throw new Error(
      `[E2E 预检失败] 目标 Vault "${vault}" 中未检测到插件 just-mitodo。\n` +
        '请先运行 pnpm run build，并将 main.js、manifest.json、styles.css 复制或软链到 <vault>/.obsidian/plugins/just-mitodo/，关闭安全模式并启用插件。',
    );
  }

  // 3. Initialize safety baseline: snapshot plugin data, install write-protection
  //    guard, pre-clean stale [E2E-...] todos, and snapshot non-E2E user todos.
  const client = createObsidianClient({ vault, bin });
  let baselinePluginData: PluginPersistedData | null = null;

  try {
    const initResult = await initializeE2eSafetyBaseline(client);
    baselinePluginData = initResult.baselinePluginData;

    if (initResult.preCleaned.length > 0) {
      console.warn(
        `[E2E 安全预清理] 已自动清理上次残留的 ${initResult.preCleaned.length} 条测试待办。`,
      );
    }
    if (initResult.preCleanErrors.length > 0) {
      for (const err of initResult.preCleanErrors) {
        console.warn(`[E2E 安全预清理警告][${err.provider}] ${err.message}`);
      }
    }
    if (initResult.capturedProviders.length > 0) {
      console.warn(
        `[E2E 安全基线] 已为通道 [${initResult.capturedProviders.join(', ')}] 启用运行时写保护并记录日常待办快照。`,
      );
    }
  } catch (err) {
    if (launchedByE2e) {
      closeVaultWindow(bin, vault);
    }
    throw err;
  }

  // 4. Register idempotent graceful shutdown for both normal teardown & signals
  let shutdownPromise: Promise<string | null> | null = null;
  let forceExitArmed = false;

  const performGracefulShutdown = async (
    reason: 'teardown' | 'SIGINT' | 'SIGTERM',
  ): Promise<string | null> => {
    if (shutdownPromise) return shutdownPromise;

    shutdownPromise = (async () => {
      if (reason !== 'teardown') {
        console.warn(
          `\n[E2E Graceful Shutdown] 收到 ${reason}，正在清理残留测试待办并恢复环境（再次按 Ctrl+C 可强制退出）...`,
        );
      }

      let auditFailureReport: string | null = null;

      try {
        const teardownResult = await runGracefulTeardownInObsidian(
          client,
          baselinePluginData,
          SANDBOX_ROOT,
        );
        const audit = evaluateTeardownAudit(teardownResult);

        if (audit.cleanedCount > 0) {
          console.warn(
            `[E2E Graceful Shutdown] 兜底清理了 ${audit.cleanedCount} 条残留测试待办。`,
          );
        }

        if (audit.hasIssues) {
          auditFailureReport = formatSafetyAuditReport(audit);
          console.error(auditFailureReport);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        auditFailureReport = `[E2E Graceful Shutdown 异常] 兜底清理或快照校验执行失败: ${msg}`;
        console.error(auditFailureReport);
      } finally {
        if (launchedByE2e) {
          console.warn(
            `[E2E Graceful Shutdown] 正在关闭本次自动启动的 Obsidian Vault "${vault}" 窗口...`,
          );
          closeVaultWindow(bin, vault);
        }
      }

      return auditFailureReport;
    })();

    return shutdownPromise;
  };

  const handleSignal = (signal: 'SIGINT' | 'SIGTERM'): void => {
    if (forceExitArmed) {
      console.warn(`\n[E2E] 收到二次 ${signal}，立即强制退出。`);
      process.exit(signal === 'SIGINT' ? 130 : 143);
    }
    forceExitArmed = true;
    void performGracefulShutdown(signal).then((auditFailureReport) => {
      const exitCode = auditFailureReport
        ? 1
        : signal === 'SIGINT'
          ? 130
          : 143;
      process.exit(exitCode);
    });
  };

  const onSigint = (): void => handleSignal('SIGINT');
  const onSigterm = (): void => handleSignal('SIGTERM');

  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);

  return async () => {
    process.off('SIGINT', onSigint);
    process.off('SIGTERM', onSigterm);

    const auditFailureReport = await performGracefulShutdown('teardown');
    if (auditFailureReport) {
      throw new Error(auditFailureReport);
    }
  };
}
