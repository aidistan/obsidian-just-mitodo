import { App, normalizePath } from 'obsidian';
import type { TaskFormat } from '../types';

export interface TasksFormatDetection {
  format: TaskFormat;
  detected: boolean;
}

const TASKS_PLUGIN_ID = 'obsidian-tasks-plugin';

function mapTasksFormatValue(raw: unknown): TaskFormat | null {
  if (raw === 'dataview') return 'dataview';
  if (raw === 'tasksPluginEmoji') return 'emoji';
  return null;
}

/**
 * Detect the active task format configured in the Obsidian Tasks plugin.
 * Reads `data.json` via `app.vault.adapter` for full desktop + mobile compatibility,
 * and falls back safely to `'emoji'` when Tasks is not installed.
 */
export async function detectTasksPluginFormat(
  app: App,
): Promise<TasksFormatDetection> {
  try {
    const configPath = normalizePath(
      `${app.vault.configDir}/plugins/${TASKS_PLUGIN_ID}/data.json`,
    );
    const exists = await app.vault.adapter.exists(configPath);
    if (!exists) {
      return { format: 'emoji', detected: false };
    }
    const raw = await app.vault.adapter.read(configPath);
    const parsed = JSON.parse(raw) as { taskFormat?: unknown };
    const mapped = mapTasksFormatValue(parsed?.taskFormat);
    if (mapped) {
      return { format: mapped, detected: true };
    }
    return { format: 'emoji', detected: true };
  } catch {
    return { format: 'emoji', detected: false };
  }
}
