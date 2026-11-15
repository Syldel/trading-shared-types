import type { ChartInterval } from '../chart.type';
import type { IndicatorRequest } from '../indicators/indicator-request.types';
import type { IndicatorSeriesType, SimpleSeriesPoint } from '../indicators/indicator-series.types';
import type { BacktestReport } from '../strategies/backtest-report';
import type { Operand, TimelineSignal } from '../strategies/strategy-engine.type';
import type { AnalysisStrategyRequest } from '../strategies/strategy.types';
import type { AnalysisCandle } from './analysis-candle.type';

/**
 * Une expression à calculer pour l'affichage chart (Chart UI) : n'importe
 * quel `Operand` (indicateur, prix, arith, ou une transformation glissante
 * comme `ZScore`/`Percentile`), pas seulement un indicateur "brut" — c'est
 * littéralement l'opérande qu'une condition de stratégie évaluerait, donc un
 * débogage visuel exact d'une règle.
 *
 * `id` absent : la clé de réponse (`AnalysisResponse.expressions`) est
 * dérivée de `operand` via `buildOperandKey` (operand-key.ts) — le frontend
 * peut calculer la même clé de son côté sans avoir à en inventer une.
 */
export interface ExpressionRequest {
  id?: string;
  operand: Operand;
}

/**
 * Requête globale d'analyse envoyée au backend
 */
export interface AnalysisRequest {
  symbol: string;
  interval: ChartInterval;
  startTime?: number;
  endTime?: number;
  lookbackPeriod?: number;
  indicators?: IndicatorRequest[];
  strategies?: AnalysisStrategyRequest[];
  expressions?: ExpressionRequest[];
  /**
   * Relire les bougies chez Hyperliquid au lieu de les servir depuis un cache du serveur.
   *
   * Le serveur **revalide** : il relit, puis range la lecture sous la même clé, pour que les appels
   * ordinaires suivants servent ces bougies-là et non celles d'avant. Absent ou `false` : le cache
   * sert (un quart d'intervalle, 15 s au moins, côté bot).
   *
   * Un champ et non un en-tête `Cache-Control` : un serveur qui ne connaît pas ce champ refuse la
   * requête (validation stricte du bot, `forbidNonWhitelisted`) au lieu de servir son cache en silence.
   * Ce que la demande a donné se lit dans `AnalysisResponse.candlesAgeMs`.
   */
  fresh?: boolean;
}

/**
 * Réponse globale renvoyée par le service d'analyse
 */
export interface AnalysisResponse {
  symbol: string;
  interval: ChartInterval;
  candles: AnalysisCandle[];
  /**
   * L'âge des bougies au moment où la réponse est assemblée, en millisecondes : l'horloge du
   * serveur au moment de répondre, moins celle du moment où il a reçu ces bougies d'Hyperliquid.
   *
   * Un **âge** et non une date : le client en déduit l'heure de lecture sur sa propre horloge
   * (`reçu à − candlesAgeMs`) sans jamais comparer deux horloges, qui peuvent différer de plusieurs
   * secondes. Le transit de la réponse n'y est pas compté : l'âge réel est un peu plus grand.
   *
   * C'est lui qui rend `fresh` vérifiable — une demande suivie d'effet rend un âge de l'ordre du
   * temps de calcul — et qui dit de combien sont anciennes des bougies servies depuis le cache.
   *
   * ⚠️ Un client doit s'attendre à ne pas le trouver face à un serveur antérieur à ce champ, et le
   * dire plutôt que de supposer des bougies fraîches.
   */
  candlesAgeMs: number;
  indicators: Record<string, IndicatorSeriesType>;
  strategies: {
    id: string;
    name: string;
    signals: TimelineSignal[];
    /**
     * Calculé sur la fenêtre demandée (`AnalysisRequest.startTime`), jamais sur
     * l'amorçage que le serveur ajoute devant — voir `buildBacktestReport`.
     */
    report: BacktestReport;
  }[];
  /** Clé = `id` fourni par la requête, sinon `buildOperandKey(operand)`. */
  expressions: Record<string, SimpleSeriesPoint[]>;
  summary: {
    lastClose: number | null;
  };
}
