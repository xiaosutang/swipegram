import { memo } from '../../lib/teact/teact';

import { setIsFeedOpen } from './feedState';

import Icon from '../common/icons/Icon';

import styles from './FeedEntryButton.module.scss';

const FeedEntryButton = () => {
  return (
    <button
      type="button"
      className={styles.entryButton}
      onClick={() => setIsFeedOpen(true)}
      aria-label="刷视频"
    >
      <Icon name="video" className={styles.icon} />
      <span className={styles.label}>刷视频</span>
    </button>
  );
};

export default memo(FeedEntryButton);
