import { getLanguage } from 'obsidian';

const EN_LOCALE = {
    // Commands
    cmdSyncNow: 'Sync now',
    cmdDryRun: 'Preview and sync changes',
    cmdQrLogin: 'Log in to Xiaomi account via QR code',
    cmdResetState: 'Reset sync baseline state',

    // Notices
    syncStarted: 'Just MiTodo: Syncing...',
    syncSuccess: (summary: string) => `Just MiTodo: Sync complete (${summary})`,
    syncNoChanges: 'Just MiTodo: Already up to date.',
    syncAlreadyRunning: 'Just MiTodo: Sync is already in progress.',
    syncNotLoggedIn:
      'Just MiTodo: Not logged in. Please log in from plugin settings.',
    syncTargetFileNotConfigured:
      'Just MiTodo: Please configure the MiTodo sync file path in settings first.',
    syncAuthExpired:
      'Just MiTodo: Session expired. Please log in again in plugin settings.',
    syncCancelledConfigChanged:
      'Just MiTodo: Sync cancelled because plugin settings changed.',
    syncFailed: (msg: string) => `Just MiTodo: Sync failed — ${msg}`,
    syncUnknownError: 'Unknown error',
    syncSummaryCreatedLocal: (n: number) => `pulled ${n} new`,
    syncSummaryUpdatedLocal: (n: number) => `updated ${n} local`,
    syncSummaryDeletedLocal: (n: number) => `removed ${n} local`,
    syncSummaryCreatedRemote: (n: number) => `pushed ${n} new`,
    syncSummaryUpdatedRemote: (n: number) => `updated ${n} in the cloud`,
    syncSummaryDeletedRemote: (n: number) => `deleted ${n} from the cloud`,
    syncSummaryErrors: (n: number) => `${n} failed`,
    syncSummarySeparator: ', ',
    syncConflictNotice: (count: number) =>
      `Just MiTodo: Resolved ${count} sync ${count === 1 ? 'conflict' : 'conflicts'} using the latest update.`,
    stateResetSuccess: 'Just MiTodo: Sync baseline state has been reset.',
    syncTargetChangedReset:
      'Just MiTodo: Sync target changed. Baseline reset to avoid deleting cloud todos.',
    loggedOutSuccess: 'Just MiTodo: Logged out and cleared local credentials.',

    // QR Modal
    qrModalTitle: 'Log in to Xiaomi account',
    qrModalHint:
      'Scan the QR code below with your Xiaomi phone camera, Xiaomi Account, or Mi Home app and confirm login.',
    qrLoading: 'Loading QR code...',
    qrWaiting: 'Waiting for scan and confirmation...',
    qrSuccess: 'Login successful! Credentials saved securely.',
    qrFailed: (msg: string) => `Login failed: ${msg}`,
    qrRefresh: 'Refresh QR code',
    qrCancel: 'Cancel',

    // Web Cookie Modal
    webCookieModalTitle: 'Paste Xiaomi Cloud Web Cookie',
    webCookieModalHint:
      'Log in to i.mi.com in your browser, copy the Cookie header from DevTools Network tab (must contain serviceToken and i.mi.com_ph), and paste it below.',
    webCookiePlaceholder: 'userId=...; serviceToken=...; i.mi.com_ph=...',
    webCookieInvalid:
      'Invalid Cookie: must contain a valid serviceToken field.',
    webCookieSaved: 'Web Cookie credentials saved securely.',
    webCookieSave: 'Save Cookie',
    btnPasteCookie: 'Paste Cookie',

    // Dry-run Modal
    dryRunModalTitle: 'Sync preview',
    dryRunRunning: 'Calculating sync preview...',
    dryRunEmpty: 'Both sides are already in sync. No changes would be made.',
    dryRunActionCreateLocal: 'Pull to Obsidian (new)',
    dryRunActionUpdateLocal: 'Update in Obsidian',
    dryRunActionDeleteLocal: 'Remove from Obsidian',
    dryRunActionCreateRemote: 'Push to the cloud (new)',
    dryRunActionUpdateRemote: 'Update in the cloud',
    dryRunActionDeleteRemote: 'Delete from the cloud',
    dryRunActionConflict: 'Conflict (keep latest)',
    dryRunDetailKeepLocal: 'Edited locally, deleted from the cloud → keep local',
    dryRunDetailKeepRemote:
      'Edited in the cloud, deleted locally → keep cloud version',
    dryRunDetailDuplicateAnchor: (id: string) =>
      `Duplicate ^mi-${id} anchor detected → split as a new cloud todo`,
    dryRunDetailOrphanAnchor: (id: string) =>
      `Orphan ^mi-${id} anchor not found in the cloud → recreate as a new cloud todo`,
    dryRunDetailRemoteNewer: (title: string) =>
      `Cloud version is newer → overwrite "${title}"`,
    dryRunDetailLocalNewer: (title: string) =>
      `Local version is newer → overwrite "${title}"`,
    dryRunExecuteNow: 'Execute sync now',
    dryRunClose: 'Close',
    dryRunSummaryHeader: (
      total: number,
      conflicts: number,
      localCount: number,
      remoteCount: number,
    ) =>
      `Total ${total} changes: ${conflicts} conflicts · ${localCount} local · ${remoteCount} cloud`,

    // Settings sections
    secAccount: 'Account & provider',
    secFileFormat: 'File & format',
    secSyncScope: 'Sync scope',
    secAutoSync: 'Automatic sync',
    secAdvanced: 'Advanced & debug',

    // Account settings
    settingProviderName: 'Sync provider',
    settingProviderDesc:
      'Choose the Xiaomi Cloud protocol. HyperConnect is recommended.',
    providerHyperConnect: 'HyperConnect (primary)',
    providerWebCookie: 'Web Cookie (secondary)',
    settingAccountStatusName: 'Account status',
    accountLoggedIn: (maskedId: string) =>
      `Logged in (UID: ${maskedId}) · Stored in Obsidian Keychain`,
    accountNotLoggedIn: 'Not logged in',
    btnQrLogin: 'QR login',
    btnLogout: 'Log out',
    settingCloudHostName: 'Cloud service region',
    settingCloudHostDesc: 'Select the Xiaomi Cloud endpoint for your region.',
    regionDefault: 'Mainland China (noteapi.micloud.xiaomi.net)',
    regionCn: 'Mainland China — CN (cn.noteapi.micloud.xiaomi.net)',
    regionEu: 'Europe (eu.noteapi.micloud.xiaomi.net)',
    regionUs: 'United States (us.noteapi.micloud.xiaomi.net)',
    settingWebHostName: 'Web Cloud region (i.mi.com)',
    settingWebHostDesc: 'Select the i.mi.com domain for the Web Cookie provider.',
    webRegionDefault: 'Mainland China (i.mi.com)',
    webRegionUs: 'International / US (us.i.mi.com)',

    // File & format settings
    settingTaskFormatName: 'Task format',
    settingTaskFormatDesc:
      'Follows your Obsidian Tasks plugin configuration. Reminder dates are stored as date-only while preserving Xiaomi Todo reminder times on sync.',
    tasksFormatEmoji: 'Emoji',
    tasksFormatDataview: 'Dataview',
    tasksFormatDetected: (format: string) => `${format} (from Tasks plugin)`,
    tasksFormatFallback: (format: string) => `${format} (default)`,
    settingTargetFileName: 'Sync file path',
    settingTargetFileDesc:
      'Select an existing Markdown file in your vault for syncing Xiaomi todos. Sync is skipped until configured.',
    settingTargetFilePlaceholder: 'Select a Markdown file...',
    settingSectionHeadingName: 'Sync section heading (optional)',
    settingSectionHeadingDesc:
      'If set (e.g. "## Xiaomi Todo"), only tasks under that heading are synced. Leave blank to sync the entire file.',
    settingSectionHeadingPlaceholder: '## Xiaomi Todo',
    settingWriteCreatedName: 'Write created date',
    settingWriteCreatedDesc:
      'Append Obsidian Tasks created date (➕ YYYY-MM-DD or [created:: YYYY-MM-DD]) when pulling tasks from Xiaomi Cloud.',
    settingDefaultTagName: 'Default tag for pulled tasks',
    settingDefaultTagDesc:
      'Optional tag (e.g. #inbox) appended to newly pulled tasks from Xiaomi Cloud.',
    settingDefaultTagPlaceholder: '#inbox',

    // Sync scope settings
    settingCompletedScopeName: 'Completed tasks sync scope',
    settingCompletedScopeDesc:
      'Control which historical completed tasks are pulled from Xiaomi Cloud.',
    scopeIncompleteOnly: 'Incomplete tasks only (default)',
    scopeSinceDate: 'Completed tasks since a specific date',
    scopeAll: 'All historical completed tasks',
    settingCompletedSinceName: 'Completed tasks start date',
    settingCompletedSinceDesc:
      'Only pull completed tasks created or completed on or after this date (YYYY-MM-DD).',
    settingDeleteCompletedName: 'Sync deletion of completed tasks',
    settingDeleteCompletedDesc:
      'When disabled, removing a completed task in Obsidian will not delete it from Xiaomi Cloud.',

    // Auto sync settings
    settingStartupSyncName: 'Sync on startup',
    settingStartupSyncDesc:
      'Automatically sync after Obsidian finishes loading.',
    settingStartupDelayName: 'Startup delay (seconds)',
    settingStartupDelayDesc:
      'Seconds to wait after Obsidian finishes loading before syncing.',
    settingAutoSyncName: 'Periodic background sync',
    settingAutoSyncDesc: 'Automatically sync on a fixed interval.',
    settingAutoSyncIntervalName: 'Sync interval (minutes)',
    settingAutoSyncIntervalDesc: 'Minutes between automatic background syncs.',
    settingDebounceSyncName: 'Sync after editing target note',
    settingDebounceSyncDesc:
      'Automatically sync after you stop editing the target note.',
    settingDebounceDelayName: 'Sync delay after editing (seconds)',
    settingDebounceDelayDesc:
      'Seconds to wait after the last edit before triggering sync.',

    // Advanced settings
    settingRequestIntervalName: 'Request throttle interval (ms)',
    settingRequestIntervalDesc:
      'Delay between batch API write requests to avoid rate limiting.',
    settingDebugLogName: 'Debug logging',
    settingDebugLogDesc:
      'Print redacted sync decisions and API summaries to the developer console.',
    validationMinInteger: (min: number) => `Must be an integer >= ${min}.`,
    validationDefaultTag:
      'Default tag must be a single tag without spaces (e.g. #inbox).',
};

