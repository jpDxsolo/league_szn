import type { HTMLAttributes } from 'react';
import { wrestlerNameParts, type WrestlerNameSource, type WrestlerSlot } from '../../utils/playerName';
import './WrestlerName.css';

export interface WrestlerNameProps extends HTMLAttributes<HTMLSpanElement> {
  player: WrestlerNameSource;
  variant?: WrestlerSlot;
  /** Adds the player's own name as a muted caption after the wrestler name. */
  showPlayer?: boolean;
}

/**
 * NICK-02: a wrestler's name with the nickname styled in front. Reads the same
 * as `wrestlerDisplayName`. A player on the placeholder shows their own name,
 * and then the caption would only repeat it, so it is left out.
 */
export default function WrestlerName({ player, variant = 'primary', showPlayer = false, className = '', ...rest }: WrestlerNameProps) {
  const { nickname, name } = wrestlerNameParts(player, variant);
  const playerName = player.name?.trim();
  const caption = showPlayer && playerName && playerName !== name ? playerName : undefined;
  return (
    <span className={`wrestler-name ${className}`.trim()} {...rest}>
      {nickname && (
        <>
          <span className="wrestler-nickname">&quot;{nickname}&quot;</span>{' '}
        </>
      )}
      {name}
      {caption && (
        <>
          {' '}
          <span className="wrestler-name__player">({caption})</span>
        </>
      )}
    </span>
  );
}
