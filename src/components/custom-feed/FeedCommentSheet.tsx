import { memo, useEffect, useState } from '../../lib/teact/teact';
import { getGlobal } from '../../global';

import type { ApiMessage } from '../../api/types';
import type { FeedVideoItem } from './feedData';

import { selectChat } from '../../global/selectors';
import { callApi } from '../../api/gramjs';

import Spinner from '../ui/Spinner';
import FeedSheet from './FeedSheet';

import styles from './FeedPanels.module.scss';

type OwnProps = {
  item: FeedVideoItem;
  onClose: () => void;
};

type CommentAuthor = {
  name: string;
  initial: string;
  colorIndex: number;
};

const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

const FeedCommentSheet = ({ item, onClose }: OwnProps) => {
  const [comments, setComments] = useState<ApiMessage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    let isCanceled = false;

    const global = getGlobal();
    const chat = selectChat(global, item.chatId);
    if (!chat) {
      setError('会话不存在');
      setIsLoading(false);
      return undefined;
    }

    setIsLoading(true);
    setError(undefined);

    callApi('fetchDiscussionMessage', { chat, messageId: item.messageId })
      .then((result) => {
        if (isCanceled) return;

        if (!result) {
          setComments([]);
          return;
        }

        const topIds = new Set(result.topMessages.map((message) => message.id));
        const replies = result.messages.filter(
          (message) => message.id !== result.threadId && !topIds.has(message.id),
        );
        setComments(replies);
      })
      .catch(() => {
        if (!isCanceled) setError('评论加载失败');
      })
      .finally(() => {
        if (!isCanceled) setIsLoading(false);
      });

    return () => {
      isCanceled = true;
    };
  }, [item]);

  return (
    <FeedSheet title={`评论${comments.length ? ` (${comments.length})` : ''}`} onClose={onClose}>
      {isLoading && (
        <div className={styles.commentState}>
          <Spinner color="gray" />
          <span>正在加载评论…</span>
        </div>
      )}
      {!isLoading && error && (
        <div className={styles.commentState}>
          <span>{error}</span>
        </div>
      )}
      {!isLoading && !error && !comments.length && (
        <div className={styles.empty}>暂无评论</div>
      )}
      {!isLoading && !error && Boolean(comments.length) && (
        <div className={styles.commentList}>
          {comments.map((comment) => {
            const author = getCommentAuthor(comment);
            const text = comment.content.text?.text || '（无文字内容）';
            return (
              <div key={`${comment.chatId}:${comment.id}`} className={styles.commentRow}>
                <span className={styles.commentAvatar} data-color={author.colorIndex}>
                  {author.initial}
                </span>
                <div className={styles.commentBody}>
                  <div className={styles.commentMeta}>
                    <span className={styles.commentAuthor}>{author.name}</span>
                    <span className={styles.commentTime}>
                      {timeFormatter.format(new Date(comment.date * 1000))}
                    </span>
                  </div>
                  <div className={styles.commentText}>{text}</div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </FeedSheet>
  );
};

function getCommentAuthor(message: ApiMessage): CommentAuthor {
  const global = getGlobal();
  const senderId = message.senderId;
  const user = senderId ? global.users.byId[senderId] : undefined;
  if (user) {
    const name = [user.firstName, user.lastName].filter(Boolean).join(' ') || '用户';
    return {
      name,
      initial: name.slice(0, 1).toUpperCase(),
      colorIndex: getColorIndex(senderId || name),
    };
  }

  const chat = senderId ? global.chats.byId[senderId] : undefined;
  if (chat) {
    return {
      name: chat.title,
      initial: chat.title.slice(0, 1).toUpperCase(),
      colorIndex: getColorIndex(senderId || chat.title),
    };
  }

  const fallback = message.postAuthorTitle || '匿名';
  return {
    name: fallback,
    initial: fallback.slice(0, 1).toUpperCase(),
    colorIndex: getColorIndex(fallback),
  };
}

function getColorIndex(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % 6;
}

export default memo(FeedCommentSheet);
