import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Package } from 'lucide-react';
import { economyApi, type EconomyCatalog } from '../../services/api/economy.api';
import {
  inventoryApi,
  type InventoryItem,
  type MyInventory,
  type OwnEconomyFields,
  type PlayerEffect,
  type PurchaseOutcome,
} from '../../services/api/shop.api';
import { injuriesApi, matchesApi, playersApi, profileApi } from '../../services/api';
import type { Match } from '../../types';
import type { PublicCurrentInjury } from '../../types/injury';
import { formatInstant } from '../../utils/dateUtils';
import Button from '../ui/Button';
import EmptyState from '../ui/EmptyState';
import Modal from '../ui/Modal';
import PageHeader from '../ui/PageHeader';
import Select from '../ui/Select';
import Skeleton from '../ui/Skeleton';
import { activeInjury } from '../injuries/injuryDisplay';
import { setInventoryCount } from '../../hooks/useInventoryCount';
import ApplyResultModal from './ApplyResultModal';
import { economyErrorMessage } from './economyErrors';
import InventoryItemCard from './InventoryItemCard';
import { outcomeSummary, shortDate } from './outcomeSummary';
import { boostableMatches, injuryWeeksLeft, inventoryUseBlockReason, itemEffectText } from './shopItems';
import './Inventory.css';

/** Used when the condition endpoint can't say (same default as the injury report). */
const DEFAULT_MAX_STAMINA = 100;

interface InventoryData {
  inventory: MyInventory;
  catalog: EconomyCatalog;
  playerId: string;
  effects: PlayerEffect[];
  injury: PublicCurrentInjury | null;
  stamina: number;
  maxStamina: number;
  matches: Match[];
  names: Map<string, string>;
}

/**
 * The player's inventory (SHOP-05): items waiting to be used, what is running
 * now, and what each used item did.
 */
