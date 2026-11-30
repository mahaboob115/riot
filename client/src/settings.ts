import type { Settings } from './types';

const DEFAULTS: Settings = { readReceipts: true, typing: true, notify: true, theme: 'emerald' };

/**
 * Load user settings (v2 migrates legacy sessions where readReceipts/typing/notify
 * were previously saved as false by old defaults, while preserving chosen theme).
 */
export function loadSettings(userId: string): Settings {
  try {
    const v2 = localStorage.getItem(`settings_v2:${userId}`);
    if (v2) return { ...DEFAULTS, ...JSON.parse(v2) };
    const legacy = localStorage.getItem(`settings:${userId}`);
    if (legacy) {
      const parsed = JSON.parse(legacy) as Partial<Settings>;
      const migrated: Settings = { ...DEFAULTS, theme: parsed.theme ?? DEFAULTS.theme };
      localStorage.setItem(`settings_v2:${userId}`, JSON.stringify(migrated));
      return migrated;
    }
    return DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

export function saveSettings(userId: string, s: Settings) {
  localStorage.setItem(`settings_v2:${userId}`, JSON.stringify(s));
}
