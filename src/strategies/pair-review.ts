import type {
  BacktestEntryCause,
  BacktestExitCause,
  BacktestExitReason,
  BacktestFillRole,
} from './backtest-report.js';
import type { BotEntryCause, BotExitCause } from './bot-decision.js';
import type { PositionSide } from './strategy-engine.type.js';

/**
 * ============================================================================
 * 🔎 LA REVUE D'UNE PAIRE : LE RÉEL ALIGNÉ SUR LE BACKTEST
 *
 * Étape 5b de l'historique des trades (`hyperliquid-mobile/docs/roadmap.md`), depuis 0.58.0. Le bot la
 * calcule (`domain/pair-review.ts`), l'app l'affichera (5c). La doctrine qu'elle sert :
 * `nest-trading-bot/CLAUDE.md`, « Le réel vérifie le bot et le backtest ».
 *
 * Pour une paire et une fenêtre, le backtest de la version qui tournait est rejoué sur les mêmes bougies et
 * aligné, **bougie par bougie**, sur les décisions réelles. Les deux datent une décision de la même façon :
 * par l'ouverture de la bougie close sur laquelle on décide (`decisionCandleTime`, `entryTime`, `time`
 * d'une sortie). Chaque ligne répond, dans l'ordre :
 *
 * 1. **la décision** (`verdict`) : le bot a-t-il fait ce que le backtest fait ?
 * 2. **les valeurs** (`trace`) : la règle retracée sur les bougies de la revue dit-elle ce que la trace
 *    rangée disait ?
 * 3. **l'exécution** (`execution`) : ce que les exécutions de ses `oid` ont donné, face au prix que le
 *    backtest suppose — la clôture de la bougie de décision.
 *
 * **Ce qu'une ligne ne dit pas** : pourquoi le bot n'a pas décidé (`missed`). Bot arrêté, PC éteint, garde
 * d'entrée, bougie réclamée : les lignes `[decision]` du journal du bot le disent, et elles ne sont rangées
 * nulle part.
 *
 * Tous les instants sont en millisecondes. Les tailles et les frais sont des **décimaux exacts** ; un prix
 * moyen et un écart en points de base sont des nombres, faits pour être lus et jamais réutilisés dans un
 * ordre.
 * ============================================================================
 */

/**
 * - `match` : le bot et le backtest agissent sur la même bougie, même action, même côté ;
 * - `missed` : le backtest agit sur signal, aucune décision réelle ;
 * - `extra` : une décision réelle là où le backtest ne fait rien — ou alors que la paire était inactive ;
 * - `not-journaled` : une entrée par latent ou une sortie par protection du backtest. Le bot ne les
 *   enregistre pas (étape 4b, `bot-decision.ts`) : elles se montrent sans compter comme manquées ;
 * - `inactive` : le backtest agit à une bougie où la paire était désactivée ou son exchange coupé ;
 * - `no-backtest` : une décision réelle sur une période sans backtest — version inconnue, ou stratégie
 *   que le backtest ne sait pas rejouer. La période dit laquelle (`PairReviewSpan.reason`).
 */
export const PAIR_REVIEW_VERDICTS = [
  'match',
  'missed',
  'extra',
  'not-journaled',
  'inactive',
  'no-backtest',
] as const;

export type PairReviewVerdict = (typeof PAIR_REVIEW_VERDICTS)[number];

/**
 * Pourquoi une période n'est pas revue comme active :
 *
 * - `pair-absent` : la paire n'existait pas encore, ou plus ;
 * - `pair-disabled` : la version courante était désactivée (`enabled !== true`, comme le bot la lit) ;
 * - `exchange-off` : l'interrupteur de l'exchange était coupé ;
 * - `unknown-version` : aucune version connue — l'archive commence au 2026-12-10, ou une version s'est
 *   perdue (voir `PairHistory`) ;
 * - `not-backtestable` : une version dont la stratégie ne se rejoue pas en backtest.
 */
export type PairReviewSpanReason =
  | 'pair-absent'
  | 'pair-disabled'
  | 'exchange-off'
  | 'unknown-version'
  | 'not-backtestable';

/** Une période de la fenêtre, `[from, to)`, et ce que la revue pouvait y vérifier. */
export interface PairReviewSpan {
  from: number;
  to: number;
  /** La version en vigueur, `null` si aucune. */
  version: number | null;
  status: 'active' | 'inactive' | 'no-backtest';
  /** `null` pour une période active. */
  reason: PairReviewSpanReason | null;
}

/** Une position au début de la fenêtre : un côté, à plat, ou inconnue. */
export type PairReviewPosition = PositionSide | 'flat' | 'unknown';

/** La décision réelle d'une ligne, telle que le bot l'a rangée. */
export interface PairReviewLive {
  decisionId: string;
  /** La version que le bot a lue pour décider. */
  pairVersion: number;
  cause: BotEntryCause | BotExitCause;
  sentAt: number;
  /** Ce que le bot a cru remplir (`BotDecision.filledBase`), `null` s'il ne l'a jamais su. */
  recordedFilledBase: string | null;
}

/** L'action du backtest d'une ligne. */
export interface PairReviewBacktest {
  cause: BacktestEntryCause | BacktestExitCause;
  /** Le genre d'une sortie (`signal`, `stop-loss`, `take-profit`) ; `null` pour une entrée. */
  exitReason: BacktestExitReason | null;
  /** Le prix supposé : la clôture de la bougie pour un signal, le prix de l'ordre pour un latent ou une protection. */
  price: number;
  role: BacktestFillRole;
  /**
   * Une entrée : la part de l'allocation engagée (1 pour un signal). Une sortie : la part de la position
   * d'origine qui sort ici.
   */
  fraction: number;
}

