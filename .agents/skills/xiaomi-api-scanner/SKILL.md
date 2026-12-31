---
name: xiaomi-api-scanner
description: >-
  Discover new Xiaomi Todo/Notes internal APIs, track upstream open-source SDK
  updates (such as MYHealer/xiaomi-notes-sdk), and verify the live availability
  of existing TodoProviders via automated probing. Use when the user asks to
  check Xiaomi API health, sniff/discover new Xiaomi todo endpoints, sync
  upstream protocol changes, or update docs/xiaomi-api.md.
---

# 小米 API 扫描与探活（Xiaomi API Scanner）

本 Skill 用于保障 `obsidian-just-mitodo` 项目长期稳定运行，负责持续追踪小米待办内部 API 的演进、抓取上游开源项目的协议变更，并验证当前 `TodoProvider` 的可用性。

所有发现、上游基线与探活结果统一沉淀在仓库根目录的 `docs/xiaomi-api.md` 中。

> **行动边界**：本 Skill 仅更新 `docs/xiaomi-api.md` 并输出分析与改动建议；**不自动修改 `src/` 下的 `TodoProvider` 代码，也不擅自删除任何失效的 Provider**（修改代码或删除 Provider 前必须向用户汇报证据并取得确认）。

---

## 执行工作流

### 步骤 1：基线盘点（读取现有文档与 Provider 实现）

1. 检查 `docs/xiaomi-api.md` 是否存在：
   - 若不存在，参考 [doc-template.md](./references/doc-template.md) 准备新建该文档。
   - 若已存在，读取其中的「上游项目追踪表」与「Provider 健康状态总览」，记录各上游仓库的 `last_synced_commit` 与上次探活时间。
2. 读取 `docs/design.md`，并检查 `src/providers/` 下的全部实现（当前包含 `hyperconnect.ts`、`webcookie.ts` 以及共享模块 `todo-record.ts`、`xiaomi-auth.ts`），汇总当前已接入的 `TodoProvider` 清单、使用的域名、端点路径、加密签名方式及字段映射。

### 步骤 2：公开情报嗅探（发现新 API 与社区动态）

使用联网搜索（`search_web`）检索小米待办/笔记内部 API 的最新公开资料与开源项目：
- 推荐检索关键词组合：
  - `"noteapi.micloud.xiaomi.net" todo OR records`
  - `"xiaomi" "todo" internal api OR micloud todo github`
  - `"i.mi.com" xiaomi todo OR note api github`
  - `"MYHealer/xiaomi-notes-sdk"` 或相关小米云服务逆向项目
- 重点关注：
  1. 是否有新的官方/内部待办 API 通道（如移动端接口、PC HyperConnect 新版本、Web 新接口、AI/小爱接口等）；
  2. 是否有新的认证方式或区域域名变更；
  3. 是否有关于小米云端风控升级、接口废弃或返回格式变更的社区反馈。
- 对新发现的候选 API，评估其认证复杂度、移动端/Obsidian `requestUrl` 兼容性与字段完整度，记录到 `docs/xiaomi-api.md` 的「新发现的候选 API 与社区情报」章节。
- **Web SPA 实测抓包**：当公开资料滞后时，可直接通过内置浏览器访问 `https://i.mi.com/note#/` 并监听 XHR/fetch 请求（先由用户完成登录），实测捕获新版小米云服务网页端未公开的原生待办端点与字段结构。

### 步骤 3：上游项目追踪与差异抓取

针对 `docs/xiaomi-api.md`「上游项目追踪表」中的每个开源项目（默认包含 `MYHealer/xiaomi-notes-sdk`、`idootop/mi-note-export`、`nogiszd/xiaomi-note-exporter` 等，新发现的优质上游仓库也应纳入追踪）：

1. 通过 GitHub API 获取仓库最新提交记录（如 `curl -sS https://api.github.com/repos/<owner>/<repo>/commits?per_page=10`）。
2. 对比最新 commit SHA 与文档中记录的 `last_synced_commit`：
   - 若一致，标记「无上游更新」。
   - 若有新提交，检查 commit 列表与变更文件（重点关注认证、加解密、签名、Todo/Note 端点、字段结构与错误码相关文件），拉取相关源码细节。
3. 筛选与本项目 `TodoProvider` 相关的协议改动：
   - 将精确的端点变更、请求头/参数要求、响应结构或已知踩坑点更新到 `docs/xiaomi-api.md`；
   - 更新追踪表中的 `last_synced_commit` 与同步日期；
   - 若本仓库已有对应的 `TodoProvider` 代码实现，整理一份清晰的「待同步到代码层的改动建议」在最终报告中呈现给用户。

