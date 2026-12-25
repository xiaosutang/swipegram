import { memo, useMemo, useState } from '../../lib/teact/teact';
import { getGlobal } from '../../global';

import type { ApiChat } from '../../api/types';

import { selectIsChatWithBot } from '../../global/selectors';
import buildClassName from '../../util/buildClassName';
import { getFeedSettings, MAX_PRELOAD_COUNT, updateFeedSettings } from './feedStorage';

import useDerivedState from '../../hooks/useDerivedState';
import useLastCallback from '../../hooks/useLastCallback';

import Icon from '../common/icons/Icon';
import FeedSheet from './FeedSheet';

import styles from './FeedPanels.module.scss';

type OwnProps = {
  onClose: () => void;
};

type ChatOption = {
  id: string;
  title: string;
};

type PickerMode = 'savedVideos' | 'favorite';

const PRELOAD_OPTIONS = Array.from({ length: MAX_PRELOAD_COUNT + 1 }, (_, value) => value);

const FeedSettingsSheet = ({ onClose }: OwnProps) => {
  const settings = useDerivedState(getFeedSettings);

  const [botQuery, setBotQuery] = useState('');
  const [channelQuery, setChannelQuery] = useState('');
  const [pickerMode, setPickerMode] = useState<PickerMode | undefined>();
  const [pickerQuery, setPickerQuery] = useState('');

  const { bots, channels, allChats } = useMemo(() => {
    const global = getGlobal();

    const botOptions: ChatOption[] = Object.values(global.chats.byId)
      .filter((chat) => selectIsChatWithBot(global, chat.id))
      .map((chat) => ({ id: chat.id, title: chat.title }))
      .sort((a, b) => a.title.localeCompare(b.title));

    const channelIds = global.chats.listIds.active || [];
    const channelOptions: ChatOption[] = channelIds
      .map((chatId) => global.chats.byId[chatId])
      .filter((chat): chat is ApiChat => Boolean(chat && chat.type === 'chatTypeChannel'))
      .map((chat) => ({ id: chat.id, title: chat.title }))
      .sort((a, b) => a.title.localeCompare(b.title));

    const chatOptions: ChatOption[] = Object.values(global.chats.byId)
      .map((chat) => ({ id: chat.id, title: chat.title }))
      .sort((a, b) => a.title.localeCompare(b.title));

    return { bots: botOptions, channels: channelOptions, allChats: chatOptions };
  }, []);

  const chatTitleById = useMemo(() => {
    const map = new Map<string, string>();
    allChats.forEach((chat) => map.set(chat.id, chat.title));
    return map;
  }, [allChats]);

  const handleToggleBot = useLastCallback((chatId: string) => {
    const current = getFeedSettings().botChatIds;
    const next = current.includes(chatId)
      ? current.filter((id) => id !== chatId)
      : [...current, chatId];
    updateFeedSettings({ botChatIds: next });
  });

  const handleToggleChannel = useLastCallback((chatId: string) => {
    const current = getFeedSettings().channelChatIds;
    const next = current.includes(chatId)
      ? current.filter((id) => id !== chatId)
      : [...current, chatId];
    updateFeedSettings({ channelChatIds: next });
  });

  const handlePreloadChange = useLastCallback((preloadCount: number) => {
    updateFeedSettings({ preloadCount });
  });

  const handleOpenPicker = useLastCallback((mode: PickerMode) => {
    setPickerQuery('');
    setPickerMode(mode);
  });

  const handleClosePicker = useLastCallback(() => {
    setPickerMode(undefined);
  });

  const handlePickChat = useLastCallback((chatId: string) => {
    if (pickerMode === 'savedVideos') {
      updateFeedSettings({ savedVideosChatId: chatId });
    } else if (pickerMode === 'favorite') {
      updateFeedSettings({ favoriteChatId: chatId });
    }
    setPickerMode(undefined);
  });

  const handlePickSavedMessages = useLastCallback(() => {
    updateFeedSettings({ favoriteChatId: undefined });
    setPickerMode(undefined);
  });

  if (pickerMode) {
    const normalizedQuery = pickerQuery.trim().toLowerCase();
    const filteredChats = allChats.filter(
      (chat) => !normalizedQuery || chat.title.toLowerCase().includes(normalizedQuery),
    );
    const title = pickerMode === 'savedVideos' ? '选择 Saved_Videos 频道' : '选择收藏目标';

    return (
      <FeedSheet title={title} onClose={onClose}>
        <button type="button" className={styles.backRow} onClick={handleClosePicker}>
          <Icon name="arrow-left" className={styles.backIcon} />
          <span>返回设置</span>
        </button>
        <input
          className={styles.searchInput}
          type="search"
          value={pickerQuery}
          placeholder="搜索会话或频道"
          onChange={(e) => setPickerQuery(e.currentTarget.value)}
        />
        <div className={styles.list}>
          {pickerMode === 'favorite' && !normalizedQuery && (
            <button type="button" className={styles.row} onClick={handlePickSavedMessages}>
              <span className={styles.rowTitle}>Saved Messages</span>
              <span className={styles.rowSubtitle}>收藏到自己的收藏夹（默认）</span>
            </button>
          )}
          {filteredChats.map((chat) => (
            <button
              key={chat.id}
              type="button"
              className={styles.row}
              onClick={() => handlePickChat(chat.id)}
            >
              <span className={styles.rowTitle}>{chat.title}</span>
            </button>
          ))}
          {!filteredChats.length && (
            <div className={styles.empty}>没有找到匹配的会话</div>
          )}
        </div>
      </FeedSheet>
    );
  }

  const normalizedBotQuery = botQuery.trim().toLowerCase();
  const filteredBots = bots.filter(
    (bot) => !normalizedBotQuery || bot.title.toLowerCase().includes(normalizedBotQuery),
  );
  const normalizedChannelQuery = channelQuery.trim().toLowerCase();
  const filteredChannels = channels.filter(
    (channel) => !normalizedChannelQuery || channel.title.toLowerCase().includes(normalizedChannelQuery),
  );

  const savedVideosTitle = settings.savedVideosChatId
    ? chatTitleById.get(settings.savedVideosChatId) || '已选择频道'
    : '未选择';
  const favoriteTitle = settings.favoriteChatId
    ? chatTitleById.get(settings.favoriteChatId) || '已选择会话'
    : 'Saved Messages';

  return (
    <FeedSheet title="刷视频设置" onClose={onClose}>
      <div className={styles.section}>
        <div className={styles.sectionTitle}>解析 Bot</div>
        <div className={styles.sectionHint}>可多选，刷视频时会聚合这些 Bot 会话里的视频</div>
        <input
          className={styles.searchInput}
          type="search"
          value={botQuery}
          placeholder="搜索 Bot"
          onChange={(e) => setBotQuery(e.currentTarget.value)}
        />
        <div className={styles.list}>
          {filteredBots.map((bot) => {
            const isSelected = settings.botChatIds.includes(bot.id);
            return (
              <button
                key={bot.id}
                type="button"
                className={buildClassName(styles.row, isSelected && styles.rowSelected)}
                onClick={() => handleToggleBot(bot.id)}
              >
                <span className={styles.rowTitle}>{bot.title}</span>
                {isSelected && <Icon name="check" className={styles.rowCheck} />}
              </button>
            );
          })}
          {!filteredBots.length && (
            <div className={styles.empty}>没有找到 Bot 会话</div>
          )}
        </div>
      </div>

      <div className={styles.section}>
        <div className={styles.sectionTitle}>频道</div>
        <div className={styles.sectionHint}>可多选；不选则使用全部已关注频道</div>
        <input
          className={styles.searchInput}
          type="search"
          value={channelQuery}
          placeholder="搜索频道"
          onChange={(e) => setChannelQuery(e.currentTarget.value)}
        />
        <div className={styles.list}>
          {filteredChannels.map((channel) => {
            const isSelected = settings.channelChatIds.includes(channel.id);
            return (
              <button
                key={channel.id}
                type="button"
                className={buildClassName(styles.row, isSelected && styles.rowSelected)}
                onClick={() => handleToggleChannel(channel.id)}
              >
                <span className={styles.rowTitle}>{channel.title}</span>
                {isSelected && <Icon name="check" className={styles.rowCheck} />}
              </button>
            );
          })}
          {!filteredChannels.length && (
            <div className={styles.empty}>没有找到频道</div>
          )}
        </div>
      </div>

      <div className={styles.section}>
        <div className={styles.sectionTitle}>保存与收藏</div>
        <button type="button" className={styles.row} onClick={() => handleOpenPicker('savedVideos')}>
          <span className={styles.rowTitle}>Saved_Videos 频道</span>
          <span className={styles.rowValue}>{savedVideosTitle}</span>
        </button>
        <button type="button" className={styles.row} onClick={() => handleOpenPicker('favorite')}>
          <span className={styles.rowTitle}>收藏目标</span>
          <span className={styles.rowValue}>{favoriteTitle}</span>
        </button>
      </div>

      <div className={styles.section}>
        <div className={styles.sectionTitle}>预加载</div>
        <div className={styles.sectionHint}>提前加载接下来几个视频，滑动更顺滑</div>
        <div className={styles.stepper}>
          {PRELOAD_OPTIONS.map((value) => (
            <button
              key={value}
              type="button"
              className={buildClassName(
                styles.stepperOption,
                settings.preloadCount === value && styles.stepperOptionActive,
              )}
              onClick={() => handlePreloadChange(value)}
            >
              {value}
            </button>
          ))}
        </div>
      </div>
    </FeedSheet>
  );
};

export default memo(FeedSettingsSheet);