type LocaleSchema = {
  readonly [K in keyof typeof EN_LOCALE]: (typeof EN_LOCALE)[K] extends (
    ...args: infer A
  ) => infer R
    ? (...args: A) => R
    : string;
};

const ZH_LOCALE = {
    // Commands
    cmdSyncNow: '立即同步',
    cmdDryRun: '预览并同步变更',
    cmdQrLogin: '扫码登录小米账号',
    cmdResetState: '重置同步基线',

    // Notices
    syncStarted: 'Just MiTodo：正在同步…',
    syncSuccess: (summary: string) => `Just MiTodo：同步完成（${summary}）`,
    syncNoChanges: 'Just MiTodo：两端已是最新状态。',
    syncAlreadyRunning: 'Just MiTodo：同步正在进行中，请稍候。',
    syncNotLoggedIn: 'Just MiTodo：尚未登录，请在插件设置中登录小米账号。',
    syncTargetFileNotConfigured:
      'Just MiTodo：请先在插件设置中配置 MiTodo 同步文件路径。',
    syncAuthExpired:
      'Just MiTodo：小米登录态已过期，请在插件设置中重新登录。',
    syncCancelledConfigChanged: 'Just MiTodo：配置已变更，本次同步已取消。',
    syncFailed: (msg: string) => `Just MiTodo：同步失败 — ${msg}`,
    syncUnknownError: '未知错误',
    syncSummaryCreatedLocal: (n: number) => `拉取 ${n} 条`,
    syncSummaryUpdatedLocal: (n: number) => `更新本地 ${n} 条`,
    syncSummaryDeletedLocal: (n: number) => `移除本地 ${n} 条`,
    syncSummaryCreatedRemote: (n: number) => `推送 ${n} 条`,
    syncSummaryUpdatedRemote: (n: number) => `更新云端 ${n} 条`,
    syncSummaryDeletedRemote: (n: number) => `删除云端 ${n} 条`,
    syncSummaryErrors: (n: number) => `失败 ${n} 条`,
    syncSummarySeparator: '，',
    syncConflictNotice: (count: number) =>
      `Just MiTodo：已按最新修改时间解决 ${count} 条同步冲突。`,
    stateResetSuccess: 'Just MiTodo：已重置本地同步基线。',
    syncTargetChangedReset:
      'Just MiTodo：同步目标已变更，已自动重置同步基线以避免误删云端待办。',
    loggedOutSuccess: 'Just MiTodo：已退出登录并清除本地凭据。',

    // QR Modal
    qrModalTitle: '扫码登录小米账号',
    qrModalHint:
      '请使用小米手机系统相机、小米账号或米家 App 扫描下方二维码并确认登录。',
    qrLoading: '正在获取登录二维码…',
    qrWaiting: '等待手机扫码并确认登录…',
    qrSuccess: '登录成功！凭据已安全保存至本机。',
    qrFailed: (msg: string) => `登录失败：${msg}`,
    qrRefresh: '刷新二维码',
    qrCancel: '取消',

    // Web Cookie Modal
    webCookieModalTitle: '粘贴小米云服务 Web Cookie',
    webCookieModalHint:
      '在浏览器登录 i.mi.com 后，从开发者工具的 Network 面板复制 Cookie 请求头（需包含 serviceToken 与 i.mi.com_ph）并粘贴至下方。',
    webCookiePlaceholder: 'userId=...; serviceToken=...; i.mi.com_ph=...',
    webCookieInvalid: 'Cookie 无效：必须包含有效的 serviceToken 字段。',
    webCookieSaved: 'Web Cookie 凭据已安全保存至本机。',
    webCookieSave: '保存 Cookie',
    btnPasteCookie: '手动粘贴 Cookie',

    // Dry-run Modal
    dryRunModalTitle: '同步变更预览',
    dryRunRunning: '正在拉取远端数据并计算变更预览…',
    dryRunEmpty: '两端数据已完全一致，本次同步无任何增删改操作。',
    dryRunActionCreateLocal: '拉取到 Obsidian（新增）',
    dryRunActionUpdateLocal: '更新 Obsidian 任务',
    dryRunActionDeleteLocal: '从 Obsidian 移除',
    dryRunActionCreateRemote: '推送到云端（新增）',
    dryRunActionUpdateRemote: '更新云端任务',
    dryRunActionDeleteRemote: '从云端删除',
    dryRunActionConflict: '同步冲突（保留最新修改）',
    dryRunDetailKeepLocal: '本地已修改且云端已删除 → 保留本地',
    dryRunDetailKeepRemote: '云端已修改且本地已删除 → 保留云端',
    dryRunDetailDuplicateAnchor: (id: string) =>
      `检测到重复锚点 ^mi-${id} → 拆分为新的云端待办`,
    dryRunDetailOrphanAnchor: (id: string) =>
      `孤儿锚点 ^mi-${id} 在云端不存在 → 保守重建为新的云端待办`,
    dryRunDetailRemoteNewer: (title: string) =>
      `云端较新 → 覆盖「${title}」`,
    dryRunDetailLocalNewer: (title: string) =>
      `本地较新 → 覆盖「${title}」`,
    dryRunExecuteNow: '立即执行同步',
    dryRunClose: '关闭',
    dryRunSummaryHeader: (
      total: number,
      conflicts: number,
      localCount: number,
      remoteCount: number,
    ) =>
      `共 ${total} 项变更：冲突 ${conflicts} / 本地变更 ${localCount} / 云端变更 ${remoteCount}`,

    // Settings sections
    secAccount: '账号与通道',
    secFileFormat: '文件与格式',
    secSyncScope: '同步范围',
    secAutoSync: '自动同步',
    secAdvanced: '高级与调试',

    // Account settings
    settingProviderName: '同步通道',
    settingProviderDesc:
      '选择小米云端同步协议，推荐使用 HyperConnect 通道。',
    providerHyperConnect: 'HyperConnect（主力通道）',
    providerWebCookie: 'Web Cookie（备用通道）',
    settingAccountStatusName: '登录状态',
    accountLoggedIn: (maskedId: string) =>
      `已登录（UID：${maskedId}）· 凭据存储于 Obsidian Keychain`,
    accountNotLoggedIn: '未登录',
    btnQrLogin: '扫码登录',
    btnLogout: '退出登录',
    settingCloudHostName: '云服务区域',
    settingCloudHostDesc: '选择账号对应的小米云服务域名。',
    regionDefault: '中国大陆默认（noteapi.micloud.xiaomi.net）',
    regionCn: '中国大陆 CN（cn.noteapi.micloud.xiaomi.net）',
    regionEu: '欧洲区（eu.noteapi.micloud.xiaomi.net）',
    regionUs: '美国区（us.noteapi.micloud.xiaomi.net）',
    settingWebHostName: 'Web 云服务区域（i.mi.com）',
    settingWebHostDesc: '选择备用 Web Cookie 通道对应的小米云服务域名。',
    webRegionDefault: '中国大陆（i.mi.com）',
    webRegionUs: '海外 / 美国（us.i.mi.com）',

    // File & format settings
    settingTaskFormatName: '任务格式',
    settingTaskFormatDesc:
      '自动遵循 Obsidian Tasks 插件配置；本地仅写入纯日期，同步回小米时保留原提醒时分。',
    tasksFormatEmoji: 'Emoji',
    tasksFormatDataview: 'Dataview',
    tasksFormatDetected: (format: string) => `${format}（来自 Tasks 插件）`,
    tasksFormatFallback: (format: string) => `${format}（默认）`,
    settingTargetFileName: '同步文件路径',
    settingTargetFileDesc:
      '选择保管库中已存在的 Markdown 文件用于双向同步小米待办，未配置时将跳过同步。',
    settingTargetFilePlaceholder: '选择 Markdown 文件…',
    settingSectionHeadingName: '同步区域标题（可选）',
    settingSectionHeadingDesc:
      '如填写（例如「## 小米待办」），则仅同步该标题区块下的任务；留空则同步整篇文件。',
    settingSectionHeadingPlaceholder: '## 小米待办',
    settingWriteCreatedName: '写入创建日期',
    settingWriteCreatedDesc:
      '从小米拉取任务时自动附加 Obsidian Tasks 创建日期（➕ YYYY-MM-DD 或 [created:: YYYY-MM-DD]）。',
    settingDefaultTagName: '默认附加标签',
    settingDefaultTagDesc:
      '新拉取的小米待办自动附加的标签（如 #inbox），留空则不附加。',
    settingDefaultTagPlaceholder: '#inbox',

    // Sync scope settings
    settingCompletedScopeName: '已完成任务同步范围',
    settingCompletedScopeDesc: '控制首次或增量同步时是否拉取云端历史已完成待办。',
    scopeIncompleteOnly: '仅同步未完成任务（默认）',
    scopeSinceDate: '同步指定日期之后的已完成任务',
    scopeAll: '同步全部历史已完成任务',
    settingCompletedSinceName: '已完成任务起始日期',
    settingCompletedSinceDesc:
      '仅同步该日期及之后创建或完成的已完成任务（格式 YYYY-MM-DD）。',
    settingDeleteCompletedName: '移除已完成任务时同步删除云端记录',
    settingDeleteCompletedDesc:
      '关闭时，在 Obsidian 中归档或删除已完成任务不会删除小米云端记录。',

    // Auto sync settings
    settingStartupSyncName: '启动自动同步',
    settingStartupSyncDesc: 'Obsidian 工作区加载就绪后自动执行一次同步。',
    settingStartupDelayName: '启动延迟（秒）',
    settingStartupDelayDesc: '工作区就绪后延迟多少秒再触发同步。',
    settingAutoSyncName: '后台定时自动同步',
    settingAutoSyncDesc: '按固定时间间隔在后台自动增量同步。',
    settingAutoSyncIntervalName: '同步间隔（分钟）',
    settingAutoSyncIntervalDesc: '两次后台定时同步之间的间隔分钟数。',
    settingDebounceSyncName: '编辑后自动同步',
    settingDebounceSyncDesc: '修改专属同步文件并停止编辑后自动触发同步。',
    settingDebounceDelayName: '编辑后等待时间（秒）',
    settingDebounceDelayDesc: '停止编辑后等待多少秒触发同步。',

    // Advanced settings
    settingRequestIntervalName: '请求频控间隔（毫秒）',
    settingRequestIntervalDesc: '批量写操作之间的等待间隔，防止触发云端限流。',
    settingDebugLogName: '调试日志',
    settingDebugLogDesc: '开启后在开发者控制台输出脱敏后的同步决策与接口摘要。',
    validationMinInteger: (min: number) => `请输入大于或等于 ${min} 的整数。`,
    validationDefaultTag: '默认标签必须为不含空格的单个标签（例如 #inbox）。',
} satisfies LocaleSchema;

export const LOCALES: Record<'en' | 'zh', LocaleSchema> = {
  en: EN_LOCALE,
  zh: ZH_LOCALE,
};

type LocaleKey = keyof LocaleSchema;

function resolveLocale(): 'zh' | 'en' {
  try {
    const lang = getLanguage();
    return lang.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  } catch {
    return 'en';
  }
}

export function t<K extends LocaleKey>(key: K): LocaleSchema[K] {
  const locale = resolveLocale();
  return LOCALES[locale][key];
}
