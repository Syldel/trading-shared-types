import type { AnalysisRequest } from '../analysis/analysis.type.js';
import type { BacktestEntryCause, BacktestExitLeg } from './backtest-report.js';
import type { RuleTrace } from './rule-trace.js';
import type { PositionSide } from './strategy-engine.type.js';

/**
 * ============================================================================
 * 🔎 L'EXPLICATION D'UN TRADE DU BACKTEST : L'ARBRE ET SES VALEURS, À LA DEMANDE
 *
 * Étape 3b-2 de l'historique des trades (`hyperliquid-mobile/docs/roadmap.md`), depuis 0.52.0.
 * `POST /analysis/explain` sur le bot.
 *
 * Le rapport de backtest ne porte que la **cause** de chaque position (`BacktestEntryCause`,
 * `BacktestExitCause`) : la trace complète pesait de 0,6 à 2,5 Kio par position (décision du
 * 2026-12-10). Un backtest se recalcule, donc la trace d'**un** trade se redemande au bot quand on le
 * touche : il rejoue la même requête, retrouve le trade, et rend ses traces.
 *
 * **La même requête, au champ près.** Le préchauffage des bougies dépend de tout ce qui est posé sur le
 * chart (indicateurs et expressions compris) : une autre requête donnerait d'autres décimales, et en
 * principe d'autres trades. `fresh` est refusé pour la même raison — relire les bougies, c'est
 * rejouer sur autre chose.
 *
 * **Le bot vérifie qu'il rejoue bien ce que l'app a montré.** Rien ne garantit qu'un rejeu redonne le
 * même trade : la dernière bougie était peut-être en cours, et le cache des bougies expire. L'app envoie
 * donc la position telle qu'elle l'a vue, et le bot refuse (409) si le rejeu en donne une autre — il ne
 * montre jamais l'arbre d'un trade voisin.
 * ============================================================================
 */

/**
 * La position à expliquer, telle que l'app l'a reçue dans le rapport : un trade refermé ou une position
 * encore ouverte. Le bot la retrouve par `side` et `entryTime`, puis compare le reste au rejeu.
 */
export interface ExplainedPosition {
  side: PositionSide;
  entryTime: number;
  entryPrice: number;
  entryCause: BacktestEntryCause;
  /** Toutes ses sorties, dans l'ordre : celles d'un trade, ou les parts déjà sorties d'une position ouverte. */
  exits: BacktestExitLeg[];
}

/** `POST /analysis/explain` : la requête qui a produit le rapport, et la position visée. */
export interface TradeExplanationRequest extends Omit<AnalysisRequest, 'fresh'> {
  explain: {
    /** L'`id` d'une stratégie de `strategies`, qui doit y être une seule fois. */
    strategyId: string;
    position: ExplainedPosition;
  };
}

/**
 * Ce qui explique une sortie, selon sa cause. Les traces sont celles des règles de signal à la bougie
 * de la **décision** (`decidedAt`), qui peut précéder la sortie (`exitBehavior`).
 *
 * - `exit-rule` : la règle de sortie de son côté ;
 * - `entry-no-longer-true` : la règle d'entrée à la bougie d'avant la décision (`before`, encore vraie)
 *   et à la décision (`after`) ; `ceasedConditions(before, after)` redonne les conditions qui ont cessé ;
 * - `reversal` : la règle d'entrée du côté **opposé**, qui l'a retournée ;
 * - `protection` : rien. ⚠️ La condition d'une protection n'est pas tracée.
 */
export type TradeExplanationExit =
  | { kind: 'exit-rule'; rule: RuleTrace }
  | { kind: 'entry-no-longer-true'; before: RuleTrace; after: RuleTrace }
  | { kind: 'reversal'; opposite: RuleTrace }
  | { kind: 'protection' };

export interface TradeExplanation {
  strategyId: string;
  /**
   * La règle d'entrée de son côté, à la bougie d'entrée. `null` pour une entrée **latente** :
   * ⚠️ la condition qui avait fait poser l'ordre n'est pas tracée.
   */
  entry: RuleTrace | null;
  /** Une par sortie de la position, dans le même ordre que `ExplainedPosition.exits`. */
  exits: TradeExplanationExit[];
  /** L'âge des bougies rejouées, comme `AnalysisResponse.candlesAgeMs`. */
  candlesAgeMs: number;
}
