import type { IExchangeStrategy } from '../exchange/exchange-config.interface.js';

/**
 * Une stratégie à backtester (`POST /analysis`).
 *
 * ⚠️ **Le bloc entier depuis 0.38.0** (2026-11-25), et non plus ses seules règles : `rules`
 * disparaît. Le bot simule les signaux, les entrées latentes limite, les protections et
 * `exitBehavior`, une position à la fois, comme il les exécute (étape 3 de
 * `hyperliquid-mobile/docs/strategies/strategy-model.md`). Un client antérieur qui enverrait encore
 * `rules` est refusé par la validation stricte du bot (`forbidNonWhitelisted`), et non servi en
 * silence sur une stratégie vide.
 *
 * Une stratégie de la bibliothèque, qui ne porte que des règles, se présente sous cette forme en
 * rangeant ses règles dans les `signals` de chaque côté. Ce qui n'est pas backtestable — une garde,
 * une stratégie codée en dur — se reconnaît avant l'envoi par `backtestabilityOf`.
 */
export interface AnalysisStrategyRequest {
  id: string;
  name: string;
  strategy: IExchangeStrategy;
}
