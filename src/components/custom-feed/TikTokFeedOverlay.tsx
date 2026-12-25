import { memo, useEffect, useMemo, useRef, useState } from '../../lib/teact/teact';
import { getActions } from '../../global';

import type { ApiMessage } from '../../api/types';
import type { SaveVideoStatus } from './feedActions';
import type { FeedVideoItem } from './feedData';

import { getMediaFormat, getMediaThumbUri, getVideoMediaHash } from '../../global/helpers';
import buildClassName from '../../util/buildClassName';
import { formatMediaDuration } from '../../util/dates/duration';
import * as mediaLoader from '../../util/mediaLoader';
import { cancelDownload, getDownloadQueueState } from '../../util/riskGuard';
import {
  buildOptimisticLikeMessage, favoriteFeedItem, getFeedLikeState, getFeedMessage, notifyNativeOverlayState,
  saveFeedVideo, sendFeedLikeToggle,
} from './feedActions';
import { getFeedCaption, loadFeedVideos } from './feedData';
import { getFeedSource, getIsFeedOpen, setFeedSource, setIsFeedOpen } from './feedState';
import { addFeedHistoryEntry, getFeedSettings } from './feedStorage';

import useDerivedState from '../../hooks/useDerivedState';
import useLastCallback from '../../hooks/useLastCallback';
import useMedia from '../../hooks/useMedia';

import Icon from '../common/icons/Icon';
import Portal from '../ui/Portal';
import Spinner from '../ui/Spinner';
import FeedCommentSheet from './FeedCommentSheet';
import FeedHistorySheet from './FeedHistorySheet';
import FeedSettingsSheet from './FeedSettingsSheet';

import styles from './TikTokFeedOverlay.module.scss';

const SWIPE_DISTANCE_RATIO = 0.16;
const SWIPE_MAX_THRESHOLD_PX = 130;
const SWIPE_MIN_VELOCITY = 0.45;
const SWIPE_MOVE_START_PX = 8;
const DOUBLE_TAP_MS = 280;
const WHEEL_COOLDOWN_MS = 420;
const WHEEL_MIN_DELTA = 18;
const SAVE_STATE_RESET_MS = 2400;

type SaveState = {
  status: SaveVideoStatus;
  progress: number;
};

type FavoriteState = 'idle' | 'busy' | 'done';

type FeedVideoSlideProps = {
  item: FeedVideoItem;
  isActive: boolean;
  isMuted: boolean;
  offsetPercent: number;
  isDragging: boolean;
  swipeMovedRef: { current: boolean };
  onDoubleTapLike: (item: FeedVideoItem) => void;
  onRequestMute: () => void;
};