### 步骤 4：TodoProvider 可用性实测探活与失效研判

1. **运行内置探活脚本**（使用 Node.js 运行，需联网权限）：
   ```bash
   node .agents/skills/xiaomi-api-scanner/scripts/probe.mjs
   ```
   - 脚本默认读取项目根目录 `.env.local` 中的测试账号凭据，对每个 Provider 执行**完整读写闭环探活**（读列表 → 创建 `[API-PROBE]` 临时待办 → 验证读回 → `finally` 中立即删除清理）。
   - 若某通道返回 `401` 且 `.env.local` 中存有对应通道的独立 `passToken`（HyperConnect 为 `XIAOMI_PASS_TOKEN`，WebCookie 为 `XIAOMI_WEB_PASS_TOKEN`），脚本会自动调用 `scripts/auth.mjs` 执行**静默续期**并重试，无需重新扫码。
   - 如需仅排查只读接口或单个通道，可附加 `--read-only` 或 `--provider hyperconnect` / `--provider webcookie`。
2. **未配置凭据或 `passToken` 失效时的自动扫码引导（双通道严格隔离）**：
   - 若 `.env.local` 不存在、凭据缺失或静默续期失败，**按通道分别运行独立扫码**（严禁拿同一个 `passToken` 跨 `sid=micloud` 与 `sid=i.mi.com` 混换，否则会触发 `code: 70016` 吊销）：
     ```bash
     # 主通道（sid=micloud）
     node .agents/skills/xiaomi-api-scanner/scripts/auth.mjs --provider hyperconnect
     # 备用通道（sid=i.mi.com，原生网页待办 /todo/v1/user/records）
     node .agents/skills/xiaomi-api-scanner/scripts/auth.mjs --provider webcookie
     ```
   - 脚本动态读取 `package.json` 版本号拼接 `APP/Just MiTodo APPV/<package.json version> Chrome/144.0.7559.111`（避免纯自定义 UA 触发 `70036`，同时便于在发版后顺带验证最新版本号 UA；插件本体则在凭据中持久化登录时的 `userAgent` 以防升版掉登录），在 `127.0.0.1` 启动一次性二维码展示页并自动拉起浏览器，扫码确认后将对应通道的独立 `deviceId`、`passToken` 与凭据写入 `.env.local`。
   - 若当前环境无法交互扫码，则默认降级为**无凭据端点探活**（检查 DNS、TLS 与 HTTP 状态码，区分 `404/410` 下线与 `401/302` 正常鉴权）并记录降级结果。
3. **失效定性（临时 vs 永久）与处置协商**：
   - 当任一 Provider 探活失败时，结合脚本返回的 HTTP 状态码、业务错误码、重试结果以及上游仓库 Issues / 社区讨论，做出如下分级研判：
     - **Auth Expired（凭据过期）**：返回 `401`、登录重定向或 token 过期业务码，且社区无停服报告 → 提示用户刷新 `.env.local` 凭据后重测。
     - **Degraded（疑似临时故障）**：网络超时、DNS 瞬时波动、`429` 限流、`5xx` 服务端错误 → 记录告警并建议稍后重试。
     - **Broken / Suspected Permanent（疑似永久失效）**：端点持续返回 `404`/`410`、域名停用、协议发生不可逆加密/风控升级，或上游仓库 Issues 确认已下线 → **汇总完整证据，在最终回复中主动与用户商量是否废弃并删除该 `TodoProvider`**，绝不擅自删除。

### 步骤 5：更新文档与输出汇报

1. 按 [doc-template.md](./references/doc-template.md) 规范就地更新（或新建）`docs/xiaomi-api.md`，仅保留**当前最新状态**（不追加历史流水账，历史变更由 `git` 管理），确保包含：
   - 更新后的「上游项目追踪表」与最新 `last_synced_commit`；
   - 更新后的「Provider 当前健康状态总览」与本次探活时间、模式及实测结论；
   - 修订后的 API 协议规格、有效避坑结论与候选 API 情报。
2. 确认安全合规：绝不将 `.env.local` 中的任何真实 `serviceToken`、`ssecurity`、`Cookie`、`passToken` 写入 `docs/xiaomi-api.md` 或终端日志。
3. 向用户输出简明总结，包含：
   - 新发现的 API / 上游重要改动；
   - 各 Provider 探活结果与健康状态；
   - 若有未配置凭据的通道，给出明确的凭据配置引导；
   - 若有需要更新代码或疑似永久失效需要协商删除的 Provider，明确提出决策建议。
