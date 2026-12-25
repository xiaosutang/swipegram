import { getGlobal } from '../../global';

import type { ApiChat, ApiMessage, ApiVideo } from '../../api/types';
import type { GlobalState } from '../../global/types';
import type { FeedSettings, FeedSource } from './feedStorage';
import { MAIN_THREAD_ID } from '../../api/types';

import { selectChatMessages } from '../../global/selectors';
import { isLocalMessageId } from '../../util/keys/messageKey';
import { reportRiskEvent } from '../../util/riskGuard';
import { pause } from '../../util/schedulers';
import { callApi } from '../../api/gramjs';

const PAGE_SIZE = 100;
const MAX_BOT_PAGES = 5;
const MAX_CHANNEL_PAGES = 2;
const MAX_CHANNELS = 30;
const MAX_POOL_SIZE = 400;
const FETCH_CONCURRENCY = 2;
const FETCH_DELAY_MS = 250;
const FLOOD_WAIT_PATTERN = /FLOOD_WAIT/i;
const CAPTION_MAX_LENGTH = 120;

export type FeedVideoItem = {
  key: string;
  chatId: string;
  messageId: number;
  chatTitle: string;
  message: ApiMessage;
  video: ApiVideo;
  date: number;
};

export type FeedLoadResult = {
  items: FeedVideoItem[];
  isAborted: boolean;
};

export async function loadFeedVideos(source: FeedSource, settings: FeedSettings): Promise<FeedLoadResult> {
  const global = getGlobal();
  const chatIds = resolveSourceChatIds(global, source, settings);
  if (!chatIds.length) {
    return { items: [], isAborted: false };
  }

  const itemsByKey = new Map<string, FeedVideoItem>();

  chatIds.forEach((chatId) => {
    const chat = global.chats.byId[chatId];
    if (!chat) return;

    const cached = selectChatMessages(global, chatId);
    if (cached) {
      Object.values(cached).forEach((message) => {
        const item = buildFeedVideoItem(chat, message);
        if (item) itemsByKey.set(item.key, item);
      });
    }
  });

  const maxPages = source === 'bots' ? MAX_BOT_PAGES : MAX_CHANNEL_PAGES;
  let isAborted = false;

  for (let i = 0; i < chatIds.length; i += FETCH_CONCURRENCY) {
    if (isAborted) break;

    const batch = chatIds.slice(i, i + FETCH_CONCURRENCY);
    const results = await Promise.all(batch.map(async (chatId) => {
      const chat = getGlobal().chats.byId[chatId];
      if (!chat) return { items: [] as FeedVideoItem[], isAborted: false };

      try {
        return { items: await fetchChatVideos(chat, maxPages), isAborted: false };
      } catch (err) {
        if (FLOOD_WAIT_PATTERN.test(String((err as Error)?.message))) {
          reportRiskEvent('floodWait');
          return { items: [] as FeedVideoItem[], isAborted: true };
        }
        return { items: [] as FeedVideoItem[], isAborted: false };
      }
    }));

    results.forEach((result) => {
      result.items.forEach((item) => itemsByKey.set(item.key, item));
      if (result.isAborted) isAborted = true;
    });

    if (i + FETCH_CONCURRENCY < chatIds.length && !isAborted) {
      await pause(FETCH_DELAY_MS);
    }
  }

  const items = Array.from(itemsByKey.values());
  shuffleInPlace(items);

  return {
    items: items.slice(0, MAX_POOL_SIZE),
    isAborted,
  };
}

export function buildFeedVideoItem(chat: ApiChat, message: ApiMessage): FeedVideoItem | undefined {
  const video = message.content.video;
  if (!video || video.mediaType !== 'video' || video.isRound || video.isGif) return undefined;
  if (message.isScheduled || isLocalMessageId(message.id)) return undefined;

  return {
    key: `${chat.id}:${message.id}`,
    chatId: chat.id,
    messageId: message.id,
    chatTitle: chat.title,
    message,
    video,
    date: message.date,
  };
}

export function getFeedCaption(message: ApiMessage) {
  const text = message.content.text?.text?.trim();
  if (!text) return undefined;

  return text.length > CAPTION_MAX_LENGTH ? `${text.slice(0, CAPTION_MAX_LENGTH)}…` : text;
}

export function resolveSourceChatIds(global: GlobalState, source: FeedSource, settings: FeedSettings) {
  if (source === 'bots') {
    return settings.botChatIds.filter((chatId) => Boolean(global.chats.byId[chatId]));
  }

  if (settings.channelChatIds.length) {
    return settings.channelChatIds.filter((chatId) => Boolean(global.chats.byId[chatId]));
  }

  const listIds = global.chats.listIds.active || [];
  return listIds
    .filter((chatId) => {
      const chat = global.chats.byId[chatId];
      return Boolean(chat && chat.type === 'chatTypeChannel' && !chat.isNotJoined);
    })
    .slice(0, MAX_CHANNELS);
}

async function fetchChatVideos(chat: ApiChat, maxPages: number): Promise<FeedVideoItem[]> {
  const items: FeedVideoItem[] = [];
  const seenIds = new Set<number>();
  let offsetId: number | undefined;

  for (let page = 0; page < maxPages; page++) {
    const result = await callApi('fetchMessages', {
      chat,
      threadId: MAIN_THREAD_ID,
      offsetId,
      addOffset: offsetId !== undefined ? 0 : undefined,
      limit: PAGE_SIZE,
    });

    if (!result?.messages?.length) break;

    result.messages.forEach((message) => {
      if (seenIds.has(message.id)) return;
      seenIds.add(message.id);

      const item = buildFeedVideoItem(chat, message);
      if (item) items.push(item);
    });

    const oldestId = result.messages.reduce((minId, message) => Math.min(minId, message.id), Infinity);
    if (!Number.isFinite(oldestId)) break;
    if (offsetId !== undefined && oldestId >= offsetId) break;
    if (result.messages.length < PAGE_SIZE) break;

    offsetId = oldestId;
  }

  return items;
}

function shuffleInPlace<T>(items: T[]) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
}
