import {
  RULES_STRATEGY_SHORTNAME,
  STRATEGY_SIDE_KEYS,
  sideSignalsEnabled,
  type IExchangeStrategy,
} from '../exchange/exchange-config.interface.js';

/**
 * Ce qu'un backtest peut rejouer d'une stratégie, décidé une fois pour le bot et pour l'app.
 *
 * Le bot refuse ce qui n'est pas backtestable ; l'app le reconnaît **avant** l'envoi, parce que
 * `POST /analysis` rejette la requête entière si l'une de ses stratégies est refusée, indicateurs
 * compris. Deux prédicats écrits chacun de son côté finiraient par ne plus dire la même chose : un
 * écran qui annonce « rien à backtester » pour une stratégie que le bot aurait acceptée, ou
 * l'inverse.
 *
 * - `guard` : rien ne peut **ouvrir** une position — ni signaux activés, ni latent actif. Une garde
 *   ne fait que protéger une position ouverte ailleurs : il n'y a rien à mesurer, et l'écran le dit
 *   (`strategy-model.md`, « Ce que désactivé veut dire »).
 * - `coded` : une stratégie codée en dur décide par son code. La seule encore servie,
 *   `oracle-flow-reversion`, décide sur des relevés de marché, pas sur des bougies : la rejouer sur
 *   des bougies inventerait ce qu'elle aurait vu.
 *
 * ⚠️ Ce prédicat ne valide pas : une stratégie `backtestable` peut encore être refusée par
 * `collectStrategyIssues` (une règle mal formée, un indicateur inconnu).
 */
export type Backtestability =
  | { state: 'backtestable' }
  | { state: 'guard'; reason: string }
  | { state: 'coded'; reason: string };

export function backtestabilityOf(
  strategy: Pick<IExchangeStrategy, 'shortname' | 'long' | 'short'>,
): Backtestability {
  if (strategy.shortname !== RULES_STRATEGY_SHORTNAME) {
    return {
      state: 'coded',
      reason:
        `Strategy "${strategy.shortname}" decides in code, not on candles: ` +
        `only "${RULES_STRATEGY_SHORTNAME}" strategies can be replayed.`,
    };
  }

  const canOpen = STRATEGY_SIDE_KEYS.some(
    (side) =>
      sideSignalsEnabled(strategy, side) ||
      (strategy[side]?.latent ?? []).some((entry) => entry.enabled !== false),
  );
  if (!canOpen) {
    return {
      state: 'guard',
      reason:
        'This strategy can only protect a position opened elsewhere: no side has enabled signals ' +
        'or an active latent entry, so there is nothing to backtest.',
    };
  }

  return { state: 'backtestable' };
}
