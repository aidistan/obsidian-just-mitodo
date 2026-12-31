# 小米待办内部 API 协议与状态文档（`docs/xiaomi-api.md` 模板）

> 本文件由 `xiaomi-api-scanner` Skill 统一维护，仅保留**当前最新状态**（历史变更记录由 `git` 管理）。
> **安全红线**：严禁在此文件中记录任何真实账号的 `serviceToken`、`ssecurity`、`passToken` 或 `Cookie`。

---

## 一、上游项目追踪表

| 上游项目 | 关联 Provider / 用途 | 最后同步 Commit | 同步日期 | 重点关注文件 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [MYHealer/xiaomi-notes-sdk](https://github.com/MYHealer/xiaomi-notes-sdk) | `HyperConnectProvider`（主通道） | `<sha>` | `YYYY-MM-DD` | `noteapi_pc.py`, `noteapi_auth.py`, `mi_auth.py` | 活跃 |

---

## 二、Provider 当前健康状态总览

> 状态定义：`Healthy`（完整读写闭环通过）/ `Unauthenticated Reachable`（无凭据端点可达）/ `Auth Expired`（凭据过期）/ `Degraded`（临时故障）/ `Broken (Suspected Permanent)`（疑似永久失效）。

| Provider | 域名与核心端点 | 当前状态 | 上次探活时间 | 探活模式 | 实测结论与备注 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `HyperConnectProvider` | `noteapi.micloud.xiaomi.net/mic/todo/pc/v1/user/records` | `<status>` | `YYYY-MM-DD HH:mm` | `authenticated-full-rw` / `unauthenticated-degraded` | `<summary>` |
| `WebCookieProvider` | `i.mi.com/todo/v1/user/records` | `<status>` | `YYYY-MM-DD HH:mm` | `authenticated-full-rw` / `unauthenticated-degraded` | `<summary>` |

---

## 三、已接入 API 协议规格

### 1. 主通道：`HyperConnectProvider`（`src/providers/hyperconnect.ts`）
- **域名与重定向**
- **认证流程与会话特性**
- **传输加密、请求签名与响应解码**
- **TodoApi 端点与实体契约（含提醒、重复规则、必填默认值与避坑点）**

### 2. 备用通道：`WebCookieProvider`（`src/providers/webcookie.ts`）
- **域名与区域**
- **认证（独立 `sid=i.mi.com` 扫码与静默续签）、`Set-Cookie` 捕获与防 CSRF 机制**
- **主要端点（原生待办 `/todo/v1/user/records`）与更新/删除契约（`previousETag` / `prevETag`）**
- **子待办格式与实体共享映射**

---

## 四、候选 API 与社区情报

| 候选通道 / 项目 | 来源 | 协议摘要 | 可行性评估 |
| :--- | :--- | :--- | :--- |
| `<name>` | `<url>` | `<summary>` | `<assessment>` |
