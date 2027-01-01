# Obsidian 插件 `just-mitodo` 设计规格文档

> 本文档是本项目的**最高优先级产品与架构设计规格**（唯一事实来源），所有功能开发、配置调整、UI 交互与测试验收均以此为准；涉及行为或配置变更前，须先更新本文档规格再实施代码与测试。小米内部 API 的具体端点、加解密链与探活状态见 [xiaomi-api.md](./xiaomi-api.md)，测试分层与验证规范见 [testing.md](./testing.md)。

---

## 一、定位与能力边界

* **产品定位**：运行于 Obsidian 桌面端（Windows / macOS / Linux）与移动端（iOS / Android）的双向同步插件（`isDesktopOnly: false`），将**小米待办**与 Obsidian 中指定的**单一专属笔记**进行增量双向同步，并兼容 **Obsidian Tasks** 语法。
* **核心边界**：
  * **支持**：双端新增/修改/完成状态切换/双向删除、主/子待办与备注、提醒日期/时分、5 类重复周期、创建时间、Dry-run 预览、双通道互备、Obsidian Keychain 安全存储。
  * **不做（Non-Goals）**：不扫描全 Vault 任意笔记；不替代 Obsidian Tasks 的查询与视图渲染。

---

## 二、总体架构与双通道抽象

所有网络请求统一经由 Obsidian 内置 `requestUrl` 发起，加解密基于标准 Web Crypto API，零 Node 内置模块依赖，全平台原生兼容。

```mermaid
flowchart TB
    UI[src/main.ts / src/ui/* / src/obsidian/scheduler.ts] --> Engine[src/sync/* 三路合并引擎]
    Engine --> Markdown[src/markdown/* 无损解析与局部替换器]
    Markdown --> Vault[src/obsidian/vault-adapter.ts / MiTodo.md]
    Engine --> State[同步基线快照 data.json]
    Engine --> Provider[src/providers/provider.ts 抽象接口]
    Provider --> P1[主力通道: HyperConnectProvider]
    Provider --> P2[备用通道: WebCookieProvider]
    P1 --> Keychain[src/obsidian/credentials.ts / Keychain]
    P2 --> Keychain
```

### `TodoProvider` 抽象与双通道分工

统一接口定义于 `src/providers/provider.ts`：`isAuthenticated()`、`fetchChanges(syncTag?)`、`createTodo(input)`、`updateTodo(input)`、`deleteTodo(id, tag)`。

* **主力通道（`HyperConnectProvider`）**：对接 `noteapi.micloud.xiaomi.net`，通过插件内二维码弹窗扫码登录（`sid=micloud`），支持原生 `syncToken` 增量游标、完整待办字段与基于独立 `passToken` 的遇 401 自动静默续签。
* **备用通道（`WebCookieProvider`）**：对接 `i.mi.com/todo/v1/user/records` 原生网页待办接口，支持插件内全平台二维码扫码登录（独立 `sid=i.mi.com` + 遇 401 自动静默续签）以及全端手动粘贴 Cookie 兜底，与主力通道共享同一套原生待办实体映射（完整支持提醒、重复周期与子待办）、`SyncState` 与同步引擎；两个通道的凭据与 `deviceId`/`passToken` 严格隔离，切换通道时自动清空 `syncTag`。

具体协议端点、加解密签名及避坑契约请参阅 [xiaomi-api.md](./xiaomi-api.md)。

---

## 三、三路合并双向同步引擎

### 1. 任务锚定与基线快照

* **唯一标识锚点**：每条已同步主任务行尾写入 Obsidian 原生 Block ID `^mi-<id>`（Obsidian Tasks 原生跳过行尾 `^block-id`，阅读视图自动隐藏；解析器同时向后兼容旧版 `<!-- mi:<id> -->` 注释并在更新时自动迁移）；缩进子任务行（4 空格或 Tab）与缩进普通列表行作为子待办与备注归属其下。
* **基线快照（`data.json` → `syncState`）**：记录 `syncTag`、`lastSyncAt`、`appliedDefaultTag`、`syncedTargetFilePath`、`syncedSectionHeading`、`syncedCompletedScope`、`syncedCompletedSinceDate` 与 `records[id]`（含 `tag`/`eTag`、`title`、`completed`、`dueAt`、`recurrence`、`createdAt`、`subtasksHash`、`contentHash`、`remoteUpdatedAt`、`localUpdatedAt` 及可选轻量远端非内容元数据 `remoteMeta?: { folderId?, colorLabel?, customSortId? }`，用于增量更新时保留小米端分组、颜色与自定义排序）。

