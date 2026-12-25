import type { TeactNode } from '../../lib/teact/teact';
import { memo } from '../../lib/teact/teact';

import buildClassName from '../../util/buildClassName';

import Icon from '../common/icons/Icon';

import styles from './FeedSheet.module.scss';

type OwnProps = {
  title: string;
  onClose: () => void;
  children: TeactNode;
  className?: string;
};

const FeedSheet = ({
  title,
  onClose,
  children,
  className,
}: OwnProps) => {
  return (
    <div className={styles.backdrop} onClick={onClose}>
      <div
        className={buildClassName(styles.sheet, className)}
        onClick={(e) => e.stopPropagation()}
        data-nested-control
      >
        <div className={styles.handle} />
        <div className={styles.header}>
          <span className={styles.title}>{title}</span>
          <button
            type="button"
            className={styles.closeButton}
            onClick={onClose}
            aria-label="关闭"
          >
            <Icon name="close" />
          </button>
        </div>
        <div className={styles.content}>
          {children}
        </div>
      </div>
    </div>
  );
};

export default memo(FeedSheet);
