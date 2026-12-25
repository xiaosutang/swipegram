import { memo, useRef, useState } from '../../lib/teact/teact';

import type { ApiMessage } from '../../api/types';

import buildClassName from '../../util/buildClassName';
import { saveMessageVideo } from './feedActions';

import useLastCallback from '../../hooks/useLastCallback';

import styles from './VideoSaveButton.module.scss';

type OwnProps = {
  chatId: string;
  message: ApiMessage;
  className?: string;
};

const RESET_DELAY_MS = 2500;

const VideoSaveButton = ({
  chatId,
  message,
  className,
}: OwnProps) => {
  const [status, setStatus] = useState<'idle' | 'queued' | 'saving' | 'done' | 'failed'>('idle');
  const [progress, setProgress] = useState(0);
  const resetTimerRef = useRef<number>();

  const handleClick = useLastCallback((e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    e.preventDefault();

    if (status === 'queued' || status === 'saving' || status === 'done') return;

    setStatus('queued');
    setProgress(0);

    void saveMessageVideo(chatId, message, (nextStatus, nextProgress) => {
      if (nextStatus === 'queued' || nextStatus === 'saving' || nextStatus === 'done' || nextStatus === 'failed') {
        setStatus(nextStatus);
      }
      if (nextProgress !== undefined) {
        setProgress(Math.round(nextProgress * 100));
      }

      if (nextStatus === 'done' || nextStatus === 'failed') {
        if (resetTimerRef.current !== undefined) {
          window.clearTimeout(resetTimerRef.current);
        }
        resetTimerRef.current = window.setTimeout(() => {
          resetTimerRef.current = undefined;
          setStatus('idle');
          setProgress(0);
        }, RESET_DELAY_MS);
      }
    });
  });

  const isBusy = status === 'queued' || status === 'saving';
  const label = (() => {
    switch (status) {
      case 'queued':
        return '排队中';
      case 'saving':
        return progress > 0 ? `保存中 ${progress}%` : '保存中';
      case 'done':
        return '已保存';
      case 'failed':
        return '重试保存';
      default:
        return '💾 极速保存';
    }
  })();

  return (
    <button
      type="button"
      className={buildClassName(styles.button, isBusy && styles.isBusy, className)}
      data-nested-control
      onClick={handleClick}
      aria-label="极速保存视频"
    >
      {status !== 'idle' && <span className={styles.indicator} />}
      <span className={styles.label}>{label}</span>
    </button>
  );
};

export default memo(VideoSaveButton);