### 2. 三路变更判定矩阵

每次同步读取 **本地文件（Local）**、**小米云端（Remote）** 与 **上次快照（Base）** 执行判定：

| Local | Remote | Base | 判定结果 | 执行动作 |
| :--- | :--- | :--- | :--- | :--- |
| 存在（无 `^mi-ID`） | 不存在 | 不存在 | **Obsidian 新增** | 推送创建 → 回写 `^mi-ID` → 写入快照 |
| 存在（有 `^mi-ID`） | 不存在 | 不存在（全量同步） | **孤儿锚点重建** | 保守防误删：推送创建新任务 → 替换行尾为新 `^mi-ID` → 写入快照（Dry-run 显式标注） |
| 存在（有 `^mi-ID`） | 不存在 | 存在 | **小米端已删除** | 若本地无改则移除本地任务并清快照；若本地有改则保留本地并重建远端 |
| 不存在 | 存在 | 不存在 | **小米端新增** | 按已完成范围策略过滤 → 写入本地（附 `^mi-ID`） → 写入快照 |
| 不存在 | 存在 | 存在 | **Obsidian 端已删除** | 若远端有改则恢复本地；否则受已完成保护开关约束决定是否删除云端 |
| 有变化 | 无变化 | 存在 | **Obsidian 修改** | 推送最新字段到小米 → 更新快照 |
| 无变化 | 有变化 | 存在 | **小米端修改** | 局部更新本地对应行（保留私有元数据） → 更新快照 |
| 有变化 | 有变化 | 存在 | **双端并发冲突** | Last-Write-Wins（对比 `remote.updatedAt` 与本地文件 `mtime`），保留较新方并弹出 `Notice` |

### 3. 范围控制、防重入与容错

* **已完成任务策略与自动回填**：支持 `incomplete-only`（默认）、`since-date`（指定起始日期 `YYYY-MM-DD`，设置页采用原生日期选择器 `<input type="date">` 并在变更 / 关闭设置页时提交）、`all`（全量历史）；并提供 `deleteRemoteCompleted` 开关防止 Obsidian 归档移除已完成项时误删云端记录。当放宽同步范围或调早起始日期时，设置层会静默清空 `syncTag`（保留 `records` 基线），同步引擎（含 `dryRun`）同时基于 `syncedCompletedScope` / `syncedCompletedSinceDate` 自检放宽与旧快照升级，自动降级为一次全量拉取以回填历史已完成项；收窄范围仅影响后续新拉取，不删除本地已同步记录。
* **目标变更与缺失防误删保护**：`targetFilePath` 默认为空（未配置）；未配置时跳过同步——手动同步、预览（直接拦截不打开弹窗）、登录后触发与启动自动同步弹出 `Notice` 提示先配置「MiTodo 同步文件路径」，后台定时轮询与编辑防抖静默跳过。设置页中 `targetFilePath` 采用 Obsidian 1.13 原生声明式 `file` 文件选择控件（过滤 `.md` 文件，仅允许选择 Vault 中已存在的 Markdown 文件，支持清空）；`sectionHeading` 在 `targetFilePath` 为空时自动隐藏，选定文件后显示并提供基于当前目标文件 `metadataCache` 的标题自动补全，采用选中 / 失焦（`blur`）/ 回车（`Enter`）/ 关闭设置页（`hide` 串行提交）统一提交。任一目标发生实质变更时自动取消编辑防抖并重置 `syncState`。若用户在 Obsidian 内直接重命名或移动当前同步文件，插件通过 `vault.on('rename')` 自动跟随更新 `targetFilePath` 与 `syncedTargetFilePath` 并保留已有基线（不触发 `fileMissing` 重建）。当路径非空时，同步引擎（含 `dryRun`）同步前同时自检目标路径/标题是否与基线一致、以及目标文件或指定标题区块是否缺失，一旦触发即自动降级为空基线全量拉取并按需重建文件，避免误删云端待办。
* **Dry-run 预览**：`engine.dryRun()` 复用同一套判定逻辑，仅计算并返回变更清单，不写远端、不改文件、不更新快照。
* **防重入、写回保护与状态代际隔离**：
  * 同步互斥锁阻止并发执行；写回本地文件时通过 `vault.process` 原子写回并记录最终写入内容的哈希与 5 秒抑制窗口，`vault.on('modify')` 检测到自写入即跳过。
  * **TOCTOU 写回保护**：若同步网络请求期间目标文件被外部修改，写回阶段重解析最新文件内容，按 `^mi-<id>` 重定位常规更新/删除、按原行文本匹配保底回写新建锚点、按最新标题区块末尾追加新任务；未能重定位的常规编辑跳过覆盖、回滚对应条目快照并记入 `summary.errors`（暂不推进 `syncTag`），绝不整文件覆盖用户新写内容。
  * **代际版本号防竞态**：在切换通道、变更目标路径/标题、调整已完成范围、重置基线与退出登录时递增 `configGeneration` 并取消防抖；写回目标文件前（锁定同步启动时的文件路径）与落盘 `syncState` 前校验代际，若代际已变更则立即中止落盘并抛出专用中断标记，后台同步静默忽略，手动同步温和提示已取消。
