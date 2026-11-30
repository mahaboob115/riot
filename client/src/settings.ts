import type { Settings } from './types';

const DEFAULTS: Settings = { readReceipts: true, typing: true, notify: false, theme: 'emerald' };

/** Load user settings with read receipts and typing indicators enabled by default (can be turned off in Settings). */
export function loadSettings(userId: string): Settings {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(`settings:${userId}`) ?? '{}') };
  } catch {
    return DEFAULTS;
  }
}

export function saveSettings(userId: string, s: Settings) {
  localStorage.setItem(`settings:${userId}`, JSON.stringify(s));
}
