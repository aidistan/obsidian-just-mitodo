# 小米待办内部 API 协议与状态文档

> 本文件是小米待办内部 API 协议与探活状态的**唯一事实来源**，由 `xiaomi-api-scanner` Skill 维护，直接指导 `src/providers/` 的实现与回归验证（历史变更记录由 `git` 管理）。
> **安全红线**：严禁在此文件中记录任何真实账号的 `serviceToken`、`ssecurity`、`passToken` 或 `Cookie`。

---

## 一、上游项目追踪表

| 上游项目 | 关联 Provider / 用途 | 最后同步 Commit | 同步日期 | 重点关注文件 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [MYHealer/xiaomi-notes-sdk](https://github.com/MYHealer/xiaomi-notes-sdk) | `HyperConnectProvider`（主力通道，PC TodoApi & 认证加密链） | `7f2b8518b41d8790819b59c7c0b745720e726400` | 2026-12-26 | `noteapi_pc.py`, `noteapi_auth.py`, `mi_auth.py`, `notes_client.py` | 活跃 |
| [idootop/mi-note-export](https://github.com/idootop/mi-note-export) | `WebCookieProvider`（备用通道，`i.mi.com` 请求与 Cookie 格式） | `7b40c61e291fbb835f9475c2f790c8c52983c8a9` | 2026-12-26 | `apps/node/src/api.ts`, `apps/node/src/typing.ts` | 活跃 |
| [nogiszd/xiaomi-note-exporter](https://github.com/nogiszd/xiaomi-note-exporter) | 社区参考（Tauri 抓取 `i.mi.com` 笔记） | `f9704c50c498b59d29553ae56f1d5beed7f71cce` | 2026-12-26 | `src-tauri/src/services/scraper.rs` | 活跃 |

---

## 二、Provider 当前健康状态总览

> 状态定义：`Healthy`（完整读写闭环通过）/ `Unauthenticated Reachable`（无凭据端点可达）/ `Auth Expired`（凭据过期）/ `Degraded`（临时故障）/ `Broken (Suspected Permanent)`（疑似永久失效）。

| Provider | 域名与核心端点 | 当前状态 | 上次探活时间 | 探活模式 | 实测结论与备注 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `HyperConnectProvider` | `noteapi.micloud.xiaomi.net/mic/todo/pc/v1/user/records` | `Healthy` | 2026-12-31 18:13 | `authenticated-full-rw` | 通过 `0.2.0` UA 静默续签并完成完整读写闭环（去除 `audioFile*` 与 `assets` 冗余字段后创建/读回/删除均 `HTTP 200 / code: 0`）；单次 `serviceToken` 寿命约 24h |
| `WebCookieProvider` | `i.mi.com/todo/v1/user/records` | `Healthy` | 2026-12-31 18:14 | `authenticated-full-rw` | 通过 `0.2.0` UA 独立 `sid=i.mi.com` 扫码登录并完成原生待办完整读写闭环（去除 `audioFile*` 与 `assets` 冗余字段后创建/读回/单步删除均 `HTTP 200 / code: 0`） |

---

## 三、已接入 API 协议规格

### 1. 主力通道：`HyperConnectProvider`（`src/providers/hyperconnect.ts`）

协议来源：`MYHealer/xiaomi-notes-sdk`（`7f2b8518`），源自小米澎湃互联 PC 客户端逆向。

#### 1.1 域名与重定向
- **默认域名**：`noteapi.micloud.xiaomi.net`（区域变体：`cn.` / `eu.` / `us.noteapi.micloud.xiaomi.net`）
- **业务重定向**：请求头须携带 `X-XIAOMI-SUPPORT-REDIRECT: true`；若响应 JSON 含 `redirectHost`（或 `data.redirectHost`），须先校验其符合多级子域白名单 `/^(?:[a-z0-9-]+\.)+micloud\.xiaomi\.net$/i`（且不含 `/`、`:`、`@`），非法 Host 立即抛出不可重试 `ProviderApiError` 阻断；合法时自动切换目标 Host 重试（最多 5 跳）。

#### 1.2 认证流程（`sid = "micloud"`）
- **扫码登录**：
  1. `GET https://account.xiaomi.com/longPolling/loginUrl?_qrsize=480&qs=?sid=micloud&_json=true&sid=micloud&...` 获取 `qr` 图片链接与 `lp` 长轮询地址；
  2. 长轮询 `lp` 剥离 `&&&START&&&` 前缀解析 JSON（`nonce` 须按字符串提取防止精度丢失），获取 `ssecurity`、`userId`、`cUserId`、`location`；
  3. 请求 `location` 从 `Set-Cookie` 提取 `serviceToken`（或 `micloud_serviceToken`）。
- **设备 ID 规则**：`deviceId = "pc_<32-hex>"`，`uDevId = base64(sha1(userId + deviceId))`。切勿传 `sid=micloud_drive`（报 `21315`）。
- **会话存活与静默续签（实测结论）**：
  - 单次扫码得到的 `HyperConnect` `serviceToken` 自然存活窗口约 **24 小时**（实测 23h 仍 `200`，静置 40h 后返回 `401`）。
  - **严格隔离与 UA 规范（关键避坑）**：
    - 扫码与静默续签统一使用 `APP/Just MiTodo APPV/<package.json version> Chrome/144.0.7559.111`（纯自定义 `APP/Just MiTodo` 会在小米手机扫码确认页报 **`70036`** 错误）；登录成功后将当时使用的 `userAgent` 持久化至本地凭据，静默续签优先复用该 `userAgent`，确保插件升级版本号后不会因 UA 变化触发重新登录。
    - 两个通道的 `deviceId`（HyperConnect 用 `pc_`、WebCookie 用 `wb_`）与 `passToken` 必须严格隔离，**严禁拿同一 `passToken` 跨 `sid=micloud` 与 `sid=i.mi.com` 混换**（一混用会立即触发 `code: 70016` 吊销 `passToken`）；保持隔离后，实测两通道各自的 `passToken` 均可连续静默换取新 `serviceToken`。

#### 1.3 传输加密、签名与响应解码
- **公共明文参数（`_` 开头，不加密）**：`_apkversion=4.3.5`、`_apkversioncode=43005`、`_backend=false`、`_delta=0`、`_count=<递增>`。
- **业务参数加密**：其余参数值经 **AES-CBC（PKCS#7）** 加密后 Base64（`key = base64decode(ssecurity)`，支持 16/32 字节；固定 `IV = "0102030405060708"`）。
- **请求签名（`signature`）**：`base64(sha1([METHOD, path, ...sortedKeys.map(k => "${k}=${params[k]}"), ssecurity].join("&")))`。
- **请求头**：`Cookie: serviceToken=...; cUserId=...; userId=...`、`User-Agent`（优先复用凭据持久化的 `creds.userAgent`，默认 `APP/Just MiTodo APPV/<package.json version> Chrome/144.0.7559.111`）、`X-XIAOMI-SUPPORT-REDIRECT: true`。**严禁携带 `X-E2EE` / `X-E2EE-STATUS`**（会触发 `code: -1` 服务维护中错误）。
- **响应解码**：`@json:` 前缀直接解析；否则按十六进制分帧（`<hexlen>\r\n<bytes>\r\n`）拼接后 AES-CBC 解密，并将 15+ 位雪花大整数（`id`/`tag`/`eTag`/`entityId`/`folderId`）转为字符串防精度丢失。

#### 1.4 TodoApi 端点与实体契约

| 操作 | 方法与路径 | 参数（自动加密 + 签名） | 关键避坑 |
| :--- | :--- | :--- | :--- |
| 增量/全量拉取 | `GET /mic/todo/pc/v1/user/records` | `limit=100`、`syncToken`（可选） | `syncToken` 须原样传回服务端下发的完整 JSON 串，传裸 `obj` 报 `10008` |
| 创建待办 | `POST /mic/todo/pc/v1/user/records` | `record`（Form 提交） | 发送时 `contentJson` 须为**扁平结构**（直接展开 entity 字段），嵌套发送报 `10008`；接收回包为嵌套结构（`contentJson.entity`） |
| 更新待办 | `POST /mic/todo/pc/v1/user/records/{id}/update` | `eTag`、`record` | `update` 后 `eTag` 会与 `id` 分叉，须传最新同步/回包的 `eTag` |
| 删除待办 | `POST /mic/todo/pc/v1/user/records/{id}/delete` | `eTag` | 传错 `eTag` 会返回 `code: 0` 但服务端静默不删 |

- **提醒与重复枚举**：`remindType=2` 当且仅当 `remindTime > 0`（否则 `0`）；`remindRepeatType`：`0`=不重复、`1`=每天、`2`=每周、`3`=工作日、`7`=每月、`8`=每年。
- **删除判定红线**：仅外层 `record.status === "deleted"` 表示云端已删除；**严禁把 `entity.localStatus === 2` 当作已删除**（在小米手机端本地数据库状态机中 `localStatus = 2` 表示「已同步」，误判会导致过滤掉所有手机端正常待办）。
- **必填默认值**：发送实体须补齐 `listType`、`content`、`plainText`、`isFinish`、`markFinishTime`、`customSortId`(1048576)、`createTime`、`lastModifiedTime`、`inputType`、`expireTime`、`hideType`、`folderId`、`colorLabel`、`source`、`localStatus`、`serverStatus`、`id`。
- **分页护栏与 `eTag` 二次冲突契约（双通道共享 `src/providers/shared.ts`）**：
  - `fetchChanges` 分页上限为 50 页；若达到上限后 `hasMore` 仍为 `true`，立即抛出不可重试 `ProviderApiError` 中止同步，防止半截全量结果触发误删判定。
  - `updateTodo` / `deleteTodo` 首次返回 `conflictType === "eTag"` 时，提取 `conflictRecord.eTag || conflictRecord.tag`（若缺失或与旧值一致直接抛错）；更新重试时合并 `conflictRecord.contentJson` 中的最新远端实体再重建 `record`；若二次响应仍返回 `conflictType === "eTag"`，直接抛出 `ProviderApiError` 交由同步引擎保留旧快照。
  - 增量更新本地修改时，结合 `SyncRecordSnapshot.remoteMeta` 保留远端 `folderId`、`colorLabel`、`customSortId`，避免被默认值覆盖。

---

### 2. 备用通道：`WebCookieProvider`（`src/providers/webcookie.ts`）

协议来源：新版 `https://i.mi.com/note#/` 实测抓包验证（原生待办 REST API，与 `HyperConnect` 实体模型同源但无需 AES-CBC 加密与 SHA-1 签名）。

- **域名**：`https://i.mi.com`（海外区 `https://us.i.mi.com`）。
- **认证与防 CSRF**：
  - 支持独立 `sid=i.mi.com` 二维码扫码登录（`GET https://account.xiaomi.com/longPolling/loginUrl?...&sid=i.mi.com&callback=https://<host>/sts`），回调须携带 `clientSign = base64(sha1("nonce=" + nonce + "&" + ssecurity))` 请求 `https://<host>/sts`，服务端直接返回 `HTTP 200` 并一次性下发 `serviceToken`、`userId`、`i.mi.com_slh`、`i.mi.com_ph`；同样支持基于独立 `passToken` + `deviceId`（`wb_<32-hex>`）的 `serviceLogin` 静默续签（须与 HyperConnect 的 `sid=micloud` 凭据严格隔离）。
  - 所有请求携带完整 `Cookie` 与 `Referer: https://<host>/note`，并持续捕获响应头 `Set-Cookie` 合并回写本地凭据；写操作（`POST`）使用 `application/x-www-form-urlencoded; charset=UTF-8`，携带 `Origin: https://<host>`、`X-XSRF-TOKEN: <i.mi.com_ph>` 及表单字段 `serviceToken`。
- **主要端点（原生待办）**：
  - `GET /todo/v1/user/records?ts=<ms>&limit=200[&syncToken=<json>]`：全量/增量拉取原生待办记录（跳过 `id=0` / `type="folder"` 排序元数据）。
  - `POST /todo/v1/user/records`：创建待办（`record` 扁平实体 JSON，与 HyperConnect 共享 `record-codec.ts` 映射）。
  - `POST /todo/v1/user/records/<id>/update`：更新待办内容、提醒、重复周期或完成状态（**参数名须为 `previousETag`** 与 `record`，传 `eTag` 会报 `10016: 缺失必选参数`；若返回 `conflictType: "eTag"` 则用 `conflictRecord.eTag` 重试）。
  - `POST /todo/v1/user/records/<id>/delete`：单步永久删除待办（**参数名须为 `prevETag`**，注意与 `/update` 的 `previousETag` 及 HyperConnect 的 `eTag` 均不同）。
- **子待办格式**：当待办包含子待办时，`entity.content` 为 JSON 字符串 `{"title":"...","isExpand":false,"subTodoEntities":[{"content":"...","isFinish":false}]}`，已由 `record-codec.ts` 统一解析与写回。

---

## 四、候选 API 与社区情报

| 候选通道 / 项目 | 来源 | 协议摘要 | 可行性评估 |
| :--- | :--- | :--- | :--- |
| 移动端 TodoApi 端点 (`/mic/todo/v1/user/records`) | [MYHealer/xiaomi-notes-sdk](https://github.com/MYHealer/xiaomi-notes-sdk) | 同属 `noteapi.micloud.xiaomi.net`，复用同一套 `sid=micloud` + AES-CBC/SHA1 传输链（探活返回 `401` 在线） | **高价值备选**：若 PC 端 `/pc/` 路由变动可零成本平替 |
| MiCloud 认证参考 (`MiService` / `micloud`) | [Yonsm/MiService](https://github.com/Yonsm/MiService)、[Squachen/micloud](https://github.com/Squachen/micloud) | 小米账号登录、OTP/2FA 与 token 换取实现 | **排查对照参考** |
| Tauri 桌面抓取 (`xiaomi-note-exporter`) | [nogiszd/xiaomi-note-exporter](https://github.com/nogiszd/xiaomi-note-exporter) | 内置 WebView 抓取 `i.mi.com`，非纯 REST API | **低接入价值**（不兼容移动端），用于观察前端变动 |
