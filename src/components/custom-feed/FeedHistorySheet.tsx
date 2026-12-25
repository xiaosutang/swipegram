import { memo } from '../../lib/teact/teact';

import { clearFeedHistory, getFeedHistory } from './feedStorage';

import useDerivedState from '../../hooks/useDerivedState';
import useLastCallback from '../../hooks/useLastCallback';

import FeedSheet from './FeedSheet';

import styles from './FeedPanels.module.scss';

type OwnProps = {
  onClose: () => void;
  onJump: (chatId: string, messageId: number) => void;
};

const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const FeedHistorySheet = ({ onClose, onJump }: OwnProps) => {
  const history = useDerivedState(getFeedHistory);

  const handleClear = useLastCallback(() => {
    clearFeedHistory();
  });

  const handleRowClick = useLastCallback((chatId: string, messageId: number) => {
    onJump(chatId, messageId);
  });

  return (
    <FeedSheet title={`浏览记录${history.length ? ` (${history.length})` : ''}`} onClose={onClose}>
      {Boolean(history.length) && (
        <div className={styles.sheetToolbar}>
          <button type="button" className={styles.textButton} onClick={handleClear}>
            清空记录
          </button>
        </div>
      )}
      <div className={styles.list}>
        {history.map((entry) => (
          <button
            key={`${entry.chatId}:${entry.messageId}`}
            type="button"
            className={styles.historyRow}
            onClick={() => handleRowClick(entry.chatId, entry.messageId)}
          >
            <span className={styles.historyTitle}>{entry.chatTitle}</span>
            <span className={styles.historyCaption}>{entry.caption || '视频消息'}</span>
            <span className={styles.historyTime}>
              {timeFormatter.format(new Date(entry.watchedAt))}
            </span>
          </button>
        ))}
        {!history.length && (
          <div className={styles.empty}>还没有浏览记录</div>
        )}
      </div>
    </FeedSheet>
  );
};

export default memo(FeedHistorySheet);