const FeedVideoSlide = memo(({
  item,
  isActive,
  isMuted,
  offsetPercent,
  isDragging,
  swipeMovedRef,
  onDoubleTapLike,
  onRequestMute,
}: FeedVideoSlideProps) => {
  const videoRef = useRef<HTMLVideoElement>();
  const lastTapRef = useRef(0);
  const singleTapTimerRef = useRef<number>();
  const [isPlaying, setIsPlaying] = useState(true);
  const [likeBurstKey, setLikeBurstKey] = useState(0);

  const inlineHash = useMemo(() => getVideoMediaHash(item.video, 'inline'), [item.video]);
  const inlineFormat = useMemo(() => getMediaFormat(item.video, 'inline'), [item.video]);
  const loadedMedia = useMedia(inlineHash, false, inlineFormat);
  const mediaSource = loadedMedia || item.video.blobUrl;
  const poster = useMemo(() => getMediaThumbUri(item.video), [item.video]);
  const durationLabel = item.video.duration ? formatMediaDuration(item.video.duration) : undefined;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !mediaSource) return undefined;

    video.muted = isMuted;
    if (isActive && isPlaying) {
      video.play().catch(() => {
        if (!isMuted) onRequestMute();
      });
    } else {
      video.pause();
    }

    return undefined;
  }, [isActive, isMuted, isPlaying, mediaSource, onRequestMute]);

  useEffect(() => {
    if (!isActive) {
      setIsPlaying(true);
    }
  }, [isActive]);

  useEffect(() => {
    return () => {
      if (singleTapTimerRef.current !== undefined) {
        window.clearTimeout(singleTapTimerRef.current);
      }
    };
  }, []);

  const handleVideoClick = useLastCallback((e: React.MouseEvent<HTMLVideoElement>) => {
    e.stopPropagation();
    if (swipeMovedRef.current) return;

    const now = Date.now();
    if (now - lastTapRef.current < DOUBLE_TAP_MS) {
      lastTapRef.current = 0;
      if (singleTapTimerRef.current !== undefined) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = undefined;
      }
      setLikeBurstKey((key) => key + 1);
      onDoubleTapLike(item);
      return;
    }

    lastTapRef.current = now;
    singleTapTimerRef.current = window.setTimeout(() => {
      singleTapTimerRef.current = undefined;
      setIsPlaying((prev) => !prev);
    }, DOUBLE_TAP_MS);
  });

  const slideStyle = `transform: translate3d(0, calc(${offsetPercent}% + var(--feed-drag-offset, 0px)), 0);`;
  const isVisible = Math.abs(offsetPercent) <= 100;

  return (
    <div
      className={buildClassName(styles.slide, !isDragging && styles.slideAnimated)}
      style={slideStyle}
      aria-hidden={!isVisible}
    >
      {mediaSource ? (
        <video
          ref={videoRef}
          className={styles.video}
          src={mediaSource}
          poster={poster}
          playsInline
          loop
          preload={isActive ? 'auto' : 'metadata'}
          disablePictureInPicture
          onClick={handleVideoClick}
        />
      ) : (
        <div className={styles.videoPlaceholder}>
          <Spinner color="white" />
        </div>
      )}
      {Boolean(likeBurstKey) && (
        <span key={likeBurstKey} className={styles.likeBurst}>❤️</span>
      )}
      {isActive && !isPlaying && (
        <span className={styles.pausedBadge}>
          <Icon name="play" />
        </span>
      )}
      {isActive && Boolean(durationLabel) && (
        <span className={styles.durationBadge}>{durationLabel}</span>
      )}
    </div>
  );
});

