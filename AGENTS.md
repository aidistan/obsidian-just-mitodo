# AGENTS.md

本文件为 AI 编程助手提供 `obsidian-just-mitodo` 项目的文档优先治理协议、工程红线、结构索引与常用命令。详细规格与协议见 `docs/` 下各唯一事实来源文档，请勿在此重复抄录。

## 项目定位

Obsidian 全平台插件（桌面端 + 移动端），实现小米待办与 Obsidian 单一专属笔记之间的三路合并双向同步，兼容 Obsidian Tasks 语法。

## 文档优先（Doc-First）工作流

**文档是本项目的最高优先第一成员**，所有实现、开发与测试均须在 `docs/` 规格指导下进行：

1. **先读文档再动工**：任何需求、缺陷修复或重构，开始前必须先查阅对应的 `docs/` 规格文档。
2. **先改规格再改代码**：凡涉及功能行为、配置项、命令、协议字段或测试策略的变更，须先更新对应 `docs/` 规格，再按文档实现代码与补齐测试。
3. **完工自检（变更-文档对照表）**：

| 改动类型 | 必须同步更新的文档 |
| :--- | :--- |
| 同步规则、字段映射、配置项、命令、UI 弹窗、双语提示、安全模型 | [docs/design.md](./docs/design.md) |
| 小米 API 端点、认证流程、加解密签名、上游基线、Provider 探活状态 | [docs/xiaomi-api.md](./docs/xiaomi-api.md) |
| 单元测试套件、Mock 边界、E2E 用例、环境变量、安全防护与测试策略 | [docs/testing.md](./docs/testing.md) |
| 用户可见特性、安装方式、构建与基础用法 | [README.md](./README.md) |
| 发版流程、验证门禁、GitHub Actions 工作流 | [.agents/skills/release/SKILL.md](./.agents/skills/release/SKILL.md) |

## 核心工程红线

1. **全平台兼容（`isDesktopOnly: false`）**：
   - `src/` 严禁引入任何 Node.js 内置模块（`crypto`、`fs`、`http`、`path` 等）。
   - 所有网络请求统一经由 Obsidian `requestUrl` 发起；加解密与签名使用 Web Crypto API（`crypto.subtle`）。
   - **Obsidian 运行时差异**：`requestUrl` 的 `res.headers['set-cookie']` 在 Electron 多 Cookie 响应下运行时为 `string[]`（尽管 TS 类型声明为 `string`），解析时必须大小写无关并同时兼容 `string` 与 `string[]`；插件调试日志须使用 `console.warn`（`console.debug` 在 DevTools 默认隐藏，且 `console.log`/`info` 不符合 `eslint-plugin-obsidianmd`）。
   - 仅桌面端可用的可选能力必须在运行时通过 `Platform.isDesktopApp` 与动态检查安全降级。
2. **凭据与安全隔离**：
   - 严禁将 `serviceToken`、`ssecurity`、`passToken`、`Cookie`、`i.mi.com_ph` 写入 `data.json`、Vault 笔记、文档或控制台日志。
   - 敏感凭据统一通过 `CredentialStore`（Obsidian Keychain `app.secretStorage`）管理。
3. **工具链与质量门禁**：
   - 使用 `pnpm` 管理依赖，遵循 `eslint-plugin-obsidianmd` 社区规范。
   - 提交前按顺序通过校验：`pnpm test`（先执行 `test:docs` 文档对齐，再执行 `test:unit` 单元测试）→ `pnpm run lint`（代码规范）→ `pnpm run build`（类型与编译）。
4. **配置与同步变更防返工红线**：
   - **全路径覆盖与旧快照升级**：修改本地展示配置或 `SyncState` 时，必须按 [docs/design.md](./docs/design.md) 覆盖「新增 / 远端更新 / 无变更重排」三路径及旧快照自动回填，并按 [docs/testing.md](./docs/testing.md) 补齐完整状态往返与旧快照升级测试。
5. **Obsidian Tasks 兼容约束**：
   - Tasks 从行尾向左解析元数据且仅原生跳过行尾 `^block-id`，任务锚点必须使用行尾 `^mi-<id>`（严禁在行尾放 HTML 注释或非 Tasks 语法）。
   - 本地截止日期仅写纯日期 `YYYY-MM-DD`（同步引擎内部保留小米端提醒时分），解析与序列化同时兼容 Emoji 与 Dataview 两种格式。

## 目录结构

