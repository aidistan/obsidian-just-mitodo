# 测试体系与验证规范

> 本文档是 `obsidian-just-mitodo` 测试分层、单元测试规范与端到端（E2E）测试的**唯一事实来源**。所有新功能、配置变更、协议适配与缺陷修复均须按本文档补齐对应层级的测试并通过四阶段校验流水线。

---

## 一、质量门禁与测试分层

本项目所有代码与文档变更遵循统一的校验流水线（本地提交前、CI 与发版均按此顺序执行，且 `pnpm test` 默认先对齐文档再跑单测）：

1. **文档对齐与单元测试（`pnpm test` = `pnpm run test:docs && pnpm run test:unit`）**：
   - `pnpm run test:docs`：校验站内相对链接无死链、配置项与命令 ID 与 [design.md](./design.md) 对齐、测试套件清单与本文档对齐、全仓库文档无凭据泄露；
   - `pnpm run test:unit`：运行全部离线单元测试。
2. **代码规范（`pnpm run lint`）**：执行 ESLint 与 `eslint-plugin-obsidianmd` 社区规范检查。
3. **编译构建（`pnpm run build`）**：执行 TypeScript 严格类型检查与 `esbuild` 生产产物打包（`main.js`）。
4. **端到端验证（`pnpm run test:e2e`）**：发版前或涉及 UI/双通道改动时，在真实 Obsidian 桌面端运行 E2E 测试。

### 测试金字塔与改动对照

| 测试层级 | 运行方式 | 验证目标与边界 | 必补测试的典型改动 |
| :--- | :--- | :--- | :--- |
| **文档对齐** | `pnpm run test:docs`（含在 `pnpm test` 中） | 规格文档与代码契约一致性、防死链、防凭据泄露 | 新增/修改配置项、命令、测试文件或文档路径 |
| **单元测试** | `pnpm run test:unit`（含在 `pnpm test` 中） | 纯逻辑、加解密、Markdown 双格式解析、三路合并决策、配置往返与快照升级、认证续签与安全守卫（离线快速，不依赖 Obsidian 进程） | 几乎所有 `src/` 逻辑改动、配置新增/修改、缺陷修复 |
| **E2E 端到端测试** | `pnpm run test:e2e` | 真实 Obsidian 桌面端插件加载、命令注册、设置页与弹窗交互、双通道真实云端读写闭环 | 插件入口/命令/设置页/弹窗改动、双通道同步与切换逻辑、发版前回归 |
| **线上 API 探活** | `node .agents/skills/xiaomi-api-scanner/scripts/probe.mjs` | 验证小米云端接口线上可用性与上游协议演进（详见 [xiaomi-api.md](./xiaomi-api.md)） | 小米协议报错、上游 SDK 更新、周期性健康巡检 |

---

## 二、单元测试规范与模块映射

常规单元测试位于 `tests/unit/`，基于 Vitest 运行（配置文件 [vitest.unit.config.ts](../vitest.unit.config.ts)，已自动排除 `tests/e2e/**`），使用轻量 Mock [tests/__mocks__/obsidian.ts](../tests/__mocks__/obsidian.ts) 模拟 Obsidian 运行时 API（`requestUrl`、`Notice`、`Modal`、`Platform`、`getLanguage` 等）。

### 现有单元测试套件清单

