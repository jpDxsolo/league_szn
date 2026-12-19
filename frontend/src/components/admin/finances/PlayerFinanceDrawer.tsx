import { useCallback, useEffect, useMemo, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { LedgerEntryKind } from '../../../services/api/contracts.api';
import {
  financesApi,
  type AdminInventoryPage,
  type AdminInventoryRow,
  type PlayerBalanceRow,
} from '../../../services/api/finances.api';
import { finesApi, type PlayerLedgerPage } from '../../../services/api/fines.api';
import type { InventoryItemStatus, PurchaseOutcome } from '../../../services/api/shop.api';
import { formatCalendarDate, formatInstant, formatMatchDate } from '../../../utils/dateUtils';
import { isNeedsWrestler } from '../../../utils/needsWrestler';
import type { WrestlerNameSource } from '../../../utils/playerName';
import { economyErrorMessage } from '../../economy/economyErrors';
import { KIND_LABELS } from '../../economy/ledgerKinds';
import { formatMoney } from '../../economy/shopItems';
import { useCurrencySymbol } from '../../economy/useCurrencySymbol';
import Avatar from '../../ui/Avatar';
import Button from '../../ui/Button';
import EmptyState from '../../ui/EmptyState';
import Skeleton from '../../ui/Skeleton';
import Tabs from '../../ui/Tabs';
import WrestlerName from '../../ui/WrestlerName';
import AdminNotice from '../AdminNotice';
import { ledgerNoteLabel } from './ledgerNote';
import './PlayerFinanceDrawer.css';

/** Ledger rows shown under Recent activity; the full feed is one click away. */
const DRAWER_LEDGER_LIMIT = 20;
/** One page holds every item a player owns in practice (server max 200). */
const DRAWER_INVENTORY_LIMIT = 200;

const SHORT_DATE: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };

export interface PlayerFinanceDrawerProps {
  /** The player to show; null keeps the drawer closed. */
  playerId: string | null;
  /** Their Balances row, when the list has loaded. */
  player?: PlayerBalanceRow;
  onClose: () => void;
  /** Opens the player's full ledger in the Payouts tab. */
  onShowHistory: (playerId: string) => void;
}

interface DrawerData {
  inventory: AdminInventoryPage;
  ledger: PlayerLedgerPage;
}

/**
 * Staff drawer for one player (FINP-02): balance, inventory by status with
 * the date and result of each use, the effects active now, and the latest
 * ledger rows.
 */
