import { useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { contractsApi, type Contract } from '../../services/api/contracts.api';
import Button from '../ui/Button';
import { counterErrorMessage, gmNegotiationErrorMessage } from './economyErrors';
import {
  changedCounterTerms,
  counterFormFor,
  findOfferProblem,
  OFFER_NOTE_MAX_LENGTH,
  OFFER_PAY_FIELDS,
  parseWholeInput,
  toCounterRequest,
  type CounterTerm,
  type OfferForm,
} from './offerForm';

export interface CounterOfferFormProps {
  offer: Contract;
  /** Counter rounds left in the negotiation, from `maxCounterRounds - round`. */
  roundsLeft: number;
  /** Formats an amount with the league's currency. */
  money: (amount: number) => string;
  onCountered: (counter: Contract) => void;
  onCancel: () => void;
  /**
   * Who is countering. `player` (the default) answers a GM's offer with
   * POST /counter; `gm` answers the player's counter with POST /counter-back (CTR-05).
   */
  side?: 'player' | 'gm';
}

/**
 * A counter offer (CTR-04): the offer's terms, ready to change. Each changed
 * term shows what the other side proposed, and only changed terms (plus the
 * note) are sent. The same fields as the GM's offer composer. The player
 * counters a GM's offer; a GM counters back on the player's counter (CTR-05).
 */
export default function CounterOfferForm({
  offer,
  roundsLeft,
  money,
  onCountered,
  onCancel,
  side = 'player',
}: CounterOfferFormProps) {
  const { t } = useTranslation();
  const gm = side === 'gm';
  const [form, setForm] = useState<OfferForm>(() => counterFormFor(offer));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changed = new Set<CounterTerm>(changedCounterTerms(offer, form));
  const problem = findOfferProblem(form, offer.seasonId);
  const idPrefix = `counter-${offer.contractId}`;

  const updateForm = (patch: Partial<OfferForm>) => setForm((current) => ({ ...current, ...patch }));

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (problem || changed.size === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      const body = toCounterRequest(offer, form);
      const counter = gm
        ? await contractsApi.counterBack(offer.contractId, body)
        : await contractsApi.counter(offer.contractId, body);
      onCountered(counter);
    } catch (err) {
      setError(gm
        ? gmNegotiationErrorMessage(err, t, t('contracts.desk.waiting.counterBackFailed', 'Could not send your counter offer.'))
        : counterErrorMessage(err, t));
      setSubmitting(false);
    }
  };

  const wasLine = (term: CounterTerm, value: string) => (changed.has(term) ? (
    <span className="counter-form__was">
      {gm
        ? t('contracts.desk.waiting.was', { defaultValue: 'Player asked: {{value}}', value })
        : t('myContract.counter.was', { defaultValue: 'Offered: {{value}}', value })}
    </span>
  ) : null);

  const title = gm
    ? t('contracts.desk.waiting.counterBackTitle', 'Counter back')
    : t('myContract.counter.title', 'Your counter offer');

  return (
    <form className="counter-form" onSubmit={(event) => void handleSubmit(event)} aria-label={title}>
      <h3 className="counter-form__title">{title}</h3>
      <p className="my-contract__muted">
        {t('myContract.counter.roundsLeft', {
          defaultValue: '{{count}} counter rounds left in this negotiation',
          count: roundsLeft,
        })}
      </p>

      <div className="counter-form__fields">
        {offer.type !== 'season' && (
          <div className={`counter-form__field${changed.has('matchesTotal') ? ' counter-form__field--changed' : ''}`}>
            <label htmlFor={`${idPrefix}-matchesTotal`}>{t('contracts.offer.matchesTotal', 'Length (matches)')}</label>
            <input
              id={`${idPrefix}-matchesTotal`}
              type="number"
              inputMode="numeric"
              min={1}
              step={1}
              value={Number.isNaN(form.matchesTotal) ? '' : form.matchesTotal}
              onChange={(event) => updateForm({ matchesTotal: parseWholeInput(event.target.value) })}
            />
            {wasLine('matchesTotal', String(offer.matchesTotal ?? ''))}
          </div>
        )}
        {OFFER_PAY_FIELDS.map(({ field, fallback }) => {
          const lockedSalary = field === 'weeklySalary' && form.type === 'tryout';
          return (
            <div key={field} className={`counter-form__field${changed.has(field) ? ' counter-form__field--changed' : ''}`}>
              <label htmlFor={`${idPrefix}-${field}`}>{t(`contracts.offer.${field}`, fallback)}</label>
              <input
                id={`${idPrefix}-${field}`}
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                disabled={lockedSalary}
                value={Number.isNaN(form[field]) ? '' : form[field]}
                onChange={(event) => updateForm({ [field]: parseWholeInput(event.target.value) })}
              />
              {lockedSalary && (
                <span className="counter-form__hint">{t('contracts.offer.tryoutSalaryHint', 'Tryouts pay per match only.')}</span>
              )}
              {wasLine(field, money(offer[field]))}
            </div>
          );
        })}
      </div>

      <div className="counter-form__field">
        <label htmlFor={`${idPrefix}-note`}>
          {gm
            ? t('contracts.offer.note', 'Note to the player (optional)')
            : t('myContract.counter.note', 'Note to the GM (optional)')}
        </label>
        <textarea
          id={`${idPrefix}-note`}
          rows={2}
          maxLength={OFFER_NOTE_MAX_LENGTH}
          value={form.note}
          onChange={(event) => updateForm({ note: event.target.value })}
        />
      </div>

      {problem ? (
        <p className="counter-form__problem" role="alert">{t(`contracts.offer.problems.${problem}`)}</p>
      ) : changed.size === 0 && (
        <p className="my-contract__muted">{t('myContract.counter.noChange', 'Change at least one term to send a counter offer.')}</p>
      )}
      {error && <p className="counter-form__problem" role="alert">{error}</p>}

      <div className="my-contract__actions">
        <Button type="submit" size="sm" loading={submitting} disabled={problem !== null || changed.size === 0}>
          {gm
            ? t('contracts.desk.waiting.counterBackSubmit', 'Send counter back')
            : t('myContract.counter.submit', 'Send counter offer')}
        </Button>
        <Button size="sm" variant="ghost" disabled={submitting} onClick={onCancel}>
          {t('common.cancel', 'Cancel')}
        </Button>
      </div>
    </form>
  );
}
