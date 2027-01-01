---
name: release
description: >-
  Execute the standard release workflow for obsidian-just-mitodo: bump versions
  via npm version --no-git-tag-version (running version-bump.mjs to update
  manifest.json/versions.json), run pre-release checks (unit tests, lint, build,
  and E2E), create the bilingual release commit and tag, and push to trigger a
  GitHub Draft Release, then monitor the GitHub Actions workflow until
  completion and return the clickable Draft Release link. Use when the user asks
  to release or cut a new version (e.g., "release 0.3.0").
---

# 项目发版流程（Release）

本 Skill 定义 `obsidian-just-mitodo` 的标准发版步骤，确保版本号、验证门禁、双语 Release Notes 与 GitHub Draft Release 工作流保持一致。

## 执行步骤

### 1. 检查基线与变更范围

1. 运行 `git status -sb` 确认工作区干净，并查看上一个 Tag 至今的提交记录（`git log <last-tag>..HEAD --stat`）。
2. 检查 `manifest.json` 中的 `minAppVersion` 是否因新 API 发生变化（如 Obsidian 最低版本要求升级），并在 Release Notes 中显式注明。
3. **文档一致性核对**：对照本次发版的所有代码变更，逐项核对 `docs/design.md`、`docs/xiaomi-api.md`、`docs/testing.md` 与 `README.md` 是否已同步更新；若有遗漏，必须先补齐文档再进入后续步骤。

### 2. 更新版本号文件

1. 强制执行以下命令更新版本号（通过 `mise exec --` 运行，将 `<X.Y.Z>` 替换为目标版本号）：
   ```bash
   npm version <X.Y.Z> --no-git-tag-version
   ```
   该命令会自动更新 `package.json` 的 `"version"`，并触发 `package.json` 的 `"version"` 生命周期脚本（`node version-bump.mjs && git add manifest.json versions.json`），由 `version-bump.mjs` 统一同步更新 `manifest.json` 的 `"version"` 与 `versions.json`。
2. **禁止 Agent 手工修改 `package.json` / `manifest.json` 的 `"version"` 字段或直接编辑 `versions.json`**。

### 3. 运行发版前验证门禁

常规发版必须依次通过以下门禁（通过 `mise exec --` 运行 Node/pnpm 工具链）：

1. 文档对齐与单元测试：`pnpm test`（自动先执行 `test:docs` 再执行 `test:unit`）
2. 代码规范检查：`pnpm run lint`
3. 生产构建：`pnpm run build`
4. 全量端到端测试（跳过扫码登录）：`pnpm run test:e2e`

> 若用户明确说明刚跑过 E2E（或要求跳过 E2E），可仅运行前 3 项常规门禁；默认情况下不得自行跳过 `pnpm run test:e2e`。

### 4. 创建双语发布提交与 Tag

`.github/workflows/release.yml` 会读取 Tag 对应提交的 Commit Body 作为 GitHub Release Notes：

1. 仅暂存版本文件：`git add package.json manifest.json versions.json`（`manifest.json` 与 `versions.json` 已由 `version` 脚本自动暂存，此步一并确保 `package.json` 纳入暂存区）
2. 提交信息格式：
   - 标题：`release v<X.Y.Z>`
   - 正文：中英双语，中文在前、英文在后，以 `---` 分隔，结构参考：
     ```markdown
     release v<X.Y.Z>

     ### 变更亮点

     - **...**：...

     ---

     ### Highlights

     - **...**: ...
     ```
3. 创建不带 `v` 前缀的 Tag（Obsidian 社区插件规范）：
   ```bash
   git tag <X.Y.Z>
   ```

### 5. 推送、动态监测 GitHub Actions 并返回 Draft Release 链接

1. 推送主分支与新 Tag 到远端：
   ```bash
   git push origin master <X.Y.Z>
   ```
2. 推送完成后，使用本机 `gh` CLI **主动动态监测** `.github/workflows/release.yml` 对应 Tag `<X.Y.Z>` 的运行状态，直至运行结束：
   - 查询本次触发的运行记录（若刚推送尚未生成，用 `schedule` 等待 5–10 秒后重试，**禁止使用 shell `sleep`**）：
     ```bash
     gh run list --workflow=release.yml --branch=<X.Y.Z> --limit 1 --json databaseId,status,conclusion,url
     ```
   - 监听运行直至完成：
     ```bash
     gh run watch <databaseId> --exit-status
     ```
   - 若本机 `gh` 不可用或未登录，则回退为轮询公开 REST API `https://api.github.com/repos/aidistan/obsidian-just-mitodo/actions/workflows/release.yml/runs?per_page=5`（配合 `schedule` 定时器）。
3. **核对产物并交付 Draft Release 直达链接（行动边界）**：
   - 若运行失败，立即回报失败状态与 Actions 链接协助排查。
   - 若运行成功，查询 Draft Release 详情并核对 `main.js`、`manifest.json`、`styles.css` 产物齐全：
     ```bash
     gh release view <X.Y.Z> --json url,isDraft,assets
     ```
   - **默认保留为 Draft Release，不自动执行正式发布**；将 `url`（草稿直达链接）与本次 Actions 运行链接直接返回给用户，方便点击核对并一键发布。