export default function PlayerFinanceDrawer({ playerId, player, onClose, onShowHistory }: PlayerFinanceDrawerProps) {
  const { t, i18n } = useTranslation();
  const symbol = useCurrencySymbol();
  const money = useCallback((amount: number) => formatMoney(amount, symbol, i18n.language), [symbol, i18n.language]);
  const [data, setData] = useState<DrawerData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<InventoryItemStatus>('unused');

  useEffect(() => {
    setData(null);
    setError(null);
    setTab('unused');
    if (!playerId) return undefined;
    const controller = new AbortController();
    Promise.all([
      financesApi.getInventory({ playerId, limit: DRAWER_INVENTORY_LIMIT }, controller.signal),
      finesApi.getPlayerLedger(playerId, { limit: DRAWER_LEDGER_LIMIT }, controller.signal),
    ]).then(([inventory, ledger]) => {
      if (!controller.signal.aborted) setData({ inventory, ledger });
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) setError(economyErrorMessage(err, t, t('admin.finances.drawer.loadFailed')));
    });
    return () => controller.abort();
  }, [playerId, t]);

  const byStatus = useMemo(() => {
    const groups: Record<InventoryItemStatus, AdminInventoryRow[]> = { unused: [], applied: [], refunded: [] };
    for (const item of data?.inventory.items ?? []) groups[item.status].push(item);
    return groups;
  }, [data]);

  const firstItem = data?.inventory.items[0];
  const name = player?.name ?? firstItem?.playerName ?? '';
  const wrestler: WrestlerNameSource | undefined = player
    ?? (firstItem && { name: firstItem.playerName, currentWrestler: firstItem.currentWrestler, nickname: firstItem.nickname });
  const balance = player?.balance ?? data?.ledger.balance;
  const itemName = (item: string) => t(`economyShop.items.${item}.name`);
  const kindLabel = (kind: string) => t(`wallet.kinds.${kind}`, KIND_LABELS[kind as LedgerEntryKind] ?? kind);

  const outcomeSummary = (outcome: PurchaseOutcome): string => {
    switch (outcome.item) {
      case 'rehab':
        return outcome.healed
          ? t('admin.finances.drawer.outcome.rehabHealed')
          : t('admin.finances.drawer.outcome.rehab', { date: formatCalendarDate(outcome.returnsAt, i18n.language, SHORT_DATE) });
      case 'staminaTopUp':
        return t('admin.finances.drawer.outcome.staminaTopUp', { from: outcome.previousStamina, to: outcome.stamina });
      case 'injuryShield':
        return t('admin.finances.drawer.outcome.injuryShield', {
          count: outcome.matchesLeft,
          percent: Math.round(outcome.reduction * 100),
        });
      case 'simInterference':
        return t('admin.finances.drawer.outcome.simInterference', { boost: outcome.ratingBoost });
      default:
        return '';
    }
  };

  const renderItem = (item: AdminInventoryRow) => (
    <li key={item.itemId} className="finance-drawer__item">
      <div className="finance-drawer__item-head">
        <span className="finance-drawer__item-name">{itemName(item.item)}</span>
        <span className="finance-drawer__item-price">{money(item.price)}</span>
      </div>
      <dl className="finance-drawer__facts">
        <div>
          <dt>{t('admin.finances.drawer.bought')}</dt>
          <dd>{formatInstant(item.purchasedAt, i18n.language)}</dd>
        </div>
        {item.status === 'applied' && item.appliedAt && (
          <div>
            <dt>{t('admin.finances.drawer.used')}</dt>
            <dd>{formatInstant(item.appliedAt, i18n.language)}</dd>
          </div>
        )}
        {item.status === 'applied' && item.appliedTarget && (
          <div>
            <dt>{t('admin.finances.drawer.match')}</dt>
            <dd>{item.appliedTarget}</dd>
          </div>
        )}
        {item.status === 'applied' && item.outcome && (
          <div>
            <dt>{t('admin.finances.drawer.outcomeLabel')}</dt>
            <dd>{outcomeSummary(item.outcome)}</dd>
          </div>
        )}
        {item.status === 'refunded' && item.refundedAt && (
          <div>
            <dt>{t('admin.finances.drawer.refunded')}</dt>
            <dd>{formatInstant(item.refundedAt, i18n.language)}</dd>
          </div>
        )}
      </dl>
    </li>
  );

  const itemList = (status: InventoryItemStatus) => (byStatus[status].length === 0
    ? <EmptyState title={t(`admin.finances.drawer.empty.${status}`)} />
    : <ul className="finance-drawer__list">{byStatus[status].map(renderItem)}</ul>);

  const shields = data?.inventory.activeEffects?.injuryShields.filter((shield) => shield.matchesLeft > 0) ?? [];
  const boosts = data?.inventory.activeEffects?.simBoosts ?? [];

  const body = error ? <AdminNotice tone="error">{error}</AdminNotice> : !data ? <Skeleton variant="table" /> : (
    <>
      <section className="finance-drawer__section" aria-labelledby="finance-drawer-inventory">
        <h3 id="finance-drawer-inventory" className="finance-drawer__heading">{t('admin.finances.drawer.inventory')}</h3>
        <Tabs
          label={t('admin.finances.drawer.inventory')}
          value={tab}
          onValueChange={(value) => setTab(value as InventoryItemStatus)}
          items={(['unused', 'applied', 'refunded'] as const).map((status) => ({
            value: status,
            label: t(`admin.finances.drawer.tabs.${status}`, { count: byStatus[status].length }),
            content: itemList(status),
          }))}
        />
      </section>

      <section className="finance-drawer__section" aria-labelledby="finance-drawer-active">
        <h3 id="finance-drawer-active" className="finance-drawer__heading">{t('admin.finances.drawer.activeNow')}</h3>
        {shields.length === 0 && boosts.length === 0 ? (
          <p className="finance-drawer__muted">{t('admin.finances.drawer.nothingActive')}</p>
        ) : (
          <ul className="finance-drawer__list">
            {shields.map((shield) => (
              <li key={shield.effectId} className="finance-drawer__item">
                {t('admin.finances.drawer.shieldActive', {
                  count: shield.matchesLeft,
                  percent: Math.round(shield.reduction * 100),
                })}
              </li>
            ))}
            {boosts.map((boost) => (
              <li key={boost.purchaseKey} className="finance-drawer__item">
                {t('admin.finances.drawer.boostActive', {
                  boost: boost.boost,
                  date: formatMatchDate(boost.matchDate, i18n.language, SHORT_DATE),
                })}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="finance-drawer__section" aria-labelledby="finance-drawer-activity">
        <div className="finance-drawer__section-head">
          <h3 id="finance-drawer-activity" className="finance-drawer__heading">{t('admin.finances.drawer.recentActivity')}</h3>
          {playerId && (
            <Button variant="ghost" size="sm" onClick={() => onShowHistory(playerId)}>
              {t('admin.finances.drawer.fullHistory')}
            </Button>
          )}
        </div>
        {data.ledger.items.length === 0 ? (
          <p className="finance-drawer__muted">{t('admin.finances.drawer.noActivity')}</p>
        ) : (
          <ul className="finance-drawer__list">
            {data.ledger.items.slice(0, DRAWER_LEDGER_LIMIT).map((entry) => (
              <li key={entry.entryId} className="finance-drawer__entry">
                <span className="finance-drawer__entry-main">
                  <span className="finance-drawer__entry-kind">{kindLabel(entry.kind)}</span>
                  {entry.note && <span className="finance-drawer__muted">{ledgerNoteLabel(entry.note, t)}</span>}
                  <span className="finance-drawer__date">{formatInstant(entry.createdAt, i18n.language)}</span>
                </span>
                <span className={`finance-drawer__amount finance-drawer__amount--${entry.amount < 0 ? 'out' : 'in'}`}>
                  {entry.amount > 0 ? `+${money(entry.amount)}` : money(entry.amount)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );

  return (
    <Dialog.Root open={playerId !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="finance-drawer__overlay" />
        <Dialog.Content className="finance-drawer" aria-describedby={undefined}>
          <header className="finance-drawer__header">
            <Avatar src={player?.imageUrl} name={name || '?'} size="lg" />
            <div className="finance-drawer__identity">
              <Dialog.Title className="finance-drawer__title">{name || t('admin.finances.drawer.title')}</Dialog.Title>
              {wrestler && !isNeedsWrestler(wrestler.currentWrestler) && (
                <p className="finance-drawer__muted"><WrestlerName player={wrestler} /></p>
              )}
              {balance !== undefined && (
                <p className={`finance-drawer__balance${balance < 0 ? ' finance-drawer__amount--out' : ''}`}>
                  {t('admin.finances.drawer.balance', { amount: money(balance) })}
                </p>
              )}
            </div>
            <Dialog.Close className="finance-drawer__close" aria-label={t('common.close')}>
              <X aria-hidden="true" size={20} />
            </Dialog.Close>
          </header>
          <div className="finance-drawer__body">{body}</div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
