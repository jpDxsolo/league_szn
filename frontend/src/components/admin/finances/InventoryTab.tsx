import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  financesApi,
  type AdminInventoryFilters,
  type AdminInventoryRow,
  type PlayerBalanceRow,
  type PurchaseSummary,
} from '../../../services/api/finances.api';
import { SHOP_ITEM_KEYS } from '../../../services/api/economy.api';
import type { InventoryItemStatus, PurchasableItem } from '../../../services/api/shop.api';
import { formatInstant } from '../../../utils/dateUtils';
import { isNeedsWrestler } from '../../../utils/needsWrestler';
import { economyErrorMessage } from '../../economy/economyErrors';
import { formatMoney } from '../../economy/shopItems';
import { useCurrencySymbol } from '../../economy/useCurrencySymbol';
import Badge from '../../ui/Badge';
import type { BadgeTone } from '../../ui/Badge';
import Button from '../../ui/Button';
import DataTable from '../../ui/DataTable';
import type { DataTableColumn } from '../../ui/DataTable';
import EmptyState from '../../ui/EmptyState';
import Select from '../../ui/Select';
import Skeleton from '../../ui/Skeleton';
import WrestlerName from '../../ui/WrestlerName';
import AdminNotice from '../AdminNotice';
import './InventoryTab.css';

const PAGE_SIZE = 50;

/** Default status filter: unused and used items, i.e. everything not refunded. */
const NOT_REFUNDED = '__notRefunded__';

const STATUSES: readonly InventoryItemStatus[] = ['unused', 'applied', 'refunded'];
const PURCHASABLE_ITEMS = SHOP_ITEM_KEYS.filter((key): key is PurchasableItem => key !== 'gmInterference');

const STATUS_TONES: Record<InventoryItemStatus, BadgeTone> = {
  unused: 'primary',
  applied: 'win',
  refunded: 'warning',
};

interface InventoryFilters {
  status: string;
  item: string;
  playerId: string;
  from: string;
  to: string;
}

const DEFAULT_FILTERS: InventoryFilters = { status: NOT_REFUNDED, item: '', playerId: '', from: '', to: '' };

/** Link for a player's details. FINP-02 opens its drawer from this query string. */
const playerHref = (playerId: string) => `/admin/finances?player=${encodeURIComponent(playerId)}`;

interface InventoryTabProps {
  /** Players for the player filter, from the balances list. */
  players: readonly PlayerBalanceRow[];
}

/**
 * Staff inventory (FINP-03): what every player has bought, per-item totals,
 * and a filterable list of the items themselves.
 */
