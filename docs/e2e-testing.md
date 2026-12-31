# E2E 端到端测试指南

[`tests/e2e/`](../tests/e2e/) 目录包含基于 **Obsidian CLI（v1.12+）+ Vitest + `obsidian-e2e`** 的端到端测试用例，用于在真实运行的 Obsidian 桌面端中验证 `just-mitodo` 插件的加载、命令注册与运行时行为。

## 前置条件

1. **安装 Obsidian v1.12+ 并启用 CLI**
   - 在 Obsidian 中打开 **设置 -> 通用 -> 高级**，开启 **命令行界面（Command line interface）**，并完成终端 CLI 配置。
   - 在终端执行 `obsidian --version` 确认可正常调用（Linux `.deb` 安装包通常需将 `OBSIDIAN_BIN` 指向可执行文件旁的 `obsidian-cli`，例如 `/opt/Obsidian/obsidian-cli`）。
2. **准备测试 Vault 并关联插件产物**
   - 创建或准备一个测试用 Vault（默认名称为 `Obsidian Sandbox`，请勿指向日常主力 Vault），并在 Obsidian 中保持打开状态、关闭安全模式（允许第三方插件）。
   - 先运行 `pnpm run build` 生成最新 `main.js`。
   - 将仓库根目录的 `main.js`、`manifest.json`、`styles.css` 复制或软链到：
     ```text
     <test-vault>/.obsidian/plugins/just-mitodo/
     ```
   - 在该 Vault 中启用 **Just MiTodo** 插件。

## 环境变量

可在仓库根目录的 `.env.local` 中配置（已在 `.gitignore` 中忽略，参考 `.env.local.example`），`vitest.e2e.config.ts` 会自动加载 `OBSIDIAN_*` 变量；命令行显式传入的环境变量优先级更高。

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `OBSIDIAN_VAULT` | `Obsidian Sandbox` | 目标测试 Vault 名称 |
| `OBSIDIAN_BIN` | `obsidian` | Obsidian CLI 可执行文件路径（如 Linux `/opt/Obsidian/obsidian-cli` 或 WSL `Obsidian.exe`） |
| `OBSIDIAN_LAUNCH_TIMEOUT_MS` | `10000` | 可选，自动拉起 Obsidian 后等待 CLI 就绪的超时时间（毫秒） |
| `OBSIDIAN_E2E_TEST_LOGIN` | 未设置 | 设为 `1` 时强制触发双通道真实扫码登录流程（用于按需验证完整登录链路） |

## 测试套件说明

- `auth-login.e2e.test.ts`：双通道（HyperConnect & WebCookie）按需登录门禁、二维码弹窗真实拉取与渲染、WebCookie 粘贴弹窗校验、`data.json` 无凭据泄露校验。
- `smoke.e2e.test.ts`：插件加载与启用、重载零运行时报错、核心命令注册与 `reset-sync-state` 验证。
- `sync-providers.e2e.test.ts`：HyperConnect 与 WebCookie 双通道对称双向 CRUD 闭环，以及跨通道切换（自动清 `syncTag`）与一致性验证。
- `sync-features.e2e.test.ts`：字段双向映射与私有元数据无损保留、Dry-Run 预览弹窗交互、`sectionHeading`/`defaultTag`/`writeCreatedDate`/`deleteRemoteCompleted` 配置、编辑防抖与 5 秒自写入防回环、设置页 UI 联动。

## 运行测试

```bash
# 1. 构建最新插件产物
pnpm run build

# 2. 运行全部 E2E 测试（默认复用 Keychain 中已登录的双通道凭据；缺失或失效时自动弹出扫码一次）
pnpm run test:e2e

# 3. 按需强制测试一次双通道完整扫码登录流程
pnpm run test:e2e:login

# 4. 指定自定义 Vault / CLI 路径运行
OBSIDIAN_VAULT=my-test-vault OBSIDIAN_BIN=/opt/Obsidian/obsidian-cli pnpm run test:e2e
```

## 自动启动与日常账号安全防护

- **自动检测与拉起 Obsidian**：`globalSetup` 会先检测目标 `OBSIDIAN_VAULT` 是否已打开并可由 CLI 连接；若未打开，会自动通过 `obsidian://open?vault=<vault>` URI 拉起目标 Vault 并等待就绪。仅当本次由 E2E 自动拉起时，测试结束后会通过 CLI 对目标 Vault 执行 `window.close()` 关闭测试窗口（不误杀正在运行的主力 Vault）；若原本已打开，则保持运行。
- **沙盒隔离**：E2E 测试使用独立沙盒目录 `__obsidian_e2e__`（定义于 [tests/e2e/helpers/obsidian.ts](../tests/e2e/helpers/obsidian.ts)），每个用例结束后自动清理沙盒临时文件并恢复插件 `settings` 与 `syncState`。
- **日常待办双保险防护（[tests/e2e/helpers/safety.ts](../tests/e2e/helpers/safety.ts)）**：
  - **运行时写保护守卫**：E2E 期间拦截 `hyperConnectProvider` / `webCookieProvider` 的 `createTodo` / `updateTodo` / `deleteTodo`，仅允许操作标题匹配 `[E2E-<label>-<ts>-<rand>]` 或本次新建 ID 白名单的待办，越权操作直接拦截报错。
  - **运行前后快照校验**：启动前（及首次扫码登录后）记录远端非 `[E2E-...]` 日常待办的 `id`、`title`、`completed` 基线快照；测试结束清理完成后重新比对，发现任何意外变更或残留待办未删净时打印详细 diff 并返回非零退出码。
- **Graceful Shutdown 兜底清理**：
  - 启动前自动扫描并清理上次异常崩溃残留的 `[E2E-...]` 待办；
  - 全局 `teardown` 与 `SIGINT`/`SIGTERM` 信号处理（支持二次 Ctrl+C 强制退出）统一兜底清理所有远端 `[E2E-...]` 待办、卸载写保护、删除 `__obsidian_e2e__` 目录并恢复插件原始配置。
- 配置文件 [vitest.e2e.config.ts](../vitest.e2e.config.ts) 已强制串行执行（`fileParallelism: false`、`maxWorkers: 1`），避免并发操作同一个 Obsidian Vault 产生状态冲突。
- 常规单元测试 `pnpm test` 已排除 `tests/e2e/**`，不会受 Obsidian 运行状态影响。
