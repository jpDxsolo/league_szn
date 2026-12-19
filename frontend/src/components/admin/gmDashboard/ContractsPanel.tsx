import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { getAdminPath } from '../../../config/navConfig';
import {
  isSectionError,
  type GmDashboardContracts,
  type GmDashboardEndedContract,
  type GmDashboardExpiringContract,
  type GmDashboardOffer,
  type GmDashboardOfferTerms,
  type GmDashboardPlayer,
  type GmDashboardSection,
} from '../../../types/gmDashboard';
import { formatCalendarDate, formatInstant, formatMatchDate } from '../../../utils/dateUtils';
import { formatMoney } from '../../economy/shopItems';
import { useCurrencySymbol } from '../../economy/useCurrencySymbol';
import Badge from '../../ui/Badge';
import Button from '../../ui/Button';
import { contractsViewPath } from '../contractsViews';
import DashboardPanel, { DashboardSubsection } from './DashboardPanel';
import { timeLeft } from './gmDashboardFormat';
import PlayerCell from './PlayerCell';

/** Offer terms in the order Manage Contracts compares them. */
const TERMS = ['matchesTotal', 'perMatchPay', 'weeklySalary', 'winBonus'] as const;
type Term = (typeof TERMS)[number];

export interface ContractsPanelProps {
  section: GmDashboardSection<GmDashboardContracts>;
  /** When the dashboard was built; times left count from here. */
  now: number;
  /** Opens the offer composer for this player. */
  onOffer: (player: GmDashboardPlayer) => void;
}