const TikTokFeedOverlay = () => {
  const actions = getActions();

  const isOpen = useDerivedState(getIsFeedOpen);
  const source = useDerivedState(getFeedSource);
  const settings = useDerivedState(getFeedSettings);
  const downloadState = useDerivedState(getDownloadQueueState);

  const [items, setItems] = useState<FeedVideoItem[]>([]);
  const [index, setIndex] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [isMuted, setIsMuted] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [messageOverrides, setMessageOverrides] = useState<Record<string, ApiMessage>>({});
  const [saveStates, setSaveStates] = useState<Record<string, SaveState>>({});
  const [favoriteStates, setFavoriteStates] = useState<Record<string, FavoriteState>>({});
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const [commentItem, setCommentItem] = useState<FeedVideoItem | undefined>();

  const viewportRef = useRef<HTMLDivElement>();
  const loadTokenRef = useRef(0);
  const swipeMovedRef = useRef(false);
  const dragStateRef = useRef<{ pointerId: number; startY: number; startTime: number }>();
  const wheelStateRef = useRef({ lastTime: 0 });
  const saveResetTimersRef = useRef<Record<string, number>>({});

  const activeItem = items[index];
  const activeMessage = activeItem ? (messageOverrides[activeItem.key] || getFeedMessage(activeItem)) : undefined;
  const likeState = activeMessage ? getFeedLikeState(activeMessage) : { isLiked: false, likeCount: 0 };

  const loadPool = useLastCallback(async () => {
    const token = ++loadTokenRef.current;
    setIsLoading(true);
    setError(undefined);
    setItems([]);
    setIndex(0);
    setMessageOverrides({});
    setSaveStates({});
    setFavoriteStates({});

    try {
      const result = await loadFeedVideos(source, settings);
      if (token !== loadTokenRef.current) return;

      setItems(result.items);
      if (!result.items.length) {
        setError(source === 'bots' && !settings.botChatIds.length
          ? '还没有绑定解析 Bot，去设置里选择吧'
          : '还没有找到可播放的视频');
      }
    } catch {
      if (token !== loadTokenRef.current) return;
      setError('加载失败，请检查网络后重试');
    } finally {
      if (token === loadTokenRef.current) {
        setIsLoading(false);
      }
    }
  });

  useEffect(() => {
    if (!isOpen || isSettingsOpen) return;

    void loadPool();
  }, [isOpen, isSettingsOpen, source, settings.botChatIds, settings.channelChatIds, loadPool]);

  useEffect(() => {
    notifyNativeOverlayState(isOpen);
  }, [isOpen]);

  const setDragOffsetStyle = useLastCallback((offsetPx: number) => {
    viewportRef.current?.style.setProperty('--feed-drag-offset', `${offsetPx}px`);
  });

  useEffect(() => {
    if (!isOpen) {
      setIsSettingsOpen(false);
      setIsHistoryOpen(false);
      setCommentItem(undefined);
      setDragOffsetStyle(0);
      setIsDragging(false);
    }
  }, [isOpen, setDragOffsetStyle]);

  useEffect(() => {
    if (!isOpen || !activeItem) return;

    addFeedHistoryEntry({
      chatId: activeItem.chatId,
      messageId: activeItem.messageId,
      chatTitle: activeItem.chatTitle,
      caption: getFeedCaption(activeItem.message),
      date: activeItem.date,
      watchedAt: Date.now(),
    });
  }, [isOpen, activeItem]);

  useEffect(() => {
    if (!isOpen || !items.length) return;

    const start = index + 1;
    const end = Math.min(items.length, start + settings.preloadCount);
    for (let i = start; i < end; i++) {
      const video = items[i].video;
      const hash = getVideoMediaHash(video, 'inline');
      if (!hash) continue;

      mediaLoader.fetch(hash, getMediaFormat(video, 'inline')).catch(() => undefined);
    }
  }, [isOpen, index, items, settings.preloadCount]);

  const clearSaveTimer = useLastCallback((key: string) => {
    const timer = saveResetTimersRef.current[key];
    if (timer !== undefined) {
      window.clearTimeout(timer);
      delete saveResetTimersRef.current[key];
    }
  });

  const changeIndex = useLastCallback((nextIndex: number) => {
    if (!items.length) return;

    if (nextIndex >= items.length) {
      void loadPool();
      return;
    }

    const clampedIndex = Math.max(0, Math.min(nextIndex, items.length - 1));
    if (clampedIndex === index) return;

    const currentItem = items[index];
    if (currentItem) {
      const currentSave = saveStates[currentItem.key];
      if (currentSave && (currentSave.status === 'queued' || currentSave.status === 'saving')) {
        cancelDownload(`save:${currentItem.chatId}:${currentItem.messageId}`);
        clearSaveTimer(currentItem.key);
        setSaveStates((prev) => ({
          ...prev,
          [currentItem.key]: { status: 'canceled', progress: 0 },
        }));
      }
    }

    setIndex(clampedIndex);
  });

  const handlePointerDown = useLastCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest?.('[data-feed-interactive]')) return;

    swipeMovedRef.current = false;
    dragStateRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startTime: Date.now(),
    };
    setIsDragging(true);
    setDragOffsetStyle(0);
  });

  const handlePointerMove = useLastCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const dragState = dragStateRef.current;
    if (!dragState || dragState.pointerId !== e.pointerId) return;

    const deltaY = e.clientY - dragState.startY;
    if (Math.abs(deltaY) > SWIPE_MOVE_START_PX) {
      swipeMovedRef.current = true;
    }
    setDragOffsetStyle(deltaY);
  });

  const handlePointerUp = useLastCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const dragState = dragStateRef.current;
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    dragStateRef.current = undefined;

    const deltaY = e.clientY - dragState.startY;
    const duration = Math.max(Date.now() - dragState.startTime, 1);
    const velocity = Math.abs(deltaY) / duration;
    const threshold = Math.min(window.innerHeight * SWIPE_DISTANCE_RATIO, SWIPE_MAX_THRESHOLD_PX);

    setDragOffsetStyle(0);
    setIsDragging(false);

    if (deltaY < -threshold || (deltaY < -24 && velocity > SWIPE_MIN_VELOCITY)) {
      changeIndex(index + 1);
    } else if (deltaY > threshold || (deltaY > 24 && velocity > SWIPE_MIN_VELOCITY)) {
      changeIndex(index - 1);
    }
  });

  const handlePointerCancel = useLastCallback(() => {
    dragStateRef.current = undefined;
    setDragOffsetStyle(0);
    setIsDragging(false);
  });

  const handleWheel = useLastCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const now = Date.now();
    if (now - wheelStateRef.current.lastTime < WHEEL_COOLDOWN_MS) return;
    if (Math.abs(e.deltaY) < WHEEL_MIN_DELTA) return;

    wheelStateRef.current.lastTime = now;
    if (e.deltaY > 0) {
      changeIndex(index + 1);
    } else {
      changeIndex(index - 1);
    }
  });

  const handleRequestMute = useLastCallback(() => {
    setIsMuted(true);
  });

  const handleDoubleTapLike = useLastCallback((item: FeedVideoItem) => {
    const currentMessage = messageOverrides[item.key] || getFeedMessage(item);
    const { isLiked } = getFeedLikeState(currentMessage);
    if (isLiked) return;

    const nextMessage = buildOptimisticLikeMessage(currentMessage);
    setMessageOverrides((prev) => ({ ...prev, [item.key]: nextMessage }));
    void sendFeedLikeToggle(item, currentMessage).catch(() => {
      setMessageOverrides((prev) => ({ ...prev, [item.key]: currentMessage }));
    });
  });

  const handleLikeClick = useLastCallback(() => {
    if (!activeItem || !activeMessage) return;

    const currentMessage = activeMessage;
    const nextMessage = buildOptimisticLikeMessage(currentMessage);
    setMessageOverrides((prev) => ({ ...prev, [activeItem.key]: nextMessage }));
    void sendFeedLikeToggle(activeItem, currentMessage).catch(() => {
      setMessageOverrides((prev) => ({ ...prev, [activeItem.key]: currentMessage }));
    });
  });

  const handleFavoriteClick = useLastCallback(() => {
    if (!activeItem) return;
    const key = activeItem.key;
    if (favoriteStates[key] === 'busy' || favoriteStates[key] === 'done') return;

    setFavoriteStates((prev) => ({ ...prev, [key]: 'busy' }));
    void favoriteFeedItem(activeItem, settings)
      .then((isDone) => {
        setFavoriteStates((prev) => ({ ...prev, [key]: isDone ? 'done' : 'idle' }));
      })
      .catch(() => {
        setFavoriteStates((prev) => ({ ...prev, [key]: 'idle' }));
      });
  });

  const handleSaveClick = useLastCallback(() => {
    if (!activeItem) return;
    const item = activeItem;
    const key = item.key;
    const currentSave = saveStates[key];
    if (currentSave && (currentSave.status === 'queued' || currentSave.status === 'saving')) return;

    clearSaveTimer(key);
    setSaveStates((prev) => ({ ...prev, [key]: { status: 'queued', progress: 0 } }));

    void saveFeedVideo(item, settings, (status, progress) => {
      setSaveStates((prev) => ({
        ...prev,
        [key]: { status, progress: progress ?? 0 },
      }));

      if (status === 'done' || status === 'failed') {
        clearSaveTimer(key);
        saveResetTimersRef.current[key] = window.setTimeout(() => {
          delete saveResetTimersRef.current[key];
          setSaveStates((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
          });
        }, SAVE_STATE_RESET_MS);
      }
    });
  });

  const handleClose = useLastCallback(() => {
    setIsFeedOpen(false);
  });

  const handleOpenSettings = useLastCallback(() => {
    setIsSettingsOpen(true);
  });

  const handleOpenHistory = useLastCallback(() => {
    setIsHistoryOpen(true);
  });

  const handleOpenComments = useLastCallback(() => {
    if (!activeItem || !activeMessage?.hasComments) return;
    setCommentItem(activeItem);
  });

  const handleCloseComments = useLastCallback(() => setCommentItem(undefined));
  const handleCloseSettings = useLastCallback(() => setIsSettingsOpen(false));
  const handleCloseHistory = useLastCallback(() => setIsHistoryOpen(false));

  const handleSourceChange = useLastCallback((nextSource: 'bots' | 'channels') => {
    if (nextSource === source) return;
    setFeedSource(nextSource);
  });

  const handleJumpToHistory = useLastCallback((chatId: string, messageId: number) => {
    setIsHistoryOpen(false);
    setIsFeedOpen(false);
    actions.openChat({ id: chatId });
    actions.focusMessage({ chatId, messageId });
  });

  useEffect(() => {
    if (!isOpen) return undefined;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (commentItem) {
          setCommentItem(undefined);
        } else if (isSettingsOpen) {
          setIsSettingsOpen(false);
        } else if (isHistoryOpen) {
          setIsHistoryOpen(false);
        } else {
          setIsFeedOpen(false);
        }
        return;
      }

      if (commentItem || isSettingsOpen || isHistoryOpen) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        changeIndex(index + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        changeIndex(index - 1);
      } else if (e.key === 'm' || e.key === 'M') {
        setIsMuted((prev) => !prev);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, commentItem, isSettingsOpen, isHistoryOpen, index, changeIndex]);

  if (!isOpen) return undefined;

  const visibleIndices: number[] = [];
  for (let i = index - 1; i <= index + 1; i++) {
    if (i >= 0 && i < items.length) visibleIndices.push(i);
  }

  const currentSaveState = activeItem ? saveStates[activeItem.key] : undefined;
  const currentFavoriteState = activeItem ? favoriteStates[activeItem.key] : undefined;
  const isSaving = currentSaveState?.status === 'queued' || currentSaveState?.status === 'saving';
  const pendingDownloads = downloadState.activeCount + downloadState.pendingCount;

  return (
    <Portal>
      <div className={styles.overlay}>
        <div
          ref={viewportRef}
          className={styles.viewport}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerCancel}
          onWheel={handleWheel}
        >
          {items.length ? visibleIndices.map((itemIndex) => {
            const item = items[itemIndex];
            return (
              <FeedVideoSlide
                key={item.key}
                item={item}
                isActive={itemIndex === index}
                isMuted={isMuted}
                offsetPercent={(itemIndex - index) * 100}
                isDragging={isDragging}
                swipeMovedRef={swipeMovedRef}
                onDoubleTapLike={handleDoubleTapLike}
                onRequestMute={handleRequestMute}
              />
            );
          }) : undefined}

          <div className={styles.topBar} data-feed-interactive>
            <button type="button" className={styles.glassButton} onClick={handleClose} aria-label="退出刷视频">
              <Icon name="arrow-left" />
            </button>

            <div className={styles.sourceSwitch}>
              <button
                type="button"
                className={buildClassName(styles.sourceOption, source === 'bots' && styles.sourceOptionActive)}
                onClick={() => handleSourceChange('bots')}
              >
                解析库
              </button>
              <button
                type="button"
                className={buildClassName(styles.sourceOption, source === 'channels' && styles.sourceOptionActive)}
                onClick={() => handleSourceChange('channels')}
              >
                频道
              </button>
            </div>

            <div className={styles.topActions}>
              {pendingDownloads > 0 && (
                <span className={styles.queueBadge}>{`下载 ${pendingDownloads}`}</span>
              )}
              <button
                type="button"
                className={styles.glassButton}
                onClick={() => setIsMuted((prev) => !prev)}
                aria-label={isMuted ? '开启声音' : '静音'}
              >
                <Icon name={isMuted ? 'mute' : 'unmute'} />
              </button>
              <button
                type="button"
                className={styles.glassButton}
                onClick={handleOpenHistory}
                aria-label="浏览记录"
              >
                <Icon name="clock" />
              </button>
              <button
                type="button"
                className={styles.glassButton}
                onClick={handleOpenSettings}
                aria-label="刷视频设置"
              >
                <Icon name="settings" />
              </button>
            </div>
          </div>

          {activeItem && activeMessage && (
            <>
              <div className={styles.actionBar} data-feed-interactive>
                <div className={styles.actionItem}>
                  <button
                    type="button"
                    className={buildClassName(styles.actionButton, likeState.isLiked && styles.actionButtonLiked)}
                    onClick={handleLikeClick}
                    aria-label="点赞"
                  >
                    <Icon name={likeState.isLiked ? 'heart' : 'heart-outline'} />
                  </button>
                  <span className={styles.actionLabel}>
                    {likeState.likeCount > 0 ? likeState.likeCount : '赞'}
                  </span>
                </div>

                <div className={styles.actionItem}>
                  <button
                    type="button"
                    className={buildClassName(
                      styles.actionButton,
                      !activeMessage.hasComments && styles.actionButtonDisabled,
                    )}
                    onClick={handleOpenComments}
                    disabled={!activeMessage.hasComments}
                    aria-label="评论"
                  >
                    <Icon name="comments" />
                  </button>
                  <span className={styles.actionLabel}>评论</span>
                </div>

                <div className={styles.actionItem}>
                  <button
                    type="button"
                    className={buildClassName(
                      styles.actionButton,
                      currentFavoriteState === 'done' && styles.actionButtonFavorited,
                    )}
                    onClick={handleFavoriteClick}
                    aria-label="收藏"
                  >
                    <Icon name="saved-messages" />
                  </button>
                  <span className={styles.actionLabel}>
                    {currentFavoriteState === 'done' ? '已收藏' : '收藏'}
                  </span>
                </div>

                <div className={styles.actionItem}>
                  <button
                    type="button"
                    className={buildClassName(styles.actionButton, isSaving && styles.actionButtonSaving)}
                    onClick={handleSaveClick}
                    aria-label="极速保存"
                  >
                    <Icon name="download" />
                  </button>
                  <span className={styles.actionLabel}>
                    {currentSaveState?.status === 'queued' && '排队中'}
                    {currentSaveState?.status === 'saving' && (
                      currentSaveState.progress > 0 ? `${Math.round(currentSaveState.progress * 100)}%` : '保存中'
                    )}
                    {currentSaveState?.status === 'done' && '已保存'}
                    {currentSaveState?.status === 'failed' && '重试'}
                    {(!currentSaveState || currentSaveState.status === 'canceled') && '极速保存'}
                  </span>
                </div>
              </div>

              <div className={styles.infoBar}>
                <div className={styles.chatTitle}>{activeItem.chatTitle}</div>
                {Boolean(getFeedCaption(activeMessage)) && (
                  <div className={styles.caption}>{getFeedCaption(activeMessage)}</div>
                )}
              </div>
            </>
          )}

          {isLoading && (
            <div className={styles.stateLayer}>
              <div className={styles.stateCard}>
                <Spinner color="white" />
                <span className={styles.stateText}>正在汇总视频…</span>
              </div>
            </div>
          )}

          {!isLoading && error && (
            <div className={styles.stateLayer} data-feed-interactive>
              <div className={styles.stateCard}>
                <span className={styles.stateText}>{error}</span>
                <div className={styles.stateActions}>
                  <button type="button" className={styles.primaryButton} onClick={handleOpenSettings}>
                    打开设置
                  </button>
                  <button type="button" className={styles.secondaryButton} onClick={() => void loadPool()}>
                    重试
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {isSettingsOpen && (
          <FeedSettingsSheet onClose={handleCloseSettings} />
        )}
        {isHistoryOpen && (
          <FeedHistorySheet
            onClose={handleCloseHistory}
            onJump={handleJumpToHistory}
          />
        )}
        {commentItem && (
          <FeedCommentSheet
            item={commentItem}
            onClose={handleCloseComments}
          />
        )}
      </div>
    </Portal>
  );
};

export default memo(TikTokFeedOverlay);
