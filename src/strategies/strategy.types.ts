import type { StrategyRules } from './strategy-engine.type';

/**
 * Requête d'une stratégie dynamique à exécuter (backtest).
 *
 * `rules` est exactement ce que `signalRulesOf` rend pour une stratégie
 * stockée — les règles des côtés actifs —, et c'est ce que le moteur évalue en
 * live. ⚠️ Le backtest ne porte encore que sur ces règles : ni les latents ni
 * les protections du bloc (étape 3 de `hyperliquid-mobile/docs/strategies/strategy-model.md`).
 */
export interface AnalysisStrategyRequest {
  id: string;
  name: string;
  rules?: StrategyRules;
}
