import { getActions, getGlobal } from '../../global';

import type { ApiMessage, ApiOnProgress, ApiReaction } from '../../api/types';
import type { FeedVideoItem } from './feedData';
import type { FeedSettings } from './feedStorage';
import { ApiMediaFormat, MAIN_THREAD_ID } from '../../api/types';

import {
  getMediaFilename, getMediaHash, getUserReactions, isSameReaction, updateReactionCount,
} from '../../global/helpers';
import {
  selectActiveDownloads, selectChat, selectChatLastMessageId, selectChatMessage,
  selectIsCurrentUserPremium,
} from '../../global/selectors';
import { selectMessageDownloadableMedia } from '../../global/selectors/media';
import generateUniqueId from '../../util/generateUniqueId';
import * as mediaLoader from '../../util/mediaLoader';
import { enqueueDownload } from '../../util/riskGuard';
import { pause } from '../../util/schedulers';
import { callApi } from '../../api/gramjs';
import { getFeedSettings } from './feedStorage';

const LIKE_EMOJI = '❤️';
const LIKE_REACTION: ApiReaction = { type: 'emoji', emoticon: LIKE_EMOJI };
const DOWNLOAD_POLL_INTERVAL_MS = 300;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_VIDEO_EXTENSION = '.mp4';

export type SaveVideoStatus = 'queued' | 'saving' | 'done' | 'failed' | 'canceled';

export function isNativeIOS() {
  return Boolean((window as unknown as { __SWIPEGRAM_IOS__?: boolean }).__SWIPEGRAM_IOS__);
}

export function notifyNativeOverlayState(isOpen: boolean) {
  const webkit = (window as unknown as {
    webkit?: { messageHandlers?: { swipegramStatus?: { postMessage: (value: string) => void } } };
  }).webkit;
  webkit?.messageHandlers?.swipegramStatus?.postMessage(isOpen ? 'light' : 'auto');
}

export function getFeedMessage(item: FeedVideoItem) {
  const global = getGlobal();
  return selectChatMessage(global, item.chatId, item.messageId) || item.message;
}

export function getFeedLikeState(message: ApiMessage) {
  const userReactions = getUserReactions(message);
  const isLiked = userReactions.some((reaction) => isSameReaction(reaction, LIKE_REACTION));
  const likeCount = message.reactions?.results?.find(
    (result) => isSameReaction(result.reaction, LIKE_REACTION),
  )?.count || 0;

  return { isLiked, likeCount };
}

export function buildOptimisticLikeMessage(message: ApiMessage) {
  const userReactions = getUserReactions(message);
  const isLiked = userReactions.some((reaction) => isSameReaction(reaction, LIKE_REACTION));
  const nextUserReactions = isLiked
    ? userReactions.filter((reaction) => !isSameReaction(reaction, LIKE_REACTION))
    : [...userReactions, LIKE_REACTION];
  const results = updateReactionCount(message.reactions?.results || [], nextUserReactions);

  return {
    ...message,
    reactions: {
      ...message.reactions,
      results,
    },
  } satisfies ApiMessage;
}

export async function sendFeedLikeToggle(item: FeedVideoItem, message: ApiMessage) {
  const global = getGlobal();
  const chat = selectChat(global, item.chatId);
  if (!chat) return;

  const globalMessage = selectChatMessage(global, item.chatId, item.messageId);
  if (globalMessage) {
    getActions().toggleReaction({
      chatId: item.chatId,
      messageId: item.messageId,
      reaction: LIKE_REACTION,
      shouldAddToRecent: true,
    });
    return;
  }

  const userReactions = getUserReactions(message);
  const isLiked = userReactions.some((reaction) => isSameReaction(reaction, LIKE_REACTION));
  const nextReactions = (isLiked
    ? userReactions.filter((reaction) => !isSameReaction(reaction, LIKE_REACTION))
    : [...userReactions, LIKE_REACTION]
  ).filter((reaction): reaction is ApiReaction => reaction.type !== 'paid');

  await callApi('sendReaction', {
    chat,
    messageId: item.messageId,
    reactions: nextReactions,
    shouldAddToRecent: true,
  });
}

export async function forwardFeedMessageSilently(
  item: FeedVideoItem,
  toChatId: string,
  message?: ApiMessage,
) {
  const global = getGlobal();
  const fromChat = selectChat(global, item.chatId);
  const toChat = selectChat(global, toChatId);
  if (!fromChat || !toChat) return false;

  const targetMessage = message || getFeedMessage(item);
  const isCurrentUserPremium = selectIsCurrentUserPremium(global);
  const lastMessageId = selectChatLastMessageId(global, toChat.id);

  await callApi('forwardMessages', {
    fromChat,
    toChat,
    toThreadId: MAIN_THREAD_ID,
    messages: [targetMessage],
    isSilent: true,
    isCurrentUserPremium,
    lastMessageId,
    wasDrafted: false,
  });

  return true;
}