* **频控、重试与认证保护**：批量写操作按 `requestIntervalMs`（默认 `300 ms`）节流；重试退避基准与 `requestIntervalMs` 解耦（固定默认 `400 ms` 起步指数退避，最多 2 次），仅对网络传输抖动、`429`、`5xx` 及显式可重试错误重试，对 `AuthExpiredError`、JSON 解析异常及不可重试的协议/结构错误（如分页截断、非法重定向、`eTag` 二次冲突）直接中止；单条失败不更新该条快照；中途遇到 `AuthExpiredError`（`401`/`403`）时先将本轮已完成的本地锚点/变更与 `nextRecords` 安全落盘（保持 `syncTag` 与已完成范围游标不推进），再上抛异常暂停后台轮询并提示重新登录。

### 4. 配置变更全路径生效与旧快照升级

* **三条写入路径全覆盖**：所有影响本地展示格式的配置（`defaultTag`、`writeCreatedDate`、Obsidian Tasks 格式 `Emoji ↔ Dataview`）必须同时覆盖「新增写入」「远端更新（patch）」「无内容变更重排（reformat）」三条路径，确保用户修改配置后点击一次同步即可对存量任务全量生效。
* **`defaultTag` 增量替换与清理**：同步状态持久化上次生效的 `appliedDefaultTag`。当 `defaultTag` 变更或清空时，重排路径基于 `appliedDefaultTag` 仅替换/移除此前由插件附加的旧默认标签，绝不误删用户自行添加的其他标签。
* **`writeCreatedDate` 切换与旧快照自动回填**：关闭时重排路径移除本地创建日期标记；开启时优先使用本地已有创建日期或 `records[id].createdAt` 补齐。若存量同步任务既无本地创建日期、快照中亦缺失 `records[id].createdAt`（如旧版快照升级），引擎自动将本次同步降级为一次全量拉取以从云端回填 `createdAt`。
* **Tasks 格式动态重排**：当 Obsidian Tasks 插件格式在 `Emoji` 与 `Dataview` 之间切换后，下次同步自动将已同步行的完成日期、截止日期、重复周期与创建日期无损重写为当前生效格式，同时保留用户私有元数据。

---

## 四、字段双向映射与 Tasks 无损兼容

