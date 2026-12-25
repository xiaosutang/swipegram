import { setTrustedChatIds } from '../../util/riskGuard';
import { createSignal } from '../../util/signals';

export type FeedSource = 'bots' | 'channels';

export type FeedSettings = {
  botChatIds: string[];
  channelChatIds: string[];
  savedVideosChatId?: string;
  favoriteChatId?: string;
  preloadCount: number;
};

export type FeedHistoryEntry = {
  chatId: string;
  messageId: number;
  chatTitle: string;
  caption?: string;
  date: number;
  watchedAt: number;
};

const SETTINGS_KEY = 'swipegram.customFeed.settings.v1';
const HISTORY_KEY = 'swipegram.customFeed.history.v1';
const HISTORY_LIMIT = 300;
const DEFAULT_PRELOAD_COUNT = 2;
const MAX_PRELOAD_COUNT = 5;

const [getSettings, setSettings] = createSignal<FeedSettings>(loadSettings());
const [getHistory, setHistory] = createSignal<FeedHistoryEntry[]>(loadHistory());

export { getSettings as getFeedSettings, getHistory as getFeedHistory };

export function updateFeedSettings(patch: Partial<FeedSettings>) {
  const next = {
    ...getSettings(),
    ...patch,
  };
  setSettings(next);
  persist(SETTINGS_KEY, next);
  applyTrustedChats(next);
}

export function addFeedHistoryEntry(entry: FeedHistoryEntry) {
  const filtered = getHistory().filter(
    (item) => item.chatId !== entry.chatId || item.messageId !== entry.messageId,
  );
  const next = [entry, ...filtered].slice(0, HISTORY_LIMIT);
  setHistory(next);
  persist(HISTORY_KEY, next);
}

export function clearFeedHistory() {
  setHistory([]);
  persist(HISTORY_KEY, []);
}

export function sanitizePreloadCount(value: number) {
  if (!Number.isFinite(value)) return DEFAULT_PRELOAD_COUNT;
  return Math.min(Math.max(Math.round(value), 0), MAX_PRELOAD_COUNT);
}

export { MAX_PRELOAD_COUNT };

function loadSettings(): FeedSettings {
  const raw = readJson<Partial<FeedSettings>>(SETTINGS_KEY);
  const settings: FeedSettings = {
    botChatIds: Array.isArray(raw?.botChatIds) ? raw.botChatIds.filter(isString) : [],
    channelChatIds: Array.isArray(raw?.channelChatIds) ? raw.channelChatIds.filter(isString) : [],
    savedVideosChatId: isString(raw?.savedVideosChatId) ? raw.savedVideosChatId : undefined,
    favoriteChatId: isString(raw?.favoriteChatId) ? raw.favoriteChatId : undefined,
    preloadCount: sanitizePreloadCount(raw?.preloadCount ?? DEFAULT_PRELOAD_COUNT),
  };
  applyTrustedChats(settings);
  return settings;
}

function loadHistory(): FeedHistoryEntry[] {
  const raw = readJson<FeedHistoryEntry[]>(HISTORY_KEY);
  if (!Array.isArray(raw)) return [];

  return raw.filter((entry) => (
    isString(entry?.chatId)
    && typeof entry?.messageId === 'number'
    && typeof entry?.watchedAt === 'number'
  ));
}

function applyTrustedChats(settings: FeedSettings) {
  setTrustedChatIds([
    ...settings.botChatIds,
    settings.savedVideosChatId,
    settings.favoriteChatId,
  ].filter(isString));
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function readJson<T>(key: string): T | undefined {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : undefined;
  } catch {
    return undefined;
  }
}

function persist(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage may be unavailable or full, settings stay in memory
  }
}
