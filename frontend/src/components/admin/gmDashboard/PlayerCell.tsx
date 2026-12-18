import { Link } from 'react-router-dom';
import type { GmDashboardPlayer } from '../../../types/gmDashboard';
import { isNeedsWrestler } from '../../../utils/needsWrestler';

/** The billed name first (wrestler, else player), with the player's name under it. */
export function dashboardPlayerLabel(player: Pick<GmDashboardPlayer, 'name' | 'currentWrestler'>): { title: string; sub?: string } {
  const wrestler = player.currentWrestler?.trim();
  return wrestler && !isNeedsWrestler(wrestler) ? { title: wrestler, sub: player.name } : { title: player.name };
}

/** A player on the dashboard, linked to their profile. */
export default function PlayerCell({ player }: { player: GmDashboardPlayer }) {
  const label = dashboardPlayerLabel(player);
  return (
    <Link to={`/player/${encodeURIComponent(player.playerId)}`} className="gmd-player">
      <span className="gmd-player__name">{label.title}</span>
      {label.sub && <span className="gmd-player__sub">{label.sub}</span>}
    </Link>
  );
}
