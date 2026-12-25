import { memo } from '../../lib/teact/teact';

import RiskAlertBanner from './RiskAlertBanner';
import TikTokFeedOverlay from './TikTokFeedOverlay';

const CustomFeedRoot = () => {
  return (
    <>
      <TikTokFeedOverlay />
      <RiskAlertBanner />
    </>
  );
};

export default memo(CustomFeedRoot);
