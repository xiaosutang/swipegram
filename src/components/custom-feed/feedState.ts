import type { FeedSource } from './feedStorage';

import { createSignal } from '../../util/signals';

const [getIsOpen, setIsOpen] = createSignal(false);
const [getSource, setSource] = createSignal<FeedSource>('bots');
const [getRefreshNonce, setRefreshNonce] = createSignal(0);

export {
  getIsOpen as getIsFeedOpen,
  setIsOpen as setIsFeedOpen,
  getSource as getFeedSource,
  setSource as setFeedSource,
  getRefreshNonce as getFeedRefreshNonce,
  setRefreshNonce as setFeedRefreshNonce,
};
