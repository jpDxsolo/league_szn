import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { LEDGER_ENTRY_KINDS, type LedgerEntryKind } from '../../services/api/contracts.api';
import {
  financesApi,
  type BalancesResult,
  type LedgerFeedEntry,
  type PlayerBalanceRow,
} from '../../services/api/finances.api';
import { formatInstant } from '../../utils/dateUtils';
import { isNeedsWrestler } from '../../utils/needsWrestler';
import { daysSinceLastMatch, isInactive } from '../../utils/playerActivity';
import { wrestlerDisplayName } from '../../utils/playerName';
import { economyErrorMessage } from '../economy/economyErrors';
import { KIND_LABELS } from '../economy/ledgerKinds';
import PlayerBonusModal from '../economy/PlayerBonusModal';
import PlayerFinesModal from '../economy/PlayerFinesModal';
import { formatMoney } from '../economy/shopItems';
import { useCurrencySymbol } from '../economy/useCurrencySymbol';
import Avatar from '../ui/Avatar';
import Badge from '../ui/Badge';
import type { BadgeTone } from '../ui/Badge';
import Button from '../ui/Button';
import DataTable from '../ui/DataTable';
import type { DataTableColumn } from '../ui/DataTable';
import EmptyState from '../ui/EmptyState';
import PageHeader from '../ui/PageHeader';
import Select from '../ui/Select';
import Skeleton from '../ui/Skeleton';
import Tabs from '../ui/Tabs';
import WrestlerName from '../ui/WrestlerName';
import AdminNotice from './AdminNotice';
import InventoryTab from './finances/InventoryTab';
import { ledgerNoteLabel } from './finances/ledgerNote';
import PlayerFinanceDrawer from './finances/PlayerFinanceDrawer';
import './adminContent.css';
import './adminRoster.css';
import './ManageFinances.css';

const FEED_PAGE_SIZE = 50;

/** Money the league paid out to players, as opposed to fines, purchases and corrections. */
const EARNING_KINDS: readonly LedgerEntryKind[] = ['perMatchPay', 'winBonus', 'salary', 'bonus'];
const EARNINGS_FILTER = '__earnings__';

const KIND_TONES: Partial<Record<LedgerEntryKind, BadgeTone>> = {
  perMatchPay: 'win',
  winBonus: 'win',
  salary: 'win',
  bonus: 'primary',
  fine: 'loss',
  purchase: 'violet',
  gmAdjust: 'warning',
};

type FinancesTab = 'balances' | 'payouts' | 'inventory';

interface FeedFilters {
  type: string;
  playerId: string;
  from: string;
  to: string;
}

const EMPTY_FILTERS: FeedFilters = { type: '', playerId: '', from: '', to: '' };

const kindsFor = (type: string): readonly LedgerEntryKind[] | undefined => {
  if (type === '') return undefined;
  if (type === EARNINGS_FILTER) return EARNING_KINDS;
  return [type as LedgerEntryKind];
};

/**
 * Staff finances: every player's balance, and the league-wide money feed
 * (pay, bonuses, fines, purchases...) with filters. Balances are private, so
 * this page is for Moderators and Admins only.
 */