export default function Inventory() {
  const { t, i18n } = useTranslation();

  const [data, setData] = useState<InventoryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [using, setUsing] = useState<InventoryItem | null>(null);
  const [targetMatchId, setTargetMatchId] = useState('');
  const [busy, setBusy] = useState(false);
  const [useError, setUseError] = useState<string | null>(null);
  const [result, setResult] = useState<PurchaseOutcome | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const [inventory, catalog, profile] = await Promise.all([
        inventoryApi.getMine(signal),
        economyApi.getCatalog(signal),
        profileApi.getMyProfile(signal),
      ]);
      const [matches, directory, condition] = await Promise.all([
        matchesApi.getAll({ status: 'scheduled', playerId: profile.playerId }, signal),
        playersApi.getDirectory(signal),
        // Only for the stamina maximum; the page works without it.
        injuriesApi.getPlayerCondition(profile.playerId, signal).catch(() => null),
      ]);
      if (signal?.aborted) return;
      const own = profile as typeof profile & OwnEconomyFields;
      // SHOP-06: this load also runs after a use, so the nav badge comes down with it.
      setInventoryCount(own.unusedInventoryCount);
      const maxStamina = condition?.maxStamina ?? DEFAULT_MAX_STAMINA;
      setData({
        inventory,
        catalog,
        playerId: profile.playerId,
        effects: own.effects ?? [],
        injury: activeInjury(profile.currentInjury),
        // No stored stamina means full (backend `currentStamina`).
        stamina: profile.stamina ?? condition?.stamina ?? maxStamina,
        maxStamina,
        matches,
        names: new Map(directory.map((entry) => [entry.playerId, entry.name])),
      });
    } catch {
      // Keep what is on screen; with nothing loaded yet the page offers a retry.
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const boostable = useMemo(() => (data ? boostableMatches(data.matches, data.playerId) : []), [data]);

  const describeMatch = useCallback((match: Match): string => {
    const opponents = match.participants
      .filter((participantId) => participantId !== data?.playerId)
      .map((participantId) => data?.names.get(participantId) ?? t('common.unknown'));
    return t('economyShop.matchOption', {
      date: shortDate(match.date, i18n.language),
      opponents: opponents.join(', ') || t('common.unknown'),
    });
  }, [data, t, i18n.language]);

  const describeMatchId = useCallback((matchId: string): string | undefined => {
    const match = data?.matches.find((candidate) => candidate.matchId === matchId);
    return match ? describeMatch(match) : undefined;
  }, [data, describeMatch]);

  const effectFor = (item: InventoryItem): string => {
    const catalogItem = data?.catalog.items.find((candidate) => candidate.key === item.item);
    return catalogItem ? itemEffectText(catalogItem, t) : '';
  };

  const itemName = (item: InventoryItem) => t(`economyShop.items.${item.item}.name`);

  const openUse = (item: InventoryItem) => {
    setUsing(item);
    setUseError(null);
    setTargetMatchId(item.item === 'simInterference' ? boostable[0]?.matchId ?? '' : '');
  };

  const closeUse = () => {
    if (busy) return;
    setUsing(null);
  };

  const confirmUse = async () => {
    if (!using) return;
    setBusy(true);
    setUseError(null);
    try {
      const applied = await inventoryApi.apply(
        using.itemId,
        using.item === 'simInterference' ? targetMatchId : undefined,
      );
      setUsing(null);
      setResult(applied.outcome);
      await load();
    } catch (err) {
      setUseError(economyErrorMessage(err, t, t('inventory.useFailed')));
    } finally {
      setBusy(false);
    }
  };

  const title = t('inventory.title');

  if (loading) {
    return (
      <div className="inventory-page">
        <PageHeader title={title} />
        <Skeleton variant="cards" count={3} />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="inventory-page">
        <PageHeader title={title} />
        <EmptyState
          title={t('inventory.loadFailed')}
          actionLabel={t('common.retry', 'Retry')}
          onAction={() => {
            setLoading(true);
            void load();
          }}
        />
      </div>
    );
  }

  const { inventory, effects, injury, stamina, maxStamina } = data;
  const reasonFor = (item: InventoryItem): string | null => {
    const reason = inventoryUseBlockReason(item.item, {
      effects,
      injuryWeeksLeft: injuryWeeksLeft(injury?.returnsAt),
      stamina,
      maxStamina,
      boostableMatchCount: boostable.length,
    });
    return reason ? t(`inventory.blocked.${reason}`) : null;
  };
  const { injuryShields, simBoosts } = inventory.activeEffects;
  const shields = injuryShields.filter((shield) => shield.matchesLeft > 0);

  return (
    <div className="inventory-page">
      <PageHeader title={title} subtitle={t('inventory.subtitle')} />

      <section className="inventory-section" aria-labelledby="inventory-unused">
        <h2 id="inventory-unused" className="inventory-section__heading">{t('inventory.unused')}</h2>
        {inventory.unused.length === 0 ? (
          <EmptyState
            icon={<Package aria-hidden="true" size={32} />}
            title={t('inventory.empty')}
            description={t('inventory.emptyHint')}
          />
        ) : (
          <ul className="inventory-grid" aria-label={t('inventory.unused')}>
            {inventory.unused.map((item) => (
              <li key={item.itemId}>
                <InventoryItemCard
                  item={item}
                  effect={effectFor(item)}
                  blockedReason={reasonFor(item)}
                  onUse={openUse}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="inventory-section" aria-labelledby="inventory-active">
        <h2 id="inventory-active" className="inventory-section__heading">{t('inventory.activeNow')}</h2>
        <ul className="inventory-list" aria-label={t('inventory.activeNow')}>
          {shields.map((shield) => (
            <li key={shield.effectId} className="inventory-list__row">
              <span className="inventory-list__name">{t('economyShop.items.injuryShield.name')}</span>
              <span>
                {t('inventory.active.shield', { count: shield.matchesLeft, percent: Math.round(shield.reduction * 100) })}
              </span>
            </li>
          ))}
          {simBoosts.map((boost) => (
            <li key={boost.purchaseKey} className="inventory-list__row">
              <span className="inventory-list__name">{t('economyShop.items.simInterference.name')}</span>
              <span>
                {t('inventory.active.boost', {
                  boost: boost.boost,
                  match: describeMatchId(boost.matchId) ?? shortDate(boost.matchDate, i18n.language),
                })}
              </span>
            </li>
          ))}
          <li className="inventory-list__row">
            <span className="inventory-list__name">{t('inventory.active.injury')}</span>
            <span>
              {injury
                ? t('inventory.active.injuredUntil', { date: shortDate(injury.returnsAt, i18n.language) })
                : t('inventory.active.notInjured')}
            </span>
          </li>
          <li className="inventory-list__row inventory-list__row--stamina">
            <span className="inventory-list__name">{t('inventory.active.stamina')}</span>
            <span>{t('inventory.active.staminaValue', { stamina, max: maxStamina })}</span>
            <progress
              className="inventory-stamina"
              max={maxStamina}
              value={Math.min(Math.max(stamina, 0), maxStamina)}
              aria-label={t('inventory.result.staminaBar', { stamina, max: maxStamina })}
            />
          </li>
        </ul>
      </section>

      <section className="inventory-section" aria-labelledby="inventory-history">
        <h2 id="inventory-history" className="inventory-section__heading">{t('inventory.history')}</h2>
        {inventory.applied.length === 0 ? (
          <p className="inventory-section__muted">{t('inventory.noHistory')}</p>
        ) : (
          <ul className="inventory-list" aria-label={t('inventory.history')}>
            {inventory.applied.map((item) => (
              <li key={item.itemId} className="inventory-list__row">
                <span className="inventory-list__name">{itemName(item)}</span>
                {item.appliedAt && (
                  <span className="inventory-list__date">
                    {t('inventory.used', { date: formatInstant(item.appliedAt, i18n.language) })}
                  </span>
                )}
                {item.outcome && (
                  <span>{outcomeSummary(item.outcome, t, i18n.language, describeMatchId)}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <Modal
        open={using !== null}
        onClose={closeUse}
        size="sm"
        title={using ? t('inventory.confirmTitle', { item: itemName(using) }) : ''}
        footer={(
          <>
            <Button variant="ghost" onClick={closeUse} disabled={busy}>{t('common.cancel', 'Cancel')}</Button>
            <Button
              onClick={() => void confirmUse()}
              loading={busy}
              disabled={using?.item === 'simInterference' && targetMatchId === ''}
            >
              {t('inventory.confirmUse')}
            </Button>
          </>
        )}
      >
        {using && (
          <div className="inventory-confirm">
            {useError && <p className="inventory-confirm__error" role="alert">{useError}</p>}
            {effectFor(using) && <p>{effectFor(using)}</p>}
            {using.item === 'simInterference' && (
              <Select
                label={t('inventory.pickMatch')}
                value={targetMatchId}
                onValueChange={setTargetMatchId}
                options={boostable.map((match) => ({ value: match.matchId, label: describeMatch(match) }))}
              />
            )}
            <p className="inventory-confirm__hint">{t('inventory.confirmHint')}</p>
          </div>
        )}
      </Modal>

      <ApplyResultModal
        outcome={result}
        maxStamina={maxStamina}
        describeMatch={describeMatchId}
        onClose={() => setResult(null)}
      />
    </div>
  );
}