任务元数据格式运行时自动跟随 Obsidian Tasks 插件配置（读取 `obsidian-tasks-plugin/data.json` 中的 `taskFormat`），同时支持 **Emoji** 与 **Dataview** 两种格式；未安装 Tasks 插件时默认使用 Emoji 格式。解析器始终同时兼容两种格式。

| 小米待办字段 | Emoji 格式 | Dataview 格式 | 双向转换细节 |
| :--- | :--- | :--- | :--- |
| **完成状态** | `- [ ]` / `- [x]` + `✅ YYYY-MM-DD` | `- [ ]` / `- [x]` + `[completion:: YYYY-MM-DD]` | 勾选完成自动追加完成日期；取消完成则移除 |
| **主待办标题** | 任务主体文本 | 任务主体文本 | 推送时自动剥离 `^mi-ID` 与 Tasks 元数据标记 |
| **子待办 / 备注** | 缩进 `- [ ]` / `- [x]` 与缩进 `- 备注` | 同左 | 双向同步增删改与勾选状态 |
| **提醒日期** | `📅 YYYY-MM-DD` | `[due:: YYYY-MM-DD]` | 本地仅写纯日期以兼容 Tasks；同步按天精度比对，推送回小米时自动沿用远端/快照中保存的原提醒时分（仅在本地删除日期时清除提醒） |
| **重复周期** | `🔁 every day/weekday/week/month/year` | `[repeat:: every day/weekday/week/month/year]` | 精确双向映射小米 5 类重复规则；Obsidian 自定义复杂规则原样保留 |
| **创建时间** | `➕ YYYY-MM-DD` | `[created:: YYYY-MM-DD]` | 受 `writeCreatedDate` 开关控制（默认开启） |
| **唯一标识** | `^mi-<id>` | `^mi-<id>` | 固定置于主任务行尾（Obsidian 原生 Block ID，Tasks 原生兼容；向后兼容旧 `<!-- mi:<id> -->`） |

**私有元数据无损保留与解析边界**：远端更新写回本地时采用局部 Token 替换，原样保留该行已有的优先级（`⏫`/`🔼`/`🔽` 或 `[priority:: ...]`）、开始/计划日期（`🛫`/`⏳` 或 `[start:: ...]`/`[scheduled:: ...]`）、自定义标签与双链；解析器内置 CommonMark 围栏代码块状态机，自动跳过 ```` ``` ```` / `~~~` 代码块内的标题与任务行；非法日历日期（如 `2026-02-31`）按无效日期忽略。

---

## 五、交互触发与设置项

### 触发方式
1. **命令面板**：立即同步更新（`sync-now`）、预览后同步更新（`dry-run-preview`）、扫码登录（`qr-login`）、重置同步状态基线（`reset-sync-state`）。
2. **启动自动同步**：`workspace.onLayoutReady` 后延迟触发（默认 `10s`）。
3. **后台定时同步**：固定间隔增量轮询（默认 `15 分钟`）。
4. **编辑防抖同步**：监听专属文件 `modify` 事件，停止编辑后延迟触发（默认 `5s`）。

### 设置页配置项

| 分组 | 配置项 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| **账号与通道** | `provider` | `hyperconnect` | 切换 `HyperConnect` 主力通道与 `Web Cookie` 备用通道 |
| | 登录操作 | — | 展示脱敏 UID 与存储位置；提供全平台扫码登录（跟随当前通道）/ 粘贴 Cookie（Web 通道兜底）/ 退出登录 |
| | `cloudHost` | `noteapi.micloud.xiaomi.net` | HyperConnect 通道区域域名切换（支持默认 / `cn` / `eu` / `us`） |
| | `webCloudHost` | `i.mi.com` | Web Cookie 通道区域域名切换（支持 `i.mi.com` / `us.i.mi.com`） |
| **文件与格式** | `targetFilePath` | 留空 | 同步文件路径（原生 `file` 控件，仅允许选择 Vault 中已存在的 `.md` 文件；未配置时跳过同步并提示配置） |
| | `sectionHeading` | 留空 | 可选标题区块（如 `## 小米待办`），自动补全当前目标文件内的 Markdown 标题，留空则整篇同步（`targetFilePath` 为空时隐藏） |
| | 任务格式（只读） | — | 分组内独立只读设置行，展示当前遵循 Obsidian Tasks 插件探测到的生效格式（Emoji / Dataview） |
| | `writeCreatedDate` | `true` | 拉取时是否写入创建日期（`➕ YYYY-MM-DD` 或 `[created:: YYYY-MM-DD]`） |
| | `defaultTag` | 留空 | 新拉取任务自动附加单个标签（如 `#inbox`，禁止包含空白字符） |
| **同步范围** | `completedSyncScope` | `incomplete-only` | `incomplete-only` / `since-date` / `all` |
| | `completedSinceDate` | 留空 | `since-date` 模式下的起始日期（原生 `<input type="date">`，输出 `YYYY-MM-DD`） |
| | `deleteRemoteCompleted` | `false` | 本地移除已完成任务时是否同步删除云端 |
| **自动同步** | `syncOnStartup` / `startupDelaySeconds` | `true` / `10` | 启动自动同步开关与延迟秒数（开关关闭时隐藏延迟项；延迟需为 `≥ 0` 整数） |
| | `autoSyncEnabled` / `autoSyncIntervalMinutes` | `true` / `15` | 定时同步开关与间隔分钟数（开关关闭时隐藏间隔项；间隔需为 `≥ 1` 整数） |
| | `debounceSyncEnabled` / `debounceDelaySeconds` | `true` / `5` | 编辑防抖开关与延迟秒数（开关关闭时隐藏等待时间项；等待时间需为 `≥ 1` 整数） |
| **高级与调试** | `requestIntervalMs` | `300` | 批量写请求间隔（毫秒，需为 `≥ 0` 整数） |
| | `debugLogging` | `false` | 控制台输出脱敏调试日志 |

