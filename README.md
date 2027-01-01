# Obsidian Plugin: Just MiTodo

> <span id="lang-en-selected">→ English (en)</span> | [中文](#lang-zh-selected)

Just two-way sync for Xiaomi Todo that works with Tasks.

> [!WARNING]
> This plugin is in an early stage of development. Please use with caution if you already have a large amount of data in Xiaomi Todo.

## Features

- Two-way sync: Keep Xiaomi Todo and a single Obsidian note in sync across desktop and mobile.
- Tasks-friendly: Follows your Obsidian Tasks format (Emoji or Dataview) without touching your own tags, priorities, or links.
- QR code login: Scan with your Xiaomi phone to connect; credentials stay locally in Obsidian Keychain.
- Quiet automation: Sync on demand, preview changes first, or let it run on startup, on a schedule, or after edits.

## Installation

### From Obsidian Community Plugins (Recommended)

1. Open Obsidian settings.
2. Navigate to **Community plugins** -> **Explore**.
3. Search for "Just MiTodo".
4. Click **Install**, then **Enable**.

### Manual Installation

1. Download the latest release (`main.js`, `manifest.json`, `styles.css`) from the [GitHub Releases](https://github.com/aidistan/obsidian-just-mitodo/releases).
2. Create a folder named `just-mitodo` in your vault's plugin folder: `<vault>/.obsidian/plugins/just-mitodo/`.
3. Copy the downloaded files into that folder.
4. Open Obsidian, go to **Settings** -> **Community plugins**, and enable **Just MiTodo**.

### Building from Source

1. Clone this repository.
2. Install dependencies by running `pnpm install`.
3. Build the plugin by running `pnpm run build`.
4. Copy `main.js`, `manifest.json`, and `styles.css` to `<vault>/.obsidian/plugins/just-mitodo/`.

## Usage

1. **Sign in**: Open **Settings** -> **Just MiTodo** and click **QR login** to scan with your Xiaomi phone.
2. **Pick a note**: Select an existing Markdown note in **Settings** -> **Just MiTodo** -> **Sync file path** (and optional section heading).
3. **Sync**:
   - Open the Command Palette (`Ctrl/Cmd + P`) and run `Just MiTodo: Sync now` (or `Just MiTodo: Preview and sync changes` to review first).
   - Or simply edit the note and let automatic sync handle the rest.

## Acknowledges

- Obsidian Tasks: https://github.com/obsidian-tasks-group/obsidian-tasks
- xiaomi-notes-sdk: https://github.com/MYHealer/xiaomi-notes-sdk

## License

[MIT License](./LICENSE)

---

# Obsidian 插件：Just MiTodo

> <span id="lang-zh-selected">→ 中文文档 (zh)</span> | [En](#lang-en-selected)

配合 Tasks 双向同步小米待办，仅此而已。

> [!WARNING]
> 本插件处于早期阶段，小米待办中已有较多数据的用户请谨慎使用。

## 特点

- 双向同步：桌面端与移动端均可用，在一篇笔记里管理小米待办。
- 兼容 Tasks：自动跟随 Obsidian Tasks 的 Emoji / Dataview 格式，保留你自己的标签、优先级与双链。
- 扫码即用：小米手机扫码登录，凭据仅存于本机钥匙串。
- 静默自动：支持手动同步与变更预览，也可在启动、定时或编辑后自动完成。

## 安装

### 插件市场（推荐）

1. 打开 Obsidian 设置。
2. 导航至 **第三方插件** (Community plugins) -> **浏览** (Explore)。
3. 搜索 "Just MiTodo"。
4. 点击 **安装** (Install)，然后点击 **启用** (Enable)。

### 手动安装

1. 从 [GitHub Releases](https://github.com/aidistan/obsidian-just-mitodo/releases) 下载最新版本的发布文件（包括 `main.js`、`manifest.json`、`styles.css`）。
2. 在您的保管库插件目录中创建文件夹 `just-mitodo`：`<vault>/.obsidian/plugins/just-mitodo/`。
3. 将下载的文件复制到该文件夹中。
4. 打开 Obsidian，进入 **设置** -> **第三方插件**，然后启用 **Just MiTodo**。

### 源码构建

1. 克隆该仓库。
2. 运行 `pnpm install` 安装依赖。
3. 运行 `pnpm run build` 进行构建。
4. 将 `main.js`、`manifest.json` 和 `styles.css` 复制到 `<vault>/.obsidian/plugins/just-mitodo/`。

## 使用

1. **扫码登录**：打开 **设置** -> **Just MiTodo**，点击 **扫码登录** 并用小米手机扫码确认。
2. **指定笔记**：在 **设置** -> **Just MiTodo** -> **同步文件路径** 中选择一篇已存在的 Markdown 笔记（可选标题区块）。
3. **开始同步**：
   - 打开命令面板（快捷键 `Ctrl/Cmd + P`），运行 `Just MiTodo: 立即同步更新`（或 `Just MiTodo: 预览后同步更新`）。
   - 也可以像平常一样编辑笔记，其余交给自动同步。

## 致谢

- Obsidian Tasks: https://github.com/obsidian-tasks-group/obsidian-tasks
- xiaomi-notes-sdk: https://github.com/MYHealer/xiaomi-notes-sdk

## 许可证

本项目采用 [MIT 许可证](./LICENSE)。