export async function favoriteFeedItem(item: FeedVideoItem, settings: FeedSettings) {
  const targetChatId = settings.favoriteChatId || getGlobal().currentUserId;
  if (!targetChatId) return false;

  return forwardFeedMessageSilently(item, targetChatId);
}

export async function saveFeedVideo(
  item: FeedVideoItem,
  settings: FeedSettings,
  onStatus?: (status: SaveVideoStatus, progress?: number) => void,
) {
  const key = `save:${item.chatId}:${item.messageId}`;
  const state: { result: SaveVideoStatus } = { result: 'canceled' };
  let iosProgressCallback: ApiOnProgress | undefined;
  let iosHash: string | undefined;

  onStatus?.('queued', 0);

  await enqueueDownload(key, async () => {
    onStatus?.('saving', 0);

    const global = getGlobal();
    const message = selectChatMessage(global, item.chatId, item.messageId) || item.message;
    const media = selectMessageDownloadableMedia(global, message) || item.video;
    const hash = getMediaHash(media, 'download');
    if (!hash) {
      state.result = 'failed';
      onStatus?.('failed');
      return;
    }

    const filename = buildSaveFilename(media, message);

    try {
      if (isNativeIOS()) {
        iosHash = hash;
        iosProgressCallback = (progress: number) => onStatus?.('saving', progress);
        const isSaved = await saveVideoOnIOS(hash, filename, iosProgressCallback);
        if (!isSaved) {
          state.result = 'canceled';
          onStatus?.('canceled');
          return;
        }
      } else {
        getActions().downloadMedia({ media, originMessage: message });
        await waitForManagerDownload(hash);
        if (state.result === 'canceled') {
          onStatus?.('canceled');
          return;
        }
      }

      if (settings.savedVideosChatId) {
        await forwardFeedMessageSilently(item, settings.savedVideosChatId, message);
      }

      state.result = 'done';
      onStatus?.('done', 1);
    } catch {
      state.result = 'failed';
      onStatus?.('failed');
    }
  }, () => {
    state.result = 'canceled';
    if (iosProgressCallback) {
      mediaLoader.cancelProgress(iosProgressCallback);
      iosProgressCallback = undefined;
    }
    if (iosHash) {
      mediaLoader.release(iosHash);
      iosHash = undefined;
    }
    const global = getGlobal();
    const message = selectChatMessage(global, item.chatId, item.messageId) || item.message;
    const media = selectMessageDownloadableMedia(global, message) || item.video;
    const hash = getMediaHash(media, 'download');
    if (hash) {
      getActions().cancelMediaHashDownloads({ mediaHashes: [hash] });
    }
  });

  return state.result;
}

export async function saveMessageVideo(
  chatId: string,
  message: ApiMessage,
  onStatus?: (status: SaveVideoStatus, progress?: number) => void,
) {
  const video = message.content.video;
  if (!video) return false;

  const global = getGlobal();
  const chat = selectChat(global, chatId);
  if (!chat) return false;

  const item: FeedVideoItem = {
    key: `${chatId}:${message.id}`,
    chatId,
    messageId: message.id,
    chatTitle: chat.title,
    message,
    video,
    date: message.date,
  };

  const result = await saveFeedVideo(item, getFeedSettings(), onStatus);
  return result === 'done';
}

function buildSaveFilename(media: Parameters<typeof getMediaFilename>[0], message: ApiMessage) {
  const baseName = getMediaFilename(media) || `swipegram-${message.id}${DEFAULT_VIDEO_EXTENSION}`;
  return baseName.includes('.') ? baseName : `${baseName}${DEFAULT_VIDEO_EXTENSION}`;
}

async function waitForManagerDownload(hash: string) {
  const deadline = Date.now() + DOWNLOAD_TIMEOUT_MS;
  await pause(DOWNLOAD_POLL_INTERVAL_MS);

  while (Date.now() < deadline) {
    if (!selectActiveDownloads(getGlobal())[hash]) return;
    await pause(DOWNLOAD_POLL_INTERVAL_MS);
  }
}

async function saveVideoOnIOS(hash: string, filename: string, onProgress: ApiOnProgress) {
  const uniqueId = generateUniqueId();
  const blobUrl = await mediaLoader.fetch(hash, ApiMediaFormat.BlobUrl, onProgress, uniqueId);
  if (!blobUrl) return false;

  try {
    const response = await fetch(blobUrl);
    const blob = await response.blob();
    return await postBlobToNative(blob, filename);
  } finally {
    mediaLoader.removeCallback(hash, uniqueId);
    mediaLoader.release(hash);
  }
}

async function postBlobToNative(blob: Blob, filename: string) {
  const response = await fetch(`/__native/save?name=${encodeURIComponent(filename)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: blob,
  });

  if (!response.ok) return false;

  return true;
}