```text
src/
  main.ts                    # 极薄插件入口：依赖组装、生命周期与命令注册
  types.ts                   # 纯领域模型、DEFAULT_SETTINGS、DEFAULT_SYNC_STATE 与 DryRun 类型
  i18n.ts                    # 中英文双语字典
  markdown/
    tokens.ts                # Emoji / Dataview 双格式词法、日期/提醒/重复周期/Tag/Anchor 与标题清洗
    parser.ts                # 文档与 sectionHeading 区块扫描、任务树解析与内容哈希
    writer.ts                # 新任务序列化、无损局部 patch、配置变更 reformat 与 applyLineEdits
  sync/
    policy.ts                # 纯策略：路径/标题规范化、已完成范围与旧快照升级检测、防误删、提醒时分保留
    planner.ts               # 纯三路合并决策引擎（dryRun 与正式同步共享）
    retry.ts                 # 指数退避重试与错误分类
    engine.ts                # 瘦同步协调器（互斥锁、自写入防回环、节流执行与快照落盘）
  providers/
    provider.ts              # TodoProvider 抽象接口与错误类型
    crypto.ts                # Web Crypto AES-CBC / SHA-1、deviceId / uDevId 与轻量哈希
    framing.ts               # 小米响应分帧解码、解密与雪花大整数防精度丢失 JSON 解析
    auth.ts                  # 小米账号统一扫码登录与独立 passToken 静默续签
    record-codec.ts          # 原生小米待办实体与 subTodoEntities 共享解析/构造器
    shared.ts                # 双通道共享分页护栏、create 结果合并、eTag 冲突重试与单飞刷新锁
    hyperconnect.ts          # 主力通道（noteapi.micloud.xiaomi.net + 扫码登录/静默续签）
    webcookie.ts             # 备用通道（i.mi.com/todo/v1/user/records 原生待办 + 扫码登录/静默续签）
  obsidian/
    credentials.ts           # Obsidian Keychain 凭据管理与 Cookie 解析/脱敏
    vault-adapter.ts         # TargetFileAdapter 的 Obsidian Vault 读写实现
    tasks-format.ts          # 运行时探测 Obsidian Tasks 插件格式（Emoji / Dataview）
    scheduler.ts             # 启动延迟、定时轮询与编辑防抖调度器
  ui/
    settings-tab.ts          # 设置页（双通道切换、文件格式、同步范围、自动同步）
    qr-login-modal.ts        # 双通道通用小米二维码扫码登录弹窗
    web-cookie-modal.ts      # Web Cookie 手动粘贴兜底弹窗
    dry-run-modal.ts         # 同步变更预览弹窗
test/
  mocks/obsidian.ts          # Vitest 用的 Obsidian 轻量 Mock
  unit/                      # 与 src/ 严格镜像的单元测试套件及 helpers/（详见 docs/testing.md）
  e2e/                       # 基于 Obsidian CLI + Vitest + obsidian-e2e 的端到端测试
docs/
  design.md                  # 最高优先产品与架构设计规格（唯一事实来源）
  xiaomi-api.md              # 小米内部 API 协议规格、上游追踪与探活状态（唯一事实来源）
  testing.md                 # 测试分层、单元测试规范、E2E 指南与文档校验（唯一事实来源）
test-docs.mjs                # 文档对齐自动化校验脚本（pnpm run test:docs）
```

## 常用命令

```bash
# 安装依赖
pnpm install

# 1. 文档对齐 + 单元测试（test 默认串行执行 test:docs && test:unit）
pnpm test
pnpm run test:docs
pnpm run test:unit

# 2. 代码规范检查（ESLint + eslint-plugin-obsidianmd）
pnpm run lint

# 3. 开发监听构建 / 生产构建（输出 main.js）
pnpm run dev
pnpm run build

# 4. 端到端测试（详见 docs/testing.md）
pnpm run test:e2e
pnpm run test:e2e:login

# 小米 API 探活（需先按 .env.local.example 配置 .env.local 或独立扫码）
node .agents/skills/xiaomi-api-scanner/scripts/probe.mjs
```

## 文档分工原则

- [README.md](./README.md)：面向普通插件用户的中英双语简介、安装与基础用法。
- [docs/design.md](./docs/design.md)：系统架构、同步规则、配置重排、字段映射、UI 弹窗与安全规格。
- [docs/xiaomi-api.md](./docs/xiaomi-api.md)：小米 API 协议细节、上游开源基线与当前健康状态。
- [docs/testing.md](./docs/testing.md)：测试分层、单元测试规范、E2E 前置与日常账号安全防护、文档对齐校验。
- 所有文档仅保留**当前最新状态**，历史变更记录统一由 `git` 管理。
