import { getAdminPath } from '../../config/navConfig';

/** The tabs of Manage Contracts. `?view=<tab>` opens one directly (GMD-04). */
export const CONTRACTS_VIEWS = ['waiting', 'active', 'offered', 'freeAgents', 'history'] as const;

export type ContractsView = (typeof CONTRACTS_VIEWS)[number];

export const CONTRACTS_VIEW_PARAM = 'view';

export function isContractsView(value: string | null): value is ContractsView {
  return CONTRACTS_VIEWS.some((view) => view === value);
}

/** Link to one tab of Manage Contracts. */
export function contractsViewPath(view: ContractsView): string {
  return `${getAdminPath('contracts')}?${CONTRACTS_VIEW_PARAM}=${view}`;
}