/**
 * La trace rangée, comparée à la même règle retracée sur les bougies de la revue :
 *
 * - `same` : mêmes verdicts, mêmes valeurs ;
 * - `values-differ` : mêmes verdicts, des valeurs différentes. Attendu en petit sur un indicateur à
 *   mémoire infinie (EMA, RSI) : le passage réel lit 500 bougies, le backtest une série plus longue ;
 * - `verdict-differs` : au moins une condition a changé de verdict — les deux n'ont pas lu la même chose ;
 * - `shape-differs` : les deux arbres n'ont pas la même forme — pas la même règle ;
 * - `not-traced` : rien à comparer — une décision de code, sans trace, ou une bougie hors de la revue.
 */
export type PairReviewTraceVerdict =
  | 'same'
  | 'values-differ'
  | 'verdict-differs'
  | 'shape-differs'
  | 'not-traced';

export interface PairReviewTraceCheck {
  verdict: PairReviewTraceVerdict;
  /**
   * Le plus grand écart relatif entre deux valeurs comparées (`|a − b| / max(|a|, |b|)`), `0` si toutes
   * sont égales, `null` si aucune paire de nombres n'a été comparée.
   */
  maxRelativeGap: number | null;
  /** Les valeurs présentes d'un côté et `null` de l'autre. */
  nullMismatches: number;
  /** Les chemins des conditions dont le verdict diffère (`rules.long.entry.conditions[0]`). */
  differingVerdicts: string[];
}

/**
 * Ce que l'ordre d'une décision réelle a donné, lu dans les exécutions d'Hyperliquid :
 *
 * - `measured` : des exécutions retrouvées, par `oid`, ou **sans** `oid` pour une décision au résultat
 *   inconnu (même marché, même sens, après `sentAt`, avant la décision suivante, et qu'aucune autre
 *   décision ne réclame) ;
 * - `nothing-filled` : un ordre refusé ou resté vide, et aucune exécution ne dit le contraire ;
 * - `fills-unavailable` : le bot a rempli quelque chose, et aucune exécution de ses `oid` n'est retrouvée.
 *   Hyperliquid ne garde que les 10 000 dernières exécutions du compte ;
 * - `unattached` : un résultat inconnu sans aucune exécution candidate ;
 * - `ambiguous` : un résultat inconnu avec plusieurs ordres candidats. Le doute se montre, il ne se
 *   tranche pas.
 */
export type PairReviewExecution =
  | {
      status: 'measured';
      attachedBy: 'oid' | 'market-and-side';
      oids: number[];
      fills: number;
      /** La somme des tailles exécutées, exacte. */
      filledBase: string;
      /** Égale à ce que le bot a rangé ? `null` quand il ne l'a jamais su. */
      matchesRecord: boolean | null;
      /** Le prix moyen pondéré par la taille. Un nombre : une division, faite pour la lecture. */
      averagePrice: number;
      /** La clôture de la bougie de décision, `null` si la revue n'a pas cette bougie. */
      candleClose: number | null;
      /** L'écart à la clôture, en points de base : **positif quand le réel a fait mieux** que le backtest. */
      gapBps: number | null;
      /** La part de la taille exécutée en taker (`crossed`), dans [0, 1]. */
      takerShare: number;
      /** Les frais payés, exacts, par jeton : négatifs pour une remise maker. */
      fees: Record<string, string>;
      /** De la clôture de la bougie de décision à la première exécution. */
      firstFillDelayMs: number;
    }
  | { status: 'nothing-filled' }
  | { status: 'fills-unavailable'; oids: number[] }
  | { status: 'unattached' }
  | { status: 'ambiguous'; candidateOids: number[] };

export interface PairReviewRow {
  /** Ouverture de la bougie de décision. */
  candleTime: number;
  action: 'enter' | 'exit';
  /** Le côté entré, ou le côté de la position refermée. */
  side: PositionSide;
  verdict: PairReviewVerdict;
  /** La version en vigueur à la clôture de la bougie, `null` si aucune. */
  version: number | null;
  /** La décision réelle nomme une autre version que celle en vigueur : le bot lisait une liste périmée. */
  versionMismatch: boolean;
  live: PairReviewLive | null;
  backtest: PairReviewBacktest | null;
  /** Pour une décision réelle seulement. */
  trace: PairReviewTraceCheck | null;
  /** Pour une décision réelle seulement. */
  execution: PairReviewExecution | null;
}

/** La revue d'une paire sur une fenêtre `[from, to)`. */
export interface PairReview {
  pairId: string;
  coin: string;
  /** L'intervalle des bougies, tel que la paire l'écrit (`15`). */
  interval: string;
  from: number;
  to: number;
  /**
   * D'où vient l'état de l'interrupteur de l'exchange : le journal (`exchange_switches`), ou, faute de la
   * moindre ligne, l'état courant du compte — supposé avoir tenu sur toute la fenêtre.
   */
  exchangeSwitch: 'journal' | 'current-state';
  /**
   * Les positions au début de la fenêtre : celle du backtest, et celle du réel, lue dans la première
   * exécution de la fenêtre (`startPosition`). Si elles diffèrent, les premières lignes peuvent diverger
   * pour cette seule raison.
   */
  start: { backtest: PairReviewPosition; live: PairReviewPosition };
  spans: PairReviewSpan[];
  /** Par bougie, la sortie d'un retournement avant son entrée. */
  rows: PairReviewRow[];
  counts: Record<PairReviewVerdict, number>;
}
