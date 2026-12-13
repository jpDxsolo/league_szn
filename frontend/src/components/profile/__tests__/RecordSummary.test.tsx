import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => (options?.record ? `${key} ${String(options.record)}` : key),
  }),
}));

import RecordSummary from '../RecordSummary';

const record = { wins: 7, losses: 3, draws: 0 };

describe('RecordSummary', () => {
  it('leaves out the standard/simulated split without a breakdown', () => {
    render(<RecordSummary record={record} />);
    expect(screen.queryByText('publicProfile.recordSplit.title')).not.toBeInTheDocument();
  });

  it('shows the sim record under the official record, with the hint as a tooltip', () => {
    render(<RecordSummary record={{ ...record, simWins: 2, simLosses: 1, simDraws: 0 }} />);

    const simRecord = screen.getByTestId('profile-sim-record');
    expect(simRecord).toHaveTextContent('publicProfile.simRecord 2-1-0');
    expect(simRecord).toHaveAttribute('title', 'publicProfile.simRecordHint');
    expect(screen.getByText('7-3-0')).toBeInTheDocument();
  });

  it('shows a sim record that is only draws', () => {
    render(<RecordSummary record={{ ...record, simWins: 0, simLosses: 0, simDraws: 1 }} />);
    expect(screen.getByTestId('profile-sim-record')).toHaveTextContent('0-0-1');
  });

  it('hides the sim record when it is all zero or missing', () => {
    const { unmount } = render(<RecordSummary record={{ ...record, simWins: 0, simLosses: 0, simDraws: 0 }} />);
    expect(screen.queryByTestId('profile-sim-record')).not.toBeInTheDocument();
    unmount();

    render(<RecordSummary record={record} />);
    expect(screen.queryByTestId('profile-sim-record')).not.toBeInTheDocument();
  });

  it('shows standard, simulated and combined records with win rates', () => {
    render(
      <RecordSummary
        record={record}
        breakdown={{
          standard: { wins: 5, losses: 3, draws: 0 },
          simulated: { wins: 2, losses: 0, draws: 0 },
          combined: record,
        }}
      />,
    );

    const rows = screen.getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(within(rows[0]).getByText('publicProfile.recordSplit.standard')).toBeInTheDocument();
    expect(within(rows[0]).getByText('5-3-0')).toBeInTheDocument();
    expect(within(rows[0]).getByText('62.5%')).toBeInTheDocument();
    expect(within(rows[1]).getByText('publicProfile.recordSplit.simulated')).toBeInTheDocument();
    expect(within(rows[1]).getByText('2-0-0')).toBeInTheDocument();
    expect(within(rows[2]).getByText('publicProfile.recordSplit.combined')).toBeInTheDocument();
    expect(within(rows[2]).getByText('7-3-0')).toBeInTheDocument();
  });
});
