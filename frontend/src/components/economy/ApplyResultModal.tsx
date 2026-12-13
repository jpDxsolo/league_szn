import { useTranslation } from 'react-i18next';
import type { PurchaseOutcome } from '../../services/api/shop.api';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import { outcomeSummary } from './outcomeSummary';

export interface ApplyResultModalProps {
  /** What the item just did; null keeps the dialog closed. */
  outcome: PurchaseOutcome | null;
  /** For the stamina bar. */
  maxStamina: number;
  describeMatch: (matchId: string) => string | undefined;
  onClose: () => void;
}

/** The result dialog after using an inventory item (SHOP-05). */
export default function ApplyResultModal({ outcome, maxStamina, describeMatch, onClose }: ApplyResultModalProps) {
  const { t, i18n } = useTranslation();

  return (
    <Modal
      open={outcome !== null}
      onClose={onClose}
      size="sm"
      title={outcome ? t('inventory.result.title', { item: t(`economyShop.items.${outcome.item}.name`) }) : ''}
      footer={<Button onClick={onClose}>{t('inventory.result.done')}</Button>}
    >
      {outcome && (
        <div className="inventory-result">
          <p className="inventory-result__summary">{outcomeSummary(outcome, t, i18n.language, describeMatch)}</p>
          {outcome.item === 'staminaTopUp' && (
            <progress
              className="inventory-result__bar"
              max={maxStamina}
              value={Math.min(Math.max(outcome.stamina, 0), maxStamina)}
              aria-label={t('inventory.result.staminaBar', { stamina: outcome.stamina, max: maxStamina })}
            />
          )}
          {outcome.item === 'injuryShield' && (
            <p className="inventory-result__detail">
              {t('inventory.result.shieldDetail', { percent: Math.round(outcome.reduction * 100) })}
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
