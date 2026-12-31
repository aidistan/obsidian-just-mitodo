# AGENTS.md

本文件为 AI 编程助手提供 `obsidian-just-mitodo` 项目的结构索引、开发约束与常用命令。详细架构与协议规格见下方文档指针，请勿在此重复抄录。

## 项目定位

Obsidian 全平台插件（桌面端 + 移动端），实现小米待办与 Obsidian 单一专属笔记之间的三路合并双向同步，兼容 Obsidian Tasks 语法。

## 核心工程红线

1. **全平台兼容（`isDesktopOnly: false`）**：
   - `src/` 严禁引入任何 Node.js 内置模块（`crypto`、`fs`、`http`、`path` 等）。
   - 所有网络请求统一经由 Obsidian `requestUrl` 发起；加解密与签名使用 Web Crypto API（`crypto.subtle`）。
   - **Obsidian 运行时差异**：`requestUrl` 的 `res.headers['set-cookie']` 在 Electron 多 Cookie 响应下运行时为 `string[]`（尽管 TS 类型声明为 `string`），解析时必须大小写无关并同时兼容 `string` 与 `string[]`；插件调试日志须使用 `console.warn`（`console.debug` 在 DevTools 默认隐藏，且 `console.log`/`info` 不符合 `eslint-plugin-obsidianmd`）。
   - 仅桌面端可用的可选能力必须在运行时通过 `Platform.isDesktopApp` 与动态检查安全降级。
2. **凭据与安全隔离**：
   - 严禁将 `serviceToken`、`ssecurity`、`passToken`、`Cookie`、`i.mi.com_ph` 写入 `data.json`、Vault 笔记、文档或控制台日志。
   - 敏感凭据统一通过 `CredentialStore`（Obsidian Keychain `app.secretStorage`）管理。
3. **工具链规范**：
   - 使用 `pnpm` 管理依赖。
   - 遵循 `eslint-plugin-obsidianmd` 社区规范，提交前确保 `test`、`lint`、`build` 全部通过。
4. **配置与同步变更防返工红线**：
   - **全路径覆盖**：修改影响本地展示格式或同步行为的配置时，必须同时覆盖「新增写入」「远端更新（patch）」「无内容变更重排（reformat）」三条路径，确保用户改完配置点击同步即可生效。
   - **存量状态与增量态自检**：修改持久化结构（`data.json` / `SyncState`）或依赖远端字段时，必须显式处理「旧版快照缺失新字段 + 非空 `syncTag` 增量返回空变更」场景，必要时自动降级为一次全量回填。
   - **状态往返测试**：对开关或枚举配置，单元测试必须覆盖完整往返切换（如 `开 → 关 → 开`、格式 `A → B → A`）及旧快照升级用例，禁止仅测试空态首次同步。
5. **Obsidian Tasks 兼容约束**：
   - Tasks 从行尾向左解析元数据且仅原生跳过行尾 `^block-id`，任务锚点必须使用行尾 `^mi-<id>`（严禁在行尾放 HTML 注释或非 Tasks 语法）。
   - 本地截止日期仅写纯日期 `YYYY-MM-DD`（同步引擎内部保留小米端提醒时分），解析与序列化同时兼容 Emoji 与 Dataview 两种格式。

## 目录结构

```text
src/
  main.ts                    # 插件入口、命令注册、启动/定时/编辑防抖调度
  settings.ts                # 设置页（双通道切换、文件格式、同步范围、自动同步）
  types.ts                   # 领域模型、设置项默认值、SyncState 与 DryRun 类型
  i18n.ts                    # 中英文双语字典
  credentials.ts             # Obsidian Keychain 凭据管理与 Cookie 解析
  crypto.ts                  # Web Crypto AES-CBC / SHA-1 与轻量哈希
  providers/
    provider.ts              # TodoProvider 抽象接口与错误类型
    xiaomi-auth.ts           # 小米账号统一扫码登录与独立 passToken 静默续签
    todo-record.ts           # 原生小米待办实体与 subTodoEntities 共享解析/构造器
    hyperconnect.ts          # 主力通道（noteapi.micloud.xiaomi.net + 扫码登录/静默续签）
    webcookie.ts             # 备用通道（i.mi.com/todo/v1/user/records 原生待办 + 扫码登录/静默续签）
  parser/
    markdown-tasks.ts        # Markdown / Obsidian Tasks 双格式无损解析与局部替换器
    tasks-format.ts          # 运行时探测 Obsidian Tasks 插件格式（Emoji / Dataview）
  sync/
    engine.ts                # 三路合并双向同步引擎（含 dryRun、防重入、重试退避）
  ui/
    qr-login-modal.ts        # 双通道通用小米二维码扫码登录弹窗
    web-cookie-modal.ts      # Web Cookie 手动粘贴兜底弹窗
    dry-run-modal.ts         # 同步变更预览弹窗
tests/
  __mocks__/obsidian.ts      # Vitest 用的 Obsidian 轻量 Mock
  *.test.ts                  # 加解密、解析器、同步引擎、WebCookie 单元测试
  e2e/                       # 基于 Obsidian CLI + Vitest + obsidian-e2e 的端到端测试
docs/
  design.md                  # 架构、三路合并规则、字段映射与设置规格（唯一事实来源）
  xiaomi-api.md              # 小米内部 API 协议规格、上游追踪与健康状态（唯一事实来源）
  e2e-testing.md             # Obsidian CLI + Vitest 端到端测试指南（环境配置、运行方式与安全防护）
```

## 常用命令

```bash
# 安装依赖
pnpm install

# 单元测试（Vitest）
pnpm test

# 端到端测试（本机 Vault / CLI 路径在 .env.local 配置，详见 docs/e2e-testing.md）
pnpm run test:e2e
# 按需强制测试一次双通道完整扫码登录
pnpm run test:e2e:login

# 代码规范检查（ESLint + eslint-plugin-obsidianmd）
pnpm run lint

# 开发监听构建 / 生产构建（输出 main.js）
pnpm run dev
pnpm run build

# 小米 API 探活（需先按 .env.local.example 配置 .env.local 或加 --login 扫码）
node .agents/skills/xiaomi-api-scanner/scripts/probe.mjs
```

## 文档分工原则

- [README.md](./README.md)：面向用户与开发者的入口简介、安装与构建说明。
- [docs/design.md](./docs/design.md)：系统架构、同步规则、字段映射与设置项的当前规格。
- [docs/xiaomi-api.md](./docs/xiaomi-api.md)：小米 API 协议细节、上游开源基线与当前健康状态。
- [docs/e2e-testing.md](./docs/e2e-testing.md)：E2E 端到端测试前置条件、环境变量、套件说明与日常账号安全防护。
- 所有文档仅保留**当前最新状态**，历史变更记录统一由 `git` 管理。
