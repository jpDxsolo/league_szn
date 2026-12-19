import { useTranslation } from 'react-i18next';
import type { Contract } from '../../services/api/contracts.api';
import { roundProposer } from './contractDisplay';

export interface NegotiationHistoryProps {
  /** The negotiation, first offer first (see `negotiationRounds`). */
  rounds: Contract[];
  money: (amount: number) => string;
  idPrefix: string;
  /** Whose page this is: the player reads their own rounds as "You", staff read them as "Player". */
  viewer?: 'player' | 'gm';
}

/**
 * Each round of a negotiation, first offer first: who proposed it and its
 * terms (CTR-04). Shared by My Contract and the staff contracts desk (CTR-05).
 */
export default function NegotiationHistory({ rounds, money, idPrefix, viewer = 'player' }: NegotiationHistoryProps) {
  const { t } = useTranslation();
  const headingId = `${idPrefix}-history`;
  return (
    <section className="my-contract__history" aria-labelledby={headingId}>
      <h3 id={headingId} className="my-contract__history-title">{t('myContract.history.title', 'Negotiation history')}</h3>
      <ol className="my-contract__history-list">
        {rounds.map((round, index) => {
          const proposer = roundProposer(round);
          let who: string;
          if (proposer === 'gm') who = t('myContract.history.byGm', 'GM');
          else if (viewer === 'gm') who = t('myContract.history.byPlayer', 'Player');
          else who = t('myContract.history.byYou', 'You');
          return (
            <li key={round.contractId} className="my-contract__history-row">
              <span className="my-contract__history-who">
                {t('myContract.history.round', { defaultValue: 'Round {{number}}', number: index + 1 })}
                {' · '}
                {who}
              </span>
              <span className="my-contract__history-terms">
                {round.matchesTotal !== undefined && (
                  <span>{t('myContract.offers.matches', { defaultValue: '{{count}} matches', count: round.matchesTotal })}</span>
                )}
                <span>{t('myContract.history.perMatchPay', { defaultValue: '{{amount}} per match', amount: money(round.perMatchPay) })}</span>
                <span>{t('myContract.history.weeklySalary', { defaultValue: '{{amount}} a week', amount: money(round.weeklySalary) })}</span>
                <span>{t('myContract.history.winBonus', { defaultValue: '{{amount}} a win', amount: money(round.winBonus) })}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