/** Contracts that need the GM: counters, open offers, expiring and recently ended deals. */
export default function ContractsPanel({ section, now, onOffer }: ContractsPanelProps) {
  const { t, i18n } = useTranslation();
  const failed = isSectionError(section);
  const contracts = failed ? null : section;
  const symbol = useCurrencySymbol(!failed);

  const money = useCallback((amount: number) => formatMoney(amount, symbol, i18n.language), [symbol, i18n.language]);

  const termValue = (terms: GmDashboardOfferTerms, term: Term): string => {
    if (term === 'matchesTotal') return terms.matchesTotal === undefined ? '—' : String(terms.matchesTotal);
    return money(terms[term]);
  };

  const expiryText = (offer: GmDashboardOffer): string => {
    const left = timeLeft(offer.offerExpiresAt, now);
    return left
      ? t(`admin.gmDashboard.time.${left.unit}Left`, { count: left.count })
      : t('admin.gmDashboard.time.expired');
  };

  const typeLabel = (type: string) => t(`contracts.types.${type}`);

  const reSignButton = (player: GmDashboardPlayer) => (
    <Button size="sm" variant="secondary" onClick={() => onOffer(player)}>
      {t('admin.gmDashboard.contracts.reSign')}
    </Button>
  );

  const waitingOnGmRow = (offer: GmDashboardOffer) => {
    const previous = offer.previousOffer;
    const terms = TERMS.filter((term) => term !== 'matchesTotal'
      || offer.matchesTotal !== undefined || previous?.matchesTotal !== undefined);
    return (
      <li key={offer.contractId} className={offer.expiresSoon ? 'gmd-row gmd-row--urgent' : 'gmd-row'}>
        <div className="gmd-row__main">
          <PlayerCell player={offer.player} />
          <span className="gmd-row__meta">
            {typeLabel(offer.type)}
            {' · '}
            {t('admin.gmDashboard.contracts.round', { round: offer.round })}
            {' · '}
            <span title={formatInstant(offer.offerExpiresAt, i18n.language)}>{expiryText(offer)}</span>
          </span>
        </div>
        <dl className="gmd-terms">
          {terms.map((term) => {
            const ask = termValue(offer, term);
            const was = previous ? termValue(previous, term) : null;
            const changed = was !== null && was !== ask;
            return (
              <div key={term} className={changed ? 'gmd-terms__item gmd-terms__item--changed' : 'gmd-terms__item'}>
                <dt>{t(`contracts.offer.${term}`)}</dt>
                <dd>
                  <span className="gmd-terms__ask">{ask}</span>
                  {was !== null && (
                    <span className="gmd-terms__was">{t('admin.gmDashboard.contracts.youOffered', { value: was })}</span>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      </li>
    );
  };

  const waitingOnPlayerRow = (offer: GmDashboardOffer) => (
    <li key={offer.contractId} className={offer.expiresSoon ? 'gmd-row gmd-row--urgent' : 'gmd-row'}>
      <div className="gmd-row__main">
        <PlayerCell player={offer.player} />
        <span className="gmd-row__meta">
          {typeLabel(offer.type)}
          {' · '}
          <span title={formatInstant(offer.offerExpiresAt, i18n.language)}>{expiryText(offer)}</span>
        </span>
      </div>
      {offer.expiresSoon && <Badge tone="warning">{t('admin.gmDashboard.contracts.expiresSoon')}</Badge>}
    </li>
  );

  const lengthText = (contract: GmDashboardExpiringContract): string => {
    if (contract.matchesLeft !== undefined) {
      return t('admin.gmDashboard.contracts.matchesLeft', { left: contract.matchesLeft, total: contract.matchesTotal ?? '—' });
    }
    if (contract.seasonEndsAt) {
      return t('admin.gmDashboard.contracts.seasonEnds', { date: formatCalendarDate(contract.seasonEndsAt, i18n.language) });
    }
    return t('admin.gmDashboard.contracts.seasonEndsUnknown');
  };

  const expiringRow = (contract: GmDashboardExpiringContract) => (
    <li key={contract.contractId} className="gmd-row">
      <div className="gmd-row__main">
        <PlayerCell player={contract.player} />
        <span className="gmd-row__meta">{typeLabel(contract.type)} · {lengthText(contract)}</span>
      </div>
      {reSignButton(contract.player)}
    </li>
  );

  const endedRow = (contract: GmDashboardEndedContract) => (
    <li key={contract.contractId} className="gmd-row">
      <div className="gmd-row__main">
        <PlayerCell player={contract.player} />
        <span className="gmd-row__meta">
          <Badge tone={contract.status === 'released' || contract.status === 'declined' ? 'loss' : 'neutral'}>
            {t(`contracts.statuses.${contract.status}`)}
          </Badge>
          {contract.endReason && (
            <span>{t(`admin.gmDashboard.contracts.endReasons.${contract.endReason}`, { defaultValue: '' })}</span>
          )}
          <span>{t('admin.gmDashboard.contracts.endedOn', { date: formatMatchDate(contract.endedAt, i18n.language) })}</span>
        </span>
      </div>
      {reSignButton(contract.player)}
    </li>
  );

  const total = contracts
    ? contracts.waitingOnGm.length + contracts.waitingOnPlayer.length
      + contracts.expiringSoon.length + contracts.recentlyEnded.length
    : 0;

  return (
    <DashboardPanel
      title={t('admin.gmDashboard.contracts.title')}
      count={contracts?.waitingOnGm.length}
      error={failed}
      isEmpty={total === 0}
      emptyText={t('admin.gmDashboard.contracts.empty')}
      viewAllTo={getAdminPath('contracts')}
      wide
    >
      {contracts && (
        <div className="gmd-contracts">
          <DashboardSubsection
            title={t('admin.gmDashboard.contracts.waitingOnGm')}
            count={contracts.waitingOnGm.length}
            emptyText={t('admin.gmDashboard.contracts.waitingOnGmEmpty')}
            viewAllTo={contractsViewPath('waiting')}
            viewAllLabel={t('admin.gmDashboard.contracts.answer')}
            rows={contracts.waitingOnGm.map(waitingOnGmRow)}
          />
          <DashboardSubsection
            title={t('admin.gmDashboard.contracts.waitingOnPlayer')}
            count={contracts.waitingOnPlayer.length}
            emptyText={t('admin.gmDashboard.contracts.waitingOnPlayerEmpty')}
            viewAllTo={contractsViewPath('offered')}
            rows={contracts.waitingOnPlayer.map(waitingOnPlayerRow)}
          />
          <DashboardSubsection
            title={t('admin.gmDashboard.contracts.expiringSoon')}
            count={contracts.expiringSoon.length}
            emptyText={t('admin.gmDashboard.contracts.expiringSoonEmpty')}
            rows={contracts.expiringSoon.map(expiringRow)}
          />
          <DashboardSubsection
            title={t('admin.gmDashboard.contracts.recentlyEnded')}
            count={contracts.recentlyEnded.length}
            emptyText={t('admin.gmDashboard.contracts.recentlyEndedEmpty')}
            rows={contracts.recentlyEnded.map(endedRow)}
          />
        </div>
      )}
    </DashboardPanel>
  );
}
