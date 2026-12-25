import { memo } from '../../lib/teact/teact';

import { dismissRiskAlert, getRiskAlert } from '../../util/riskGuard';

import useDerivedState from '../../hooks/useDerivedState';

import Icon from '../common/icons/Icon';
import Portal from '../ui/Portal';

import styles from './RiskAlertBanner.module.scss';

const RiskAlertBanner = () => {
  const alert = useDerivedState(getRiskAlert);
  if (!alert) return undefined;

  return (
    <Portal>
      <div key={alert.id} className={styles.banner} role="alert">
        <span className={styles.icon}>
          <Icon name="info-filled" />
        </span>
        <span className={styles.text}>{alert.text}</span>
        <button
          type="button"
          className={styles.closeButton}
          onClick={dismissRiskAlert}
          aria-label="关闭安全提示"
        >
          <Icon name="close" />
        </button>
      </div>
    </Portal>
  );
};

export default memo(RiskAlertBanner);