export default function InventoryTab({ players }: InventoryTabProps) {
  const { t, i18n } = useTranslation();
  const symbol = useCurrencySymbol();
  const money = useCallback((amount: number) => formatMoney(amount, symbol, i18n.language), [symbol, i18n.language]);
  const itemLabel = (item: string) => t(`economyShop.items.${item}.name`, item);
  const statusLabel = (status: InventoryItemStatus) => t(`admin.finances.inventory.status.${status}`);
  const date = (iso?: string) => (iso ? formatInstant(iso, i18n.language) : '—');

  const [filters, setFilters] = useState<InventoryFilters>(DEFAULT_FILTERS);
  const [summary, setSummary] = useState<PurchaseSummary | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [rows, setRows] = useState<AdminInventoryRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const query = useMemo<AdminInventoryFilters>(() => ({
    // The API takes one status; "unused + used" asks for all and drops refunds below.
    status: filters.status === '' || filters.status === NOT_REFUNDED
      ? undefined
      : (filters.status as InventoryItemStatus),
    item: (filters.item || undefined) as PurchasableItem | undefined,
    playerId: filters.playerId || undefined,
    from: filters.from || undefined,
    to: filters.to || undefined,
    limit: PAGE_SIZE,
  }), [filters]);

  const keep = useCallback((items: AdminInventoryRow[]) => (filters.status === NOT_REFUNDED
    ? items.filter((row) => row.status !== 'refunded')
    : items), [filters.status]);

  useEffect(() => {
    const controller = new AbortController();
    const range = { from: filters.from || undefined, to: filters.to || undefined };
    financesApi.getPurchaseSummary(range, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setSummary(result);
        setSummaryError(null);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setSummaryError(economyErrorMessage(err, t, t('admin.finances.inventory.summaryFailed')));
        }
      });
    return () => controller.abort();
  }, [filters.from, filters.to, t]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    financesApi.getInventory(query, controller.signal)
      .then((page) => {
        if (controller.signal.aborted) return;
        setRows(keep(page.items));
        setNextCursor(page.nextCursor);
        setListError(null);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setListError(economyErrorMessage(err, t, t('admin.finances.inventory.listFailed')));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [query, keep, t]);

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await financesApi.getInventory({ ...query, cursor: nextCursor });
      setRows((current) => [...current, ...keep(page.items)]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setListError(economyErrorMessage(err, t, t('admin.finances.inventory.listFailed')));
    } finally {
      setLoadingMore(false);
    }
  };

  const outcomeText = (row: AdminInventoryRow): string => {
    if (row.status === 'refunded') return t('admin.finances.inventory.outcome.refunded', { date: date(row.refundedAt) });
    const outcome = row.outcome;
    if (!outcome) return '—';
    switch (outcome.item) {
      case 'rehab':
        return outcome.healed
          ? t('admin.finances.inventory.outcome.healed')
          : t('admin.finances.inventory.outcome.rehab', { date: date(outcome.returnsAt) });
      case 'staminaTopUp':
        return t('admin.finances.inventory.outcome.stamina', { from: outcome.previousStamina, to: outcome.stamina });
      case 'injuryShield':
        return t('admin.finances.inventory.outcome.shield', { count: outcome.matchesLeft, percent: outcome.reduction });
      case 'simInterference':
        return t('admin.finances.inventory.outcome.simBoost', { boost: outcome.ratingBoost });
      default:
        return '—';
    }
  };

  const columns: DataTableColumn<AdminInventoryRow>[] = [
    {
      key: 'player',
      header: t('admin.finances.columns.player'),
      render: (row) => (
        <span className="ar-stack">
          <a className="ar-strong inventory-tab__player" href={playerHref(row.playerId)}>{row.playerName}</a>
          {!isNeedsWrestler(row.currentWrestler) && (
            <WrestlerName
              player={{ name: row.playerName, currentWrestler: row.currentWrestler, nickname: row.nickname }}
              className="ar-sub"
            />
          )}
        </span>
      ),
    },
    {
      key: 'item',
      header: t('admin.finances.inventory.columns.item'),
      render: (row) => itemLabel(row.item),
    },
    {
      key: 'status',
      header: t('admin.finances.inventory.columns.status'),
      render: (row) => <Badge tone={STATUS_TONES[row.status]}>{statusLabel(row.status)}</Badge>,
    },
    {
      key: 'bought',
      header: t('admin.finances.inventory.columns.bought'),
      render: (row) => <span className="ar-nowrap">{date(row.purchasedAt)}</span>,
    },
    {
      key: 'used',
      header: t('admin.finances.inventory.columns.used'),
      render: (row) => <span className="ar-nowrap">{date(row.appliedAt)}</span>,
      hideOnMobile: true,
    },
    {
      key: 'outcome',
      header: t('admin.finances.inventory.columns.outcome'),
      render: (row) => <span className="finances__note">{outcomeText(row)}</span>,
      hideOnMobile: true,
    },
  ];

  const statusOptions = [
    { value: NOT_REFUNDED, label: t('admin.finances.inventory.filters.notRefunded') },
    ...STATUSES.map((status) => ({ value: status, label: statusLabel(status) })),
    { value: '', label: t('admin.finances.inventory.filters.allStatuses') },
  ];
  const itemOptions = [
    { value: '', label: t('admin.finances.inventory.filters.allItems') },
    ...PURCHASABLE_ITEMS.map((item) => ({ value: item, label: itemLabel(item) })),
  ];
  const playerOptions = [
    { value: '', label: t('admin.finances.filters.allPlayers') },
    ...[...players]
      .sort((first, second) => first.name.localeCompare(second.name))
      .map((player) => ({ value: player.playerId, label: player.name })),
  ];
  const changed = (Object.keys(DEFAULT_FILTERS) as (keyof InventoryFilters)[])
    .some((key) => filters[key] !== DEFAULT_FILTERS[key]);
  const setFilter = (key: keyof InventoryFilters) => (value: string) =>
    setFilters((current) => ({ ...current, [key]: value }));

  return (
    <div className="finances__section inventory-tab">
      {summaryError && <AdminNotice tone="error">{summaryError}</AdminNotice>}
      {summary === null ? (!summaryError && <Skeleton variant="cards" count={4} />) : (
        <div className="inventory-tab__summary">
          <dl className="finances__stat inventory-tab__total">
            <dt>{t('admin.finances.inventory.totalSpent')}</dt>
            <dd>{money(summary.totalSpent)}</dd>
          </dl>
          {summary.items.map((row) => (
            <section key={row.item} className="finances__stat inventory-tab__card" aria-label={itemLabel(row.item)}>
              <h3 className="inventory-tab__card-title">{itemLabel(row.item)}</h3>
              <dl className="inventory-tab__counts">
                <div><dt>{t('admin.finances.inventory.summary.bought')}</dt><dd>{row.bought}</dd></div>
                <div><dt>{t('admin.finances.inventory.summary.unused')}</dt><dd>{row.unused}</dd></div>
                <div><dt>{t('admin.finances.inventory.summary.used')}</dt><dd>{row.applied}</dd></div>
                <div><dt>{t('admin.finances.inventory.summary.refunded')}</dt><dd>{row.refunded}</dd></div>
                <div><dt>{t('admin.finances.inventory.summary.spent')}</dt><dd>{money(row.spent)}</dd></div>
              </dl>
            </section>
          ))}
        </div>
      )}

      <div className="ar-toolbar">
        <div className="ar-toolbar__filters">
          <Select
            label={t('admin.finances.inventory.filters.status')}
            value={filters.status}
            onValueChange={setFilter('status')}
            options={statusOptions}
          />
          <Select
            label={t('admin.finances.inventory.filters.item')}
            value={filters.item}
            onValueChange={setFilter('item')}
            options={itemOptions}
          />
          <Select
            label={t('admin.finances.filters.player')}
            value={filters.playerId}
            onValueChange={setFilter('playerId')}
            options={playerOptions}
          />
          <label className="finances__date">
            <span>{t('admin.finances.filters.from')}</span>
            <input
              type="date"
              className="ar-input"
              value={filters.from}
              max={filters.to || undefined}
              onChange={(event) => setFilter('from')(event.target.value)}
            />
          </label>
          <label className="finances__date">
            <span>{t('admin.finances.filters.to')}</span>
            <input
              type="date"
              className="ar-input"
              value={filters.to}
              min={filters.from || undefined}
              onChange={(event) => setFilter('to')(event.target.value)}
            />
          </label>
          {changed && (
            <Button variant="ghost" size="sm" onClick={() => setFilters(DEFAULT_FILTERS)}>
              {t('admin.finances.filters.clear')}
            </Button>
          )}
        </div>
      </div>

      {listError && <AdminNotice tone="error">{listError}</AdminNotice>}
      {loading ? <Skeleton variant="table" /> : (
        <>
          <DataTable
            caption={t('admin.finances.tabs.inventory')}
            density="dense"
            columns={columns}
            rows={rows}
            rowKey={(row) => `${row.playerId}#${row.itemId}`}
            empty={<EmptyState title={nextCursor ? t('admin.finances.noneYetMore') : t('admin.finances.inventory.empty')} />}
          />
          {nextCursor && (
            <div className="finances__more">
              <Button variant="secondary" size="sm" loading={loadingMore} onClick={() => void loadMore()}>
                {t('admin.finances.inventory.loadMore')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
