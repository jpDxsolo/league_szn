import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshCw } from 'lucide-react';
import { gmDashboardApi } from '../../../services/api/gmDashboard.api';
import type { GmDashboardPlayer, GmDashboardResponse } from '../../../types/gmDashboard';
import type { Contract } from '../../../services/api/contracts.api';
import OfferContractModal, { type OfferCandidate } from '../../economy/OfferContractModal';
import Button from '../../ui/Button';
import PageHeader from '../../ui/PageHeader';
import Skeleton from '../../ui/Skeleton';
import { useToast } from '../../ui/toastContext';
import AdminNotice from '../AdminNotice';
import ContractsPanel from './ContractsPanel';
import FreeAgentsPanel from './FreeAgentsPanel';
import { dashboardPlayerLabel } from './PlayerCell';
import { summarizeDashboard, type SummaryCount } from './gmDashboardSummary';
import MatchDayPanel from './MatchDayPanel';
import QueuesPanel from './QueuesPanel';
import UnavailablePanel from './UnavailablePanel';
import '../adminRoster.css';
import './GmDashboard.css';

interface SummaryItem {
  key: string;
  label: string;
  value: SummaryCount;
}

/**
 * GM Dashboard (GMD-03): one page with everything a GM has to act on. Every
 * section comes from `GET /admin/gm-dashboard`; one that failed shows an error
 * in its own panel while the rest still render.
 */
export default function GmDashboard() {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<GmDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const { showToast } = useToast();
  const [offerTarget, setOfferTarget] = useState<OfferCandidate | undefined>(undefined);

  const load = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setLoadError(null);
    try {
      const response = await gmDashboardApi.get(controller.signal);
      if (controller.signal.aborted) return;
      setData(response);
    } catch (err) {
      if (controller.signal.aborted) return;
      setLoadError(err instanceof Error ? err.message : t('admin.gmDashboard.loadError'));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
    return () => controllerRef.current?.abort();
  }, [load]);

  // GMD-04: Re-sign and Offer open the Manage Contracts composer for that player.
  const openOffer = useCallback((player: GmDashboardPlayer) => {
    setOfferTarget({ playerId: player.playerId, label: dashboardPlayerLabel(player).title });
  }, []);

  const handleOffered = (_contract: Contract, player: OfferCandidate) => {
    setOfferTarget(undefined);
    showToast(t('contracts.offer.sent', { defaultValue: 'Offer sent to {{name}}.', name: player.label }), 'success');
    void load();
  };

  const summaryItems = useMemo<SummaryItem[]>(() => {
    if (!data) return [];
    const summary = summarizeDashboard(data);
    const items: SummaryItem[] = [];
    if (summary.waitingOnYou !== undefined) {
      items.push({ key: 'waitingOnYou', label: t('admin.gmDashboard.summary.waitingOnYou'), value: summary.waitingOnYou });
    }
    if (summary.expiring !== undefined) {
      items.push({ key: 'expiring', label: t('admin.gmDashboard.summary.expiring'), value: summary.expiring });
    }
    items.push(
      { key: 'unavailable', label: t('admin.gmDashboard.summary.unavailable'), value: summary.unavailable },
      { key: 'queueItems', label: t('admin.gmDashboard.summary.queueItems'), value: summary.queueItems },
      { key: 'overdue', label: t('admin.gmDashboard.summary.overdue'), value: summary.overdue },
    );
    return items;
  }, [data, t]);

  const updatedAt = data
    ? new Date(data.generatedAt).toLocaleTimeString(i18n.language, { hour: 'numeric', minute: '2-digit' })
    : null;

  return (
    <div className="ar-page gm-dashboard">
      <PageHeader
        title={t('admin.gmDashboard.title')}
        subtitle={t('admin.gmDashboard.subtitle')}
        actions={(
          <div className="gm-dashboard__actions">
            {updatedAt && (
              <span className="gm-dashboard__updated">
                {t('admin.gmDashboard.updated', { time: updatedAt })}
              </span>
            )}
            <Button
              variant="secondary"
              size="sm"
              icon={<RefreshCw aria-hidden="true" size={16} />}
              loading={loading && data !== null}
              disabled={loading}
              onClick={() => void load()}
            >
              {t('admin.gmDashboard.refresh')}
            </Button>
          </div>
        )}
      />

      {loadError && (
        <AdminNotice
          tone="error"
          action={<Button size="sm" variant="secondary" onClick={() => void load()}>{t('admin.gmDashboard.retry')}</Button>}
        >
          {loadError}
        </AdminNotice>
      )}

      {!data && loading && <Skeleton variant="cards" count={4} />}

      {data && (
        <>
          <dl className="gm-dashboard__summary" aria-label={t('admin.gmDashboard.summary.label')}>
            {summaryItems.map((item) => (
              <div
                key={item.key}
                className={item.value ? 'gm-dashboard__stat gm-dashboard__stat--active' : 'gm-dashboard__stat'}
                data-testid={`gmd-summary-${item.key}`}
              >
                <dt>{item.label}</dt>
                <dd>{item.value ?? '—'}</dd>
              </div>
            ))}
          </dl>

          <div className="gm-dashboard__grid">
            {data.contracts !== undefined && (
              <ContractsPanel section={data.contracts} now={Date.parse(data.generatedAt)} onOffer={openOffer} />
            )}
            <MatchDayPanel section={data.matchDay} />
            <UnavailablePanel section={data.unavailable} />
            {data.freeAgents !== undefined && <FreeAgentsPanel section={data.freeAgents} onOffer={openOffer} />}
            <QueuesPanel section={data.queues} />
          </div>
        </>
      )}

      <OfferContractModal
        open={offerTarget !== undefined}
        onClose={() => setOfferTarget(undefined)}
        player={offerTarget}
        onOffered={handleOffered}
      />
    </div>
  );
}
