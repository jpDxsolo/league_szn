import { useTranslation } from 'react-i18next';
import Card from '../ui/Card';
import FormDots from '../ui/FormDots';
import type { FormResult } from '../ui/FormDots';
import { formatRecord, getSimRecord, getWinPercentage, getWinTone } from './profileRecord';
import type { RecordBreakdown, SimRecordFields, WinLossRecord } from './profileRecord';

interface RecordSummaryProps {
  /** The official record; sim fields, when sent, show as a line under it. */
  record: WinLossRecord & SimRecordFields;
  recentForm?: FormResult[];
  streak?: { type: FormResult; count: number };
  /** Current championships. Left out where titles are not shown. */
  titlesHeld?: number;
  /** All-time league points from the standings; left out when the standings do not list the player. */
  points?: number;
  /** Ready-made rank text, e.g. "#2 in Raw". */
  rank?: string;
  /** Standard, simulated and combined records; the split is left out without it. */
  breakdown?: RecordBreakdown;
}

const BREAKDOWN_ROWS = ['standard', 'simulated', 'combined'] as const;

/** All-time record as one row of figures. */
export default function RecordSummary({ record, recentForm, streak, titlesHeld, points, rank, breakdown }: RecordSummaryProps) {
  const { t } = useTranslation();
  const tone = getWinTone(record);
  const simRecord = getSimRecord(record);

  return (
    <section className="profile-section" aria-labelledby="profile-record-title">
      <h2 className="profile-section__title" id="profile-record-title">{t('publicProfile.allTimeRecord')}</h2>
      <Card>
        <dl className="profile-figures">
          <div>
            <dt>{t('publicProfile.record')}</dt>
            <dd>{formatRecord(record)}</dd>
            {simRecord && (
              <dd className="profile-sim-record" title={t('publicProfile.simRecordHint')} data-testid="profile-sim-record">
                {t('publicProfile.simRecord', { record: formatRecord(simRecord) })}
              </dd>
            )}
          </div>
          {points !== undefined && (
            <div>
              <dt>{t('publicProfile.points')}</dt>
              <dd>{points}</dd>
            </div>
          )}
          {rank && (
            <div>
              <dt>{t('publicProfile.rank')}</dt>
              <dd>{rank}</dd>
            </div>
          )}
          <div>
            <dt>{t('publicProfile.winPercent')}</dt>
            <dd className={tone ? `profile-win--${tone}` : undefined}>{getWinPercentage(record)}</dd>
          </div>
          {titlesHeld !== undefined && (
            <div>
              <dt>{t('publicProfile.titlesHeld')}</dt>
              <dd>{titlesHeld}</dd>
            </div>
          )}
          {recentForm && recentForm.length > 0 && (
            <div>
              <dt>{t('publicProfile.form')}</dt>
              <dd><FormDots results={recentForm} /></dd>
            </div>
          )}
          {streak && (
            <div>
              <dt>{t('publicProfile.streak')}</dt>
              <dd>{streak.count}{streak.type}</dd>
            </div>
          )}
        </dl>
      </Card>
      {breakdown && (
        <Card padding="none" className="profile-record-split">
          <h3 className="profile-record-split__title">{t('publicProfile.recordSplit.title')}</h3>
          <ul className="profile-rows">
            {BREAKDOWN_ROWS.map((kind) => {
              const rowRecord = breakdown[kind];
              const rowTone = getWinTone(rowRecord);
              return (
                <li key={kind} className={`profile-row${kind === 'combined' ? ' profile-row--total' : ''}`}>
                  <span className="profile-row__main">{t(`publicProfile.recordSplit.${kind}`)}</span>
                  <span className="profile-row__figure">{formatRecord(rowRecord)}</span>
                  <span className={`profile-row__figure ${rowTone ? `profile-win--${rowTone}` : ''}`.trim()}>
                    {getWinPercentage(rowRecord)}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="profile-record-split__hint">{t('publicProfile.recordSplit.hint')}</p>
        </Card>
      )}
    </section>
  );
}