export default function ManageFinances() {
  const { t, i18n } = useTranslation();
  const symbol = useCurrencySymbol();
  const money = useCallback((amount: number) => formatMoney(amount, symbol, i18n.language), [symbol, i18n.language]);
  const signedMoney = (amount: number) => (amount > 0 ? `+${money(amount)}` : money(amount));
  const kindLabel = (kind: string) =>
    t(`wallet.kinds.${kind}`, KIND_LABELS[kind as LedgerEntryKind] ?? kind);

  const [tab, setTab] = useState<FinancesTab>('balances');

  // Balances
  const [balances, setBalances] = useState<BalancesResult | null>(null);
  const [balancesError, setBalancesError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [showDeactivated, setShowDeactivated] = useState(false);
  const [showInactive, setShowInactive] = useState(false);
  const [balancesLoadedAt, setBalancesLoadedAt] = useState(0);

  // Feed
  const [filters, setFilters] = useState<FeedFilters>(EMPTY_FILTERS);
  const [feed, setFeed] = useState<LedgerFeedEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [feedLoading, setFeedLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);

  const [bonusPlayer, setBonusPlayer] = useState<PlayerBalanceRow | null>(null);
  const [finesPlayer, setFinesPlayer] = useState<PlayerBalanceRow | null>(null);

  // FINP-02: `?player=<id>` opens that player's drawer, so links can deep-link to it.
  const [searchParams, setSearchParams] = useSearchParams();
  const drawerPlayerId = searchParams.get('player');
  const openDrawer = (playerId: string) => setSearchParams((current) => {
    const next = new URLSearchParams(current);
    next.set('player', playerId);
    return next;
  });
  const closeDrawer = () => setSearchParams((current) => {
    const next = new URLSearchParams(current);
    next.delete('player');
    return next;
  });

  const loadBalances = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await financesApi.getBalances(signal);
      if (signal?.aborted) return;
      setBalances(result);
      setBalancesLoadedAt(Date.now());
      setBalancesError(null);
    } catch (err) {
      if (!signal?.aborted) setBalancesError(economyErrorMessage(err, t, t('admin.finances.balancesFailed')));
    }
  }, [t]);

  const feedQuery = useMemo(() => ({
    kinds: kindsFor(filters.type),
    playerId: filters.playerId || undefined,
    from: filters.from || undefined,
    to: filters.to || undefined,
    limit: FEED_PAGE_SIZE,
  }), [filters]);

  const loadFeed = useCallback(async (signal?: AbortSignal) => {
    setFeedLoading(true);
    try {
      const page = await financesApi.getFeed(feedQuery, signal);
      if (signal?.aborted) return;
      setFeed(page.items);
      setNextCursor(page.nextCursor);
      setFeedError(null);
    } catch (err) {
      if (!signal?.aborted) setFeedError(economyErrorMessage(err, t, t('admin.finances.feedFailed')));
    } finally {
      if (!signal?.aborted) setFeedLoading(false);
    }
  }, [feedQuery, t]);

  useEffect(() => {
    const controller = new AbortController();
    void loadBalances(controller.signal);
    return () => controller.abort();
  }, [loadBalances]);

  useEffect(() => {
    const controller = new AbortController();
    void loadFeed(controller.signal);
    return () => controller.abort();
  }, [loadFeed]);

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await financesApi.getFeed({ ...feedQuery, cursor: nextCursor });
      setFeed((current) => [...current, ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (err) {
      setFeedError(economyErrorMessage(err, t, t('admin.finances.feedFailed')));
    } finally {
      setLoadingMore(false);
    }
  };

  const refreshAll = () => {
    void loadBalances();
    void loadFeed();
  };

  const showHistory = (player: PlayerBalanceRow) => {
    setFilters({ ...EMPTY_FILTERS, playerId: player.playerId });
    setTab('payouts');
  };

  const players = useMemo(() => balances?.players ?? [], [balances]);
  const now = balancesLoadedAt;
  const hiddenInactive = useMemo(
    () => players.filter((player) => (showDeactivated || !player.deactivated) && isInactive(player, now)).length,
    [players, showDeactivated, now],
  );
  const visiblePlayers = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return players
      .filter((player) => showDeactivated || !player.deactivated)
      // A search looks through everyone, inactive or not.
      .filter((player) => needle || showInactive || !isInactive(player, now))
      .filter((player) => !needle
        || player.name.toLowerCase().includes(needle)
        || wrestlerDisplayName(player).toLowerCase().includes(needle));
  }, [players, search, showDeactivated, showInactive, now]);
  const lastMatchLabel = (player: PlayerBalanceRow) => {
    const days = daysSinceLastMatch(player, now);
    if (days === null) return t('admin.finances.lastMatchNever');
    if (days === 0) return t('admin.finances.lastMatchToday');
    return t('admin.finances.lastMatch', { count: days });
  };

  const inDebt = players.filter((player) => player.balance < 0).length;
  const feedTotals = useMemo(() => feed.reduce(
    (totals, entry) => (entry.amount > 0
      ? { paidIn: totals.paidIn + entry.amount, takenOut: totals.takenOut }
      : { paidIn: totals.paidIn, takenOut: totals.takenOut + entry.amount }),
    { paidIn: 0, takenOut: 0 },
  ), [feed]);

  const balanceColumns: DataTableColumn<PlayerBalanceRow>[] = [
    {
      key: 'player',
      header: t('admin.finances.columns.player'),
      render: (player) => (
        <span className="ar-identity">
          <Avatar src={player.imageUrl} name={player.name} size="sm" />
          <span className="ar-stack">
            <span className="ar-strong">{player.name}</span>
            {!isNeedsWrestler(player.currentWrestler) && <WrestlerName player={player} className="ar-sub" />}
            <span className="ar-sub">{lastMatchLabel(player)}</span>
          </span>
          {player.deactivated && <Badge>{t('admin.finances.deactivated')}</Badge>}
        </span>
      ),
      sortValue: (player) => player.name.toLowerCase(),
    },
    {
      key: 'balance',
      header: t('admin.finances.columns.balance'),
      align: 'end',
      render: (player) => (
        <span className={`ar-numeric finances__amount${player.balance < 0 ? ' finances__amount--out' : ''}`}>
          {money(player.balance)}
        </span>
      ),
      sortValue: (player) => player.balance,
    },
    {
      key: 'actions',
      header: t('common.actions', 'Actions'),
      align: 'end',
      render: (player) => (
        <div className="ar-row-actions">
          <Button variant="secondary" size="sm" onClick={(event) => { event.stopPropagation(); showHistory(player); }}>{t('admin.finances.history')}</Button>
          <Button variant="ghost" size="sm" onClick={(event) => { event.stopPropagation(); setBonusPlayer(player); }}>{t('economyBonus.open')}</Button>
          <Button variant="ghost" size="sm" onClick={(event) => { event.stopPropagation(); setFinesPlayer(player); }}>{t('economyFines.open')}</Button>
        </div>
      ),
    },
  ];

  const feedColumns: DataTableColumn<LedgerFeedEntry>[] = [
    {
      key: 'date',
      header: t('admin.finances.columns.date'),
      render: (entry) => <span className="ar-nowrap">{formatInstant(entry.createdAt, i18n.language)}</span>,
    },
    {
      key: 'player',
      header: t('admin.finances.columns.player'),
      render: (entry) => <span className="ar-strong">{entry.playerName}</span>,
    },
    {
      key: 'type',
      header: t('admin.finances.columns.type'),
      render: (entry) => (
        <Badge tone={KIND_TONES[entry.kind as LedgerEntryKind] ?? 'neutral'}>{kindLabel(entry.kind)}</Badge>
      ),
    },
    {
      key: 'amount',
      header: t('admin.finances.columns.amount'),
      align: 'end',
      render: (entry) => (
        <span className={`ar-numeric finances__amount finances__amount--${entry.amount < 0 ? 'out' : 'in'}`}>
          {signedMoney(entry.amount)}
        </span>
      ),
    },
    {
      key: 'balanceAfter',
      header: t('admin.finances.columns.balanceAfter'),
      align: 'end',
      render: (entry) => <span className="ar-numeric">{money(entry.balanceAfter)}</span>,
      hideOnMobile: true,
    },
    {
      key: 'note',
      header: t('admin.finances.columns.note'),
      render: (entry) => <span className="finances__note">{ledgerNoteLabel(entry.note, t)}</span>,
      hideOnMobile: true,
    },
  ];

  const typeOptions = [
    { value: '', label: t('admin.finances.filters.allTypes') },
    { value: EARNINGS_FILTER, label: t('admin.finances.filters.earnings') },
    ...LEDGER_ENTRY_KINDS.map((kind) => ({ value: kind, label: kindLabel(kind) })),
  ];
  const playerOptions = [
    { value: '', label: t('admin.finances.filters.allPlayers') },
    ...[...players]
      .sort((first, second) => first.name.localeCompare(second.name))
      .map((player) => ({ player, inactive: isInactive(player, now) }))
      .sort((first, second) => Number(first.inactive) - Number(second.inactive))
      .map(({ player, inactive }) => ({
        value: player.playerId,
        label: player.name,
        group: inactive ? t('admin.finances.filters.inactivePlayers') : t('admin.finances.filters.activePlayers'),
      })),
  ];
  const filtered = filters.type !== '' || filters.playerId !== '' || filters.from !== '' || filters.to !== '';
  const setFilter = (key: keyof FeedFilters) => (value: string) => setFilters((current) => ({ ...current, [key]: value }));

  const balancesContent = balances === null ? (
    balancesError ? <AdminNotice tone="error">{balancesError}</AdminNotice> : <Skeleton variant="table" />
  ) : (
    <div className="finances__section">
      {balancesError && <AdminNotice tone="error">{balancesError}</AdminNotice>}
      <dl className="finances__summary">
        <div className="finances__stat">
          <dt>{t('admin.finances.summary.total')}</dt>
          <dd>{money(balances.total)}</dd>
        </div>
        <div className="finances__stat">
          <dt>{t('admin.finances.summary.players')}</dt>
          <dd>{players.length}</dd>
        </div>
        <div className="finances__stat">
          <dt>{t('admin.finances.summary.inDebt')}</dt>
          <dd className={inDebt > 0 ? 'finances__amount--out' : undefined}>{inDebt}</dd>
        </div>
      </dl>
      <div className="ar-toolbar">
        <div className="ar-toolbar__filters">
          <input
            type="search"
            className="ar-input ar-input--search"
            placeholder={t('admin.finances.search')}
            aria-label={t('admin.finances.search')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <label className="ar-check">
            <input
              type="checkbox"
              checked={showDeactivated}
              onChange={(event) => setShowDeactivated(event.target.checked)}
            />
            {t('admin.finances.showDeactivated')}
          </label>
          <label className="ar-check">
            <input
              type="checkbox"
              checked={showInactive}
              onChange={(event) => setShowInactive(event.target.checked)}
            />
            {t('admin.finances.showInactive', { count: hiddenInactive })}
          </label>
        </div>
      </div>
      <DataTable
        caption={t('admin.finances.tabs.balances')}
        density="dense"
        columns={balanceColumns}
        rows={visiblePlayers}
        rowKey={(player) => player.playerId}
        onRowClick={(player) => openDrawer(player.playerId)}
        rowLabel={(player) => t('admin.finances.drawer.open', { name: player.name })}
        empty={<EmptyState title={t('admin.finances.noPlayers')} />}
      />
    </div>
  );

  const payoutsContent = (
    <div className="finances__section">
      <div className="ar-toolbar">
        <div className="ar-toolbar__filters">
          <Select
            label={t('admin.finances.filters.type')}
            value={filters.type}
            onValueChange={setFilter('type')}
            options={typeOptions}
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
          {filtered && (
            <Button variant="ghost" size="sm" onClick={() => setFilters(EMPTY_FILTERS)}>
              {t('admin.finances.filters.clear')}
            </Button>
          )}
        </div>
      </div>
      {feedError && <AdminNotice tone="error">{feedError}</AdminNotice>}
      {feedLoading ? <Skeleton variant="table" /> : (
        <>
          {feed.length > 0 && (
            <p className="finances__totals">
              {t('admin.finances.shownTotals', {
                count: feed.length,
                paidIn: money(feedTotals.paidIn),
                takenOut: money(-feedTotals.takenOut),
              })}
            </p>
          )}
          <DataTable
            caption={t('admin.finances.tabs.payouts')}
            density="dense"
            columns={feedColumns}
            rows={feed}
            rowKey={(entry) => entry.entryId}
            empty={<EmptyState title={nextCursor ? t('admin.finances.noneYetMore') : t('admin.finances.noEntries')} />}
          />
          {nextCursor && (
            <div className="finances__more">
              <Button variant="secondary" size="sm" loading={loadingMore} onClick={() => void loadMore()}>
                {t('admin.finances.loadMore')}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );

  return (
    <div className="ar-page manage-finances">
      <PageHeader title={t('admin.finances.title')} subtitle={t('admin.finances.subtitle')} />

      <Tabs
        label={t('admin.finances.title')}
        value={tab}
        onValueChange={(value) => setTab(value as FinancesTab)}
        items={[
          { value: 'balances', label: t('admin.finances.tabs.balances'), content: balancesContent },
          { value: 'payouts', label: t('admin.finances.tabs.payouts'), content: payoutsContent },
          { value: 'inventory', label: t('admin.finances.tabs.inventory'), content: <InventoryTab players={players} /> },
        ]}
      />

      <PlayerBonusModal
        player={bonusPlayer ? { playerId: bonusPlayer.playerId, name: bonusPlayer.name } : null}
        onClose={() => setBonusPlayer(null)}
        onChanged={refreshAll}
      />
      <PlayerFinesModal
        player={finesPlayer ? { playerId: finesPlayer.playerId, name: finesPlayer.name } : null}
        onClose={() => setFinesPlayer(null)}
        onChanged={refreshAll}
      />
      <PlayerFinanceDrawer
        playerId={drawerPlayerId}
        player={drawerPlayerId ? players.find((player) => player.playerId === drawerPlayerId) : undefined}
        onClose={closeDrawer}
        onShowHistory={(playerId) => {
          setFilters({ ...EMPTY_FILTERS, playerId });
          setTab('payouts');
          closeDrawer();
        }}
      />
    </div>
  );
}