| 测试文件 | 核心覆盖范围与对应模块 |
| :--- | :--- |
| `auth-refresh.test.ts` | 双通道（`HyperConnect` / `WebCookie`）扫码登录、`deviceId`/`passToken` 严格隔离、UA 持久化与遇 `401` 静默续签（`src/providers/xiaomi-auth.ts`） |
| `credentials.test.ts` | Keychain 凭据读写、双通道隔离、`Set-Cookie`（兼容 `string` 与 `string[]`）解析与 Cookie 校验（`src/credentials.ts`） |
| `crypto.test.ts` | Web Crypto AES-CBC 加解密、SHA-1 签名、十六进制分帧响应解码与雪花大整数防精度丢失（`src/crypto.ts`） |
| `e2e-safety.test.ts` | E2E 运行时写保护守卫、白名单拦截与运行前后快照审计逻辑（`tests/e2e/helpers/safety.ts`） |
| `markdown-tasks.test.ts` | Emoji / Dataview 双格式解析与无损局部替换、行尾 `^mi-<id>` 与旧 `<!-- mi:<id> -->` 迁移、子待办/备注与私有元数据保留（`src/parser/markdown-tasks.ts`） |
| `sync-engine.test.ts` | 三路合并矩阵、并发冲突（Last-Write-Wins）、已完成范围回填、目标缺失保护、配置全路径重排与旧快照升级、防重入/重试退避（`src/sync/engine.ts`） |
| `webcookie.test.ts` | WebCookie 凭据解析与原生 `/todo/v1/user/records` CRUD、`previousETag`/`prevETag` 与冲突重试（`src/providers/webcookie.ts`、`src/providers/todo-record.ts`） |

### 强制测试设计要求

1. **配置全路径与往返覆盖**：凡涉及开关或枚举型配置（如 `writeCreatedDate`、`defaultTag`、`completedSyncScope`、Tasks `Emoji ↔ Dataview` 格式），单元测试必须覆盖**完整状态往返**（如 `开 → 关 → 开`、`A → B → A`）以及「新增写入 / 远端更新 / 无变更重排」三条路径，禁止仅测试空态首次同步。
2. **存量旧快照升级自检**：修改 `SyncState` / `SyncRecordSnapshot` 字段或依赖远端新字段时，必须补充「旧版快照缺失新字段 + 非空 `syncTag` 增量返回空变更」用例，验证自动降级全量回填生效。
3. **Obsidian 运行时差异模拟**：涉及 `requestUrl` 响应头解析的测试须同时覆盖 `set-cookie` 为 `string` 与 `string[]` 及大小写差异的场景。
4. **Mock 边界约束**：`tests/__mocks__/obsidian.ts` 仅模拟 Obsidian 宿主接口契约，禁止在 Mock 中塞入业务逻辑；新增单测套件后必须同步更新上表（`pnpm run test:docs` 会自动校验）。

---

## 三、E2E 端到端测试指南

[`tests/e2e/`](../tests/e2e/) 目录包含基于 **Obsidian CLI（v1.12+）+ Vitest + `obsidian-e2e`** 的端到端测试用例，用于在真实运行的 Obsidian 桌面端中验证 `just-mitodo` 插件的加载、命令注册与运行时行为。

### 前置条件

1. **安装 Obsidian 并启用 CLI**
   - 宿主版本要求：Obsidian CLI 需 **v1.12+**；本插件运行最低版本以 `manifest.json` 的 `minAppVersion`（当前 `1.13.0`）为准。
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

### 环境变量

可在仓库根目录的 `.env.local` 中配置（已在 `.gitignore` 中忽略，参考 [.env.local.example](../.env.local.example)），[vitest.e2e.config.ts](../vitest.e2e.config.ts) 会自动加载 `OBSIDIAN_*` 变量；命令行显式传入的环境变量优先级更高。

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `OBSIDIAN_VAULT` | `Obsidian Sandbox` | 目标测试 Vault 名称 |
| `OBSIDIAN_BIN` | `obsidian` | Obsidian CLI 可执行文件路径（如 Linux `/opt/Obsidian/obsidian-cli` 或 WSL `Obsidian.exe`） |
| `OBSIDIAN_LAUNCH_TIMEOUT_MS` | `10000` | 可选，自动拉起 Obsidian 后等待 CLI 就绪的超时时间（毫秒） |
| `OBSIDIAN_E2E_TEST_LOGIN` | 未设置 | 设为 `1` 时强制触发双通道真实扫码登录流程（用于按需验证完整登录链路） |

### E2E 测试套件说明