### 弹窗交互与多语言（i18n）规范

* **二维码登录弹窗（`QrLoginModal`）**：适用于 HyperConnect 与 WebCookie 双通道扫码登录。打开即调用当前通道 `init()` 拉取二维码并进入长轮询；支持点击「刷新二维码」通过递增 `flowSeq` 丢弃过期轮询回调并重新拉取；关闭或取消时立即中止轮询；登录成功后写入 Keychain、弹出成功 `Notice` 并在 `800 ms` 后自动关闭。
* **Web Cookie 粘贴弹窗（`WebCookieModal`）**：仅作为 WebCookie 通道手动兜底入口。提交时经 `parseWebCookieCredentials` 校验（至少须包含有效 `serviceToken`），不合法则在弹窗内红字提示且不关闭；校验通过后写入 Keychain、弹出 `Notice` 并关闭。
* **变更预览弹窗（`DryRunModal`）**：打开即异步执行 `engine.dryRun()`；无变更时展示空态提示；有变更时顶部展示变更汇总计数，并按固定语义顺序（冲突 → 本地变更 → 云端变更）分组渲染标题与详情，提供「立即执行同步」主按钮，点击后关闭弹窗并触发正式同步；弹窗提前关闭时静默忽略未完成回调。
* **多语言与 `Notice` 提示（`src/i18n.ts`）**：依据 Obsidian `getLanguage()` 自动选择界面语言（`zh*` 使用简体中文，其余统一回退英文）；命令名、设置项、弹窗与 `Notice` 文案全部集中定义于双语字典，所有错误与状态提示严禁包含敏感凭据。

---

## 六、数据与凭据安全

* **敏感凭据 → Obsidian Keychain（`app.secretStorage`）**：`HyperConnectCredentials` 与 `WebCookieCredentials` 仅存于当前设备本地钥匙串，不随 Vault 多端同步，杜绝入库泄露。
* **非敏感配置与同步基线 → `data.json`**：仅保存 `settings` 与 `syncState`，可随 Vault 安全多端同步以共享增量基线。
* **日志脱敏**：任何日志与 `Notice` 均严禁打印 `serviceToken`、`ssecurity`、`passToken` 与 `Cookie` 明文。
