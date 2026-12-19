import { useId } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { CircleAlert } from 'lucide-react';

export interface DashboardPanelProps {
  title: string;
  /** Shown beside the title. Left out when the panel has no single count. */
  count?: number;
  /** The section failed to load on the server; replaces the body. */
  error?: boolean;
  /** Shown instead of the body when `isEmpty` is true. */
  emptyText?: string;
  isEmpty?: boolean;
  /** "View all" link to the full admin page. */
  viewAllTo?: string;
  viewAllLabel?: string;
  /** Spans the full grid width on desktop. */
  wide?: boolean;
  children?: ReactNode;
}

/** One card on the GM Dashboard: a title, a count, and its list or a section error. */
export default function DashboardPanel({
  title,
  count,
  error = false,
  emptyText,
  isEmpty = false,
  viewAllTo,
  viewAllLabel,
  wide = false,
  children,
}: DashboardPanelProps) {
  const { t } = useTranslation();
  const headingId = useId();

  let body: ReactNode = children;
  if (error) {
    body = (
      <p className="gmd-panel__error" role="alert">
        <CircleAlert aria-hidden="true" size={16} />
        {t('admin.gmDashboard.panel.sectionError')}
      </p>
    );
  } else if (isEmpty) {
    body = <p className="gmd-panel__empty">{emptyText}</p>;
  }

  return (
    <section className={wide ? 'gmd-panel gmd-panel--wide' : 'gmd-panel'} aria-labelledby={headingId}>
      <header className="gmd-panel__header">
        <h2 id={headingId} className="gmd-panel__title">
          {title}
          {!error && count !== undefined && <span className="gmd-panel__count">{count}</span>}
        </h2>
        {viewAllTo && (
          <Link className="gmd-panel__view-all" to={viewAllTo}>
            {viewAllLabel ?? t('admin.gmDashboard.panel.viewAll')}
          </Link>
        )}
      </header>
      <div className="gmd-panel__body">{body}</div>
    </section>
  );
}

export interface DashboardSubsectionProps {
  title: string;
  count?: number;
  emptyText: string;
  viewAllTo?: string;
  viewAllLabel?: string;
  /** The list rows (`<li>`); an empty array shows `emptyText`. */
  rows: ReactNode[];
  /** Caps the list height and scrolls, for lists that can run long. */
  scroll?: boolean;
}

/** A titled list inside a panel, such as "Waiting on you" under Contracts. */
export function DashboardSubsection({
  title,
  count,
  emptyText,
  viewAllTo,
  viewAllLabel,
  rows,
  scroll = false,
}: DashboardSubsectionProps) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section className="gmd-sub" aria-labelledby={headingId}>
      <header className="gmd-panel__header">
        <h3 id={headingId} className="gmd-sub__title">
          {title}
          {count !== undefined && <span className="gmd-panel__count">{count}</span>}
        </h3>
        {viewAllTo && (
          <Link className="gmd-panel__view-all" to={viewAllTo}>
            {viewAllLabel ?? t('admin.gmDashboard.panel.viewAll')}
          </Link>
        )}
      </header>
      {rows.length === 0
        ? <p className="gmd-panel__empty">{emptyText}</p>
        : <ul className={scroll ? 'gmd-list gmd-list--scroll' : 'gmd-list'}>{rows}</ul>}
    </section>
  );
}