- `auth-login.e2e.test.ts`：双通道（HyperConnect & WebCookie）按需登录门禁、二维码弹窗真实拉取与渲染、WebCookie 粘贴弹窗校验、`data.json` 无凭据泄露校验。
- `smoke.e2e.test.ts`：插件加载与启用、重载零运行时报错、核心命令注册与 `reset-sync-state` 验证。
- `sync-providers.e2e.test.ts`：HyperConnect 与 WebCookie 双通道对称双向 CRUD 闭环，以及跨通道切换（自动清 `syncTag`）与一致性验证。
- `sync-features.e2e.test.ts`：字段双向映射与私有元数据无损保留、Dry-Run 预览弹窗交互、`sectionHeading`/`defaultTag`/`writeCreatedDate`/`deleteRemoteCompleted` 配置、编辑防抖与 5 秒自写入防回环、设置页 UI 联动。

### 运行 E2E 测试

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

### 自动启动与日常账号安全防护

- **自动检测与拉起 Obsidian**：`globalSetup` 会先检测目标 `OBSIDIAN_VAULT` 是否已打开并可由 CLI 连接；若未打开，会自动通过 `obsidian://open?vault=<vault>` URI 拉起目标 Vault 并等待就绪。仅当本次由 E2E 自动拉起时，测试结束后会通过 CLI 对目标 Vault 执行 `window.close()` 关闭测试窗口（不误杀正在运行的主力 Vault）；若原本已打开，则保持运行。
- **沙盒隔离**：E2E 测试使用独立沙盒目录 `__obsidian_e2e__`（定义于 [tests/e2e/helpers/obsidian.ts](../tests/e2e/helpers/obsidian.ts)），每个用例结束后自动清理沙盒临时文件并恢复插件 `settings` 与 `syncState`。
- **日常待办双保险防护（[tests/e2e/helpers/safety.ts](../tests/e2e/helpers/safety.ts)）**：
  - **运行时写保护守卫**：E2E 期间拦截 `hyperConnectProvider` / `webCookieProvider` 的 `createTodo` / `updateTodo` / `deleteTodo`，仅允许操作标题匹配 `[E2E-<label>-<ts>-<rand>]` 或本次新建 ID 白名单的待办，越权操作直接拦截报错。
  - **运行前后快照校验**：启动前（及首次扫码登录后）记录远端非 `[E2E-...]` 日常待办的 `id`、`title`、`completed` 基线快照；测试结束清理完成后重新比对，发现任何意外变更或残留待办未删净时打印详细 diff 并返回非零退出码。
- **Graceful Shutdown 兜底清理**：
  - 启动前自动扫描并清理上次异常崩溃残留的 `[E2E-...]` 待办；
  - 全局 `teardown` 与 `SIGINT`/`SIGTERM` 信号处理（支持二次 Ctrl+C 强制退出）统一兜底清理所有远端 `[E2E-...]` 待办、卸载写保护、删除 `__obsidian_e2e__` 目录并恢复插件原始配置。
- [vitest.e2e.config.ts](../vitest.e2e.config.ts) 已强制串行执行（`fileParallelism: false`、`maxWorkers: 1`），避免并发操作同一个 Obsidian Vault 产生状态冲突。

---

## 四、文档对齐校验（`pnpm run test:docs`）

根目录 [test-docs.mjs](../test-docs.mjs) 在本地、CI 与发版流程第一关自动执行 5 项校验：

1. **站内相对链接校验**：验证全仓库所有 `.md` 文件中的站内相对路径链接指向真实存在的文件或目录。
2. **设置项规格对齐**：验证 `src/types.ts` 中 `DEFAULT_SETTINGS` 的全部配置键名均已记录在 [design.md](./design.md)。
3. **命令 ID 规格对齐**：验证 `src/main.ts` 注册的全部命令 ID 均已记录在 [design.md](./design.md)。
4. **测试套件清单对齐**：验证 `tests/unit/**/*.test.ts` 与 `tests/e2e/*.e2e.test.ts` 全部测试文件名均已登记在本文档。
5. **敏感凭据防泄露**：扫描全仓库 `.md` 文件，拦截疑似真实 `serviceToken`、`ssecurity`、`passToken` 或 `i.mi.com_ph` 明文泄露。
