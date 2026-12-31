import type { AnalysisCandle } from '../analysis/analysis-candle.type.js';
import { POSITION_SIDES, type PositionSide } from './strategy-engine.type.js';

/**
 * Rapport de backtest d'une stratégie, mesuré sur les **positions simulées** et sur les bougies
 * où elles l'ont été.
 *
 * ⚠️ **Depuis la version 0.38.0, ce module ne simule plus rien** (2026-11-25). Il rejouait une
 * timeline de signaux côté par côté, chaque côté indépendant de l'autre : une entrée LONG ne
 * refermait pas un SHORT, et `total` devenait `null` quand les deux se chevauchaient. Le bot, lui,
 * ne tient qu'une position par paire, se retourne sur un signal contraire et applique
 * `exitBehavior` (`perp-decision.ts`) : le chiffre décrivait donc déjà autre chose que ce qui
 * tourne, avant même les latents et les protections. La simulation du bloc entier — signaux,
 * latents limite, protections — vit désormais dans le bot, seul à posséder le code qu'elle doit
 * rejouer (`decidePerpAction`, `planProtections`). Voir
 * `hyperliquid-mobile/docs/strategies/strategy-model.md`, « Le backtest du bloc ». Ce module
 * mesure ce qu'elle rend, et refuse ce qu'il ne peut pas mesurer.
 *
 * Chaque rendement est un pourcentage de l'**allocation de la paire** (la part du capital que son
 * `ratio` lui donne), à la taille `size` de la position : une entrée sur signal engage toute
 * l'allocation, un latent sa part. Les rendements sont **additionnés** d'un trade à l'autre — ni
 * levier, ni réinvestissement. Aucun arrondi n'est appliqué : c'est à l'affichage d'arrondir,
 * jamais au calcul (une somme d'arrondis accumule une erreur que rien ne signale).
 *
 * **Les frais sont comptés depuis le 2026-10-09** : mesuré, ils valaient jusqu'à **27 points de
 * rendement sur 302 trades**. Chaque chiffre existe donc en deux versions, `Gross` et `Net`. Depuis
 * 0.38.0, chaque remplissage paie le palier de **son rôle** — maker pour un latent, posé en ALO ;
 * taker pour une entrée ou une sortie au marché, et pour un stop ou un take-profit, qui sont des
 * déclencheurs au marché —, et le frais d'une sortie se compte sur son **prix de sortie**, non plus
 * sur celui de l'entrée.
 *
 * ⚠️ Toujours hors du rapport : le **funding**, le **glissement** (un stop remplit à son prix, ce
 * qui est optimiste précisément là où les stops se déclenchent en cascade), et l'exécution réelle.
 */

export const BACKTEST_FILL_ROLES = ['maker', 'taker'] as const;
/** Qui a apporté la liquidité au remplissage : c'est ce qui décide du palier payé. */
export type BacktestFillRole = (typeof BACKTEST_FILL_ROLES)[number];

export const BACKTEST_ENTRY_KINDS = ['signal', 'latent'] as const;
/** Ce qui a ouvert la position : un signal (au marché, à la clôture) ou un ordre latent rempli. */
export type BacktestEntryKind = (typeof BACKTEST_ENTRY_KINDS)[number];

export const BACKTEST_EXIT_REASONS = ['signal', 'stop-loss', 'take-profit'] as const;
export type BacktestExitReason = (typeof BACKTEST_EXIT_REASONS)[number];

/**
 * **Pourquoi** une position a été ouverte, depuis 0.50.0 (étape 3a de l'historique des trades). Le
 * genre de l'entrée reste dans `entryKind`, qui décide des frais et des comptes ; la cause le précise,
 * et `buildBacktestReport` refuse une position où les deux ne concordent pas.
 *
 * - `signal` : la règle d'entrée de son côté, vraie à la bougie d'entrée, qui est celle de la décision :
 *   ses branches vraies (`trueBranchesOf` : `null` quand la tête de la règle n'est pas un `OR`) ;
 * - `latent` : l'ordre latent rempli, par sa place dans la liste latente de son côté — le n° 1
 *   affiché est l'index 0, comme les journaux du bot. ⚠️ La condition qui l'avait fait poser n'est
 *   pas tracée.
 *
 * **Le rapport ne porte pas la trace** (`RuleTrace`, l'arbre et ses valeurs) : elle pesait de 0,6 à
 * 2,5 Kio par position, pour un écran qui n'en montre que la branche (mesuré le 2026-12-10, +45 % à
 * +95 % sur 1 000 bougies). Un backtest se recalcule : la trace d'un trade se redemande au bot
 * (`POST /analysis/explain`, `TradeExplanation`, depuis 0.52.0).
 */
export type BacktestEntryCause =
  | { kind: 'signal'; branches: number[] | null }
  | { kind: 'latent'; index: number };

export const BACKTEST_EXIT_CAUSES = [
  'exit-rule',
  'entry-no-longer-true',
  'reversal',
  'protection',
] as const;
export type BacktestExitCauseKind = (typeof BACKTEST_EXIT_CAUSES)[number];

/**
 * **Pourquoi** une sortie a eu lieu, depuis 0.50.0. `reason` en reste le genre (`signal`,
 * `stop-loss`, `take-profit`), qui décide des frais et des comptes ; une sortie `signal` avait
 * trois causes que rien ne distinguait.
 *
 * - `exit-rule` : la règle de sortie de son côté est devenue vraie ;
 * - `entry-no-longer-true` : sans règle de sortie, la règle d'entrée a cessé d'être vraie. `ceased`
 *   nomme les conditions vraies à la bougie d'avant qui ne le sont plus (`ceasedConditions`) ;
 * - `reversal` : le côté opposé est entré. Si son côté demandait aussi la sortie, c'est cette demande
 *   qui est rendue : la position serait sortie sans le retournement ;
 * - `protection` : un stop-loss ou un take-profit, par sa place dans la liste `protective` de son côté.
 *
 * ⚠️ **Une sortie peut être décidée avant d'être faite** : `exitBehavior` (`EXIT_ON_PROFIT_ONLY`) retient
 * une sortie à perte jusqu'à ce que le gain redevienne positif. `decidedAt` est l'ouverture de la
 * bougie de la **décision** : quand elle précède `time`, c'est ce qui le dit. Jamais après.
 */
export type BacktestExitCause =
  | { kind: 'exit-rule'; decidedAt: number }
  | { kind: 'entry-no-longer-true'; decidedAt: number; ceased: string[] }
  | { kind: 'reversal'; decidedAt: number }
  | { kind: 'protection'; index: number };

/**
 * Les frais **par côté**, par rôle, en fraction (0,00045 pour 0,045 %).
 *
 * **Requis, et non optionnels avec un défaut.** Un défaut serait un palier supposé, donc un coût
 * inventé — et le palier réel dépend du volume sur 14 jours et du staking HYPE de l'appelant.
 * `HYPERLIQUID_FEES` donne les paliers publiés, `perpFeePerSide` les transforme pour un marché.
 */
export interface BacktestFees {
  maker: number;
  taker: number;
}

/** Une sortie, totale ou partielle, d'une position simulée. */
export interface BacktestExitLeg {
  /** Ouverture de la bougie où la sortie a eu lieu : l'identité d'une bougie, partout dans le rapport. */
  time: number;
  price: number;
  /**
   * Part de la position **d'origine** qui sort ici, dans ]0, 1]. Les parts d'une position
   * refermée font 1 ; tant qu'elles font moins, la position est encore ouverte.
   */
  fraction: number;
  reason: BacktestExitReason;
  /** Pourquoi : voir `BacktestExitCause`. Concorde avec `reason`. */
  cause: BacktestExitCause;
  role: BacktestFillRole;
  /**
   * Tranchée par la **convention**, faute de connaître l'ordre des événements dans la bougie : un
   * stop et un take-profit franchis dans la même bougie, et le stop passe d'abord (Freqtrade,
   * `docs/backtesting.md`, « Assumptions made by backtesting »). Comptée à part dans le rapport,
   * pour qu'aucune décision prise par défaut ne passe pour une mesure.
   */
  decidedByConvention: boolean;
}

/** Une position telle que la simulation l'a tenue : ce que ce module mesure. */
export interface SimulatedPosition {
  side: PositionSide;
  /**
   * Ouverture de la bougie de l'entrée. Une entrée sur signal se fait à sa **clôture** ; un latent
   * est rempli **pendant** elle, et la position a donc vécu le reste de cette bougie.
   */
  entryTime: number;
  entryPrice: number;
  entryKind: BacktestEntryKind;
  /** Pourquoi : voir `BacktestEntryCause`. Concorde avec `entryKind`. */
  entryCause: BacktestEntryCause;
  entryRole: BacktestFillRole;
  /**
   * Part de l'allocation de la paire engagée, dans ]0, 1] : 1 pour une entrée sur signal (le bot
   * engage tout le `ratio`), `sizePercent / 100` pour un latent, ou moins quand les latents
   * servis avant lui ne laissaient pas toute sa part (`LatentOrderEntry.sizePercent`).
   */
  size: number;
  /**
   * Plusieurs latents franchis dans la bougie de l'entrée : un seul est rempli, celui que le prix
   * atteint d'abord selon la convention, les autres étant annulés au passage suivant
   * (`entry-orders-in-position.ts`, dans le bot).
   */
  entryDecidedByConvention: boolean;
  /** Dans l'ordre du temps. Vide pour une position jamais refermée. */
  exits: BacktestExitLeg[];
}

/** Ce que la simulation a compté et que les positions ne disent pas. */
export interface BacktestSimulationNotes {
  /**
   * Positions dont un signal demandait la sortie et que `exitBehavior` a retenues (`EXIT_ON_PROFIT_ONLY`
   * à perte, `NEVER`) — **une fois par position**, dans la fenêtre rapportée. Une sortie retenue est
   * redemandée à chaque bougie tant que le signal la veut : compter les passages gonflerait le chiffre
   * de la durée de la position. Une position qu'on croirait refermée par sa règle de sortie peut l'avoir
   * été bien plus tard, par un stop : ce compte le dit.
   */
  blockedExits: number;
}

export interface BacktestReportInput {
  fees: BacktestFees;
  /** Les positions de la simulation, amorçage compris : seules celles ouvertes dès `from` sont des trades. */
  positions: readonly SimulatedPosition[];
  /** Les bougies de calcul, amorçage compris. Seules celles dès `from` entrent dans le rapport. */
  candles: readonly AnalysisCandle[];
  /**
   * Début (ms, inclus) de la fenêtre **mesurée** : `requestedFrom`, ou plus tard quand la série ne remonte
   * pas assez loin (voir `BacktestLateStart`). La simulation reçoit la même date.
   *
   * Un trade compte s'il est **ouvert** dans la fenêtre ; une position ouverte
   * avant et encore ouverte à `from` est signalée à part (`carriedIn`).
   */
  from: number;
  /** Début (ms) de la fenêtre **demandée**, celle que l'écran affiche. */
  requestedFrom: number;
  /**
   * Les bougies dont les règles ont besoin avant de pouvoir être évaluées. Le rapport ne calcule rien
   * avec : il le redit quand il commence trop tard.
   */
  warmupCandles: number;
  simulation: BacktestSimulationNotes;
  /**
   * Ce que la simulation a rencontré d'anormal (`PROTECTION_UNAVAILABLE`, `LATENT_REFUSED`,
   * `ANCHOR_FALLBACK`) : rendu tel quel, suivi de ce que le rapport y ajoute.
   */
  anomalies?: readonly BacktestAnomaly[];
}

export interface BacktestTrade {
  side: PositionSide;
  entryTime: number;
  entryPrice: number;
  entryKind: BacktestEntryKind;
  entryCause: BacktestEntryCause;
  entryRole: BacktestFillRole;
  /** Part de l'allocation engagée, dans ]0, 1]. */
  size: number;
  /** Les sorties, partielles comprises, dans l'ordre du temps ; leurs parts font 1. */
  exits: BacktestExitLeg[];
  /** La dernière sortie. */
  exitTime: number;
  /** Prix moyen des sorties, pondéré par leurs parts : pour l'affichage, aucun chiffre n'en part. */
  exitPrice: number;
  /** Positif = gain, en % de l'allocation. Frais exclus. */
  grossReturnPercent: number;
  /**
   * Positif = gain, en % de l'allocation, **frais de chaque remplissage déduits**.
   *
   * ⚠️ Renommé depuis `returnPercent` le 2026-10-09, et c'est délibéré :
   * garder le nom en changeant son sens aurait déplacé chaque chiffre de chaque
   * consommateur sans qu'un compilateur n'en dise rien.
   */
  netReturnPercent: number;
  /** L'entrée ou une sortie a été tranchée par la convention (voir `BacktestExitLeg`). */
  decidedByConvention: boolean;
}

/** Position ouverte dans la fenêtre et jamais refermée, valorisée à la dernière clôture. */
export interface BacktestOpenPosition {
  side: PositionSide;
  entryTime: number;
  entryPrice: number;
  entryKind: BacktestEntryKind;
  entryCause: BacktestEntryCause;
  size: number;
  /** Les sorties partielles déjà faites, un premier take-profit par exemple. */
  exits: BacktestExitLeg[];
  /** Part de la position d'origine encore tenue, dans ]0, 1]. */
  remaining: number;
  /** `null` si aucune bougie de la fenêtre ne permet de la valoriser. */
  markTime: number | null;
  markPrice: number | null;
  /** La position entière : ses sorties partielles, plus le reste à la dernière clôture. */
  unrealizedGrossPercent: number | null;
  /**
   * Frais de l'entrée et des sorties partielles déduits ; la sortie du reste n'est pas encore
   * payée. La compter surévaluerait le coût d'une position qu'on n'a pas refermée.
   */
  unrealizedNetPercent: number | null;
}

/**
 * Position ouverte **avant** la fenêtre et encore ouverte à son début. Elle
 * n'entre dans aucun chiffre : son entrée n'est pas visible, et la compter
 * attribuerait à la fenêtre une performance commencée ailleurs.
 */
export interface BacktestCarriedPosition {
  side: PositionSide;
  entryTime: number;
  entryPrice: number;
  /** La dernière sortie, `null` tant qu'elle n'est pas refermée. */
  exitTime: number | null;
  /** Prix moyen des sorties faites, `null` sans aucune sortie. */
  exitPrice: number | null;
}

export interface BacktestDrawdown {
  /**
   * Plus forte baisse depuis un sommet, **en pourcentage de ce sommet** (0 à
   * 100) — la définition standard d'un drawdown maximal.
   *
   * ⚠️ **Corrigé le 2026-10-08, et les valeurs changent.** Ce champ rendait
   * `sommet − valeur` sur une courbe de points cumulés : il manquait le
   * dénominateur, si bien qu'il décrivait le recul du pnl rapporté au capital
   * **initial** et non au sommet. L'écart n'est pas cosmétique — mesuré sur six
   * ans de BTC, un achat-conservation donnait « 562 » là où son drawdown réel
   * est de **76,67 %**. Et l'app l'affichait via `formatPercent`.
   *
   * La documentation Hyperliquid décrit sa page portefeuille comme
   * `max over end > start de (pnl(end) − pnl(start)) / account_value(start)`, en
   * précisant que ce n'est **pas** le drawdown absolu divisé par une valeur de
   * compte. Cette formule se réduit à celle employée ici : `(x − b) / (C + x)`
   * est croissante en `x`, donc le pire intervalle part toujours du sommet
   * courant, et son dénominateur est la valeur de compte à ce sommet.
   *
   * `100` signifie **capital épuisé** : la courbe a atteint zéro, et la suite ne
   * décrit plus rien d'atteignable.
   */
  depthPercent: number;
  /**
   * Bougie du sommet dont part la pire baisse, ou `null` quand ce sommet est le
   * **début de la fenêtre** : depuis la version 0.30.0 le sommet est planché au
   * capital intact (voir `measureDrawdowns`), et une courbe qui n'y est jamais
   * remontée n'a donc aucune bougie à ce niveau.
   *
   * ⚠️ `null` ne veut donc **pas** dire « aucune baisse », et accompagne
   * couramment un `depthPercent` non nul : toute position ouverte sur la
   * première bougie met la courbe sous le capital intact avant qu'aucun point
   * ne l'ait valu. Le champ qui répond « y a-t-il eu une baisse » est
   * `troughTime` ; un appelant qui **affiche** cette borne substitue
   * `BacktestReport.from` au `null`, sinon un formateur de date la daterait de
   * 1970.
   *
   * Cette lecture a changé deux fois, et un code écrit entre-temps peut porter
   * l'autre : « début de la fenêtre » avant le 2026-10-08, « aucune baisse »
   * jusqu'à la version 0.30.0, de nouveau « début de la fenêtre » depuis.
   */
  peakTime: number | null;
  /** Bougie du creux ; `null` quand la courbe ne baisse jamais. */
  troughTime: number | null;
}

/**
 * Où la courbe en est **à son dernier point**, par rapport à son sommet.
 *
 * Une autre question que le drawdown maximal, et Freqtrade la pose à part
 * (« Current drawdown ») : un creux de 25 % refermé il y a six mois ne demande
 * pas la même décision que le même creux, toujours ouvert. Le maximum seul ne
 * permet pas de les distinguer — il vaut 25 % dans les deux cas.
 *
 * Pas de `troughTime` ici : le point de mesure est la fin de la fenêtre, et
 * l'appeler « creux » prétendrait que la courbe y a touché son plus bas.
 */
export interface BacktestCurrentDrawdown {
  /** `0` quand le dernier point **est** le sommet. */
  depthPercent: number;
  /**
   * Bougie du sommet sous lequel la courbe se trouve encore ; `null` quand ce
   * sommet est le début de la fenêtre, comme pour `BacktestDrawdown.peakTime`.
   * Sans recul (`depthPercent` nul), c'est le dernier point lui-même.
   */
  peakTime: number | null;
}

export interface BacktestDrawdowns {
  max: BacktestDrawdown;
  current: BacktestCurrentDrawdown;
}

/**
 * L'achat-conservation sur la **même fenêtre** : acheté à la première clôture,
 * conservé jusqu'à la dernière.
 *
 * « Ne rien faire » est la référence à battre. Une stratégie qui rend moins que
 * le cours qu'elle suit n'a pas de raison d'exister, et un rendement positif
 * affiché seul se lit comme un succès — c'est la raison d'être de ce bloc.
 *
 * Les mêmes trois drawdowns que la stratégie, calculés par les mêmes fonctions :
 * comparer deux rendements sans comparer deux risques flatte celui qui en a pris
 * le plus.
 *
 * ⚠️ **Brut de frais, délibérément.** Un hold paie bien un aller-retour, mais ni
 * TradingView ni Freqtrade ne déduisent quoi que ce soit de leur référence
 * (« Buy & hold return », `market_change`), et l'écart va dans le sens prudent :
 * il **avantage la référence**, donc désavantage la stratégie. Au palier de base,
 * l'aller-retour qu'on lui épargne vaut 0,09 point. L'écran le dit.
 */
export interface BacktestHold {
  /** Rendement en points de pourcentage, de la première à la dernière clôture. */
  returnPercent: number;
  maxDrawdown: BacktestDrawdown;
  currentDrawdown: BacktestCurrentDrawdown;
  /**
   * ⚠️ La bougie d'achat est exclue de la mesure adverse, comme la bougie
   * d'entrée d'une position : le plus bas qui précède l'achat appartient à un
   * capital qui n'était pas encore exposé.
   */
  maxDrawdownIntrabar: BacktestDrawdown;
}

export interface BacktestStats {
  /** Trades refermés, ouverts dans la fenêtre. */
  trades: number;
  /** Ceux de ces trades qu'un ordre latent a ouverts ; les autres l'ont été sur signal. */
  latentEntries: number;
  /**
   * Les sorties de ces trades, par raison. Une sortie **partielle** compte : un trade refermé par
   * un premier take-profit puis par son stop compte une fois dans chacune.
   */
  exitsByReason: Record<BacktestExitReason, number>;
  /** Ceux de ces trades dont l'entrée ou une sortie a été tranchée par la convention. */
  decidedByConvention: number;
  wins: number;
  losses: number;
  /** Trades à rendement exactement nul : ni gain ni perte. */
  breakeven: number;
  /**
   * `null` sans trade : un taux de réussite n'a pas de sens sur zéro trade.
   *
   * ⚠️ Compté **net**, et l'écart n'est pas théorique : un trade à +0,02 % brut
   * est une perte en taker. Un taux de réussite brut flatterait exactement les
   * trades que les frais emportent.
   */
  winRatePercent: number | null;
  /**
   * Gain moyen rapporté à la perte moyenne, **frais déduits** — `null` quand un
   * des deux côtés est vide.
   *
   * Le taux de réussite seul ne décide pas : un suiveur de tendance gagne
   * typiquement 35 à 40 % du temps avec un gros rapport, et une configuration
   * qui gagne 60 % avec un petit rapport est probablement autre chose, et de
   * plus fragile. C'est pour ça que la doctrine du bot exige les deux
   * (`nest-trading-bot/CLAUDE.md`, « Ce qu'un backtest doit rapporter »).
   */
  payoffRatio: number | null;
  realizedGrossPercent: number;
  realizedNetPercent: number;
  /** Positions encore ouvertes en fin de fenêtre, à la dernière clôture. */
  unrealizedGrossPercent: number;
  unrealizedNetPercent: number;
  /** Sur la courbe à chaque bougie, pertes latentes comprises. */
  maxDrawdown: BacktestDrawdown;
  /**
   * Le recul où la courbe se trouve **encore**, à sa dernière bougie.
   *
   * Il peut égaler `maxDrawdown` — c'est même le cas quand le pire creux est le
   * dernier point, donc quand la stratégie est au plus mal au moment où on la
   * regarde. Sans ce champ, cet état-là est indiscernable d'un creux refermé
   * depuis longtemps.
   */
  currentDrawdown: BacktestCurrentDrawdown;
  /**
   * Le même drawdown maximal, mesuré au **pire instant** de chaque bougie : le
   * plus bas pour un long, le plus haut pour un short.
   *
   * TradingView publie les deux côte à côte, et pour une raison qui vaut ici :
   * un creux traversé puis refermé à l'intérieur d'une bougie est invisible sur
   * les clôtures, alors que le compte y est bien passé. Mesuré sur nos cinq jeux
   * de données le 2026-10-13, l'écart allait de 0,76 à 2,79 points sur
   * l'achat-conservation, toujours dans le même sens.
   *
   * Le sommet, lui, se lit sur les **clôtures** (voir `adverseDrawdown`), et
   * c'est ce qui rend ce chiffre comparable au précédent : à sommet égal et
   * creux plus bas, il ne peut pas être moins profond. La version 0.31.0 lisait
   * les deux sur la courbe adverse et affichait l'inverse une fois sur deux.
   *
   * ⚠️ **C'est une borne inférieure, pas la vérité.** Un vrai sommet
   * intra-bougie — le plus haut de la bougie — creuserait davantage, mais
   * apparier un plus haut et un plus bas à l'intérieur d'une même bougie
   * supposerait un ordre que l'OHLC ne donne pas. Le vrai creux peut donc être
   * plus profond encore ; jamais moins.
   *
   * Pas d'équivalent courant : `currentDrawdown` dit où le compte **est**, à la
   * dernière clôture, et un « où il est au pire instant » ne désignerait aucun
   * moment présent.
   */
  maxDrawdownIntrabar: BacktestDrawdown;
}

/**
 * Le bilan des trades d'un côté qui sont entrés **pour la même cause**, depuis 0.51.0 (étape 3b-1 de
 * l'historique des trades) : la même combinaison de branches d'une règle d'entrée, ou le même latent.
 *
 * **Une combinaison, pas une branche.** Un trade entré par les branches 1 et 3 à la fois forme son
 * propre groupe, `[0, 2]`, au lieu d'être crédité à chacune : les groupes d'un côté se partagent ainsi
 * ses trades sans en compter un deux fois, et leurs sommes refont les chiffres du côté. C'est ce que
 * donne Freqtrade : son exemple concatène les `enter_tag` des signaux vrais à la même bougie (« so all
 * signals are kept », `docs/strategy-advanced.md`, « Enter Tag »), et son rapport groupe par tag
 * (`docs/backtesting.md`, « Enter tag stats table », gains, nuls, pertes et taux de réussite). Lus en
 * brut le 2026-12-10. Chez lui la concaténation est un choix de l'auteur de la stratégie ; ici,
 * `trueBranchesOf` la fait toujours.
 *
 * Seuls les trades **refermés** y entrent, comme dans `BacktestStats.trades` : un rendement latent
 * n'est encore ni un gain ni une perte.
 *
 * ⚠️ Un groupe de quelques trades ne mesure rien : le taux de réussite d'une branche entrée 4 fois
 * est du bruit. Le nombre de trades est donné pour que l'écran le dise, pas pour être caché.
 */
export interface BacktestEntryGroup {
  side: PositionSide;
  /** La cause commune : une `BacktestEntryCause`, branches comprises (`null` sans `OR` en tête). */
  entry: BacktestEntryCause;
  trades: number;
  wins: number;
  losses: number;
  breakeven: number;
  /** Compté net, comme `BacktestStats.winRatePercent`. Jamais `null` : un groupe a au moins un trade. */
  winRatePercent: number;
  /** La somme des rendements nets de ces trades, comme `BacktestStats.realizedNetPercent`. */
  realizedNetPercent: number;
}

/**
 * Performance cumulée à la clôture d'une bougie : réalisé + latent, **nette**.
 *
 * Nette et non brute, parce que c'est cette courbe qui porte le drawdown : un
 * drawdown brut décrirait un creux que le compte n'a pas traversé.
 */
export interface BacktestEquityPoint {
  time: number;
  long: number;
  short: number;
  /**
   * Toujours défini depuis 0.38.0 : une seule position à la fois, comme le bot. Il valait `null`
   * quand le rejeu côté par côté faisait chevaucher un long et un short.
   */
  total: number;
  /**
   * L'achat-conservation au même instant, dans la **même unité** : un écran qui
   * trace les deux courbes n'a donc rien à convertir, ni à recalculer.
   */
  hold: number;
}

/**
 * Les trois premiers codes sont trouvés par le rapport dans les positions qu'il reçoit ; les trois
 * derniers lui sont transmis par la simulation (`BacktestReportInput.anomalies`).
 *
 * - `INVALID_POSITION` : une position malformée, **écartée** ;
 * - `OVERLAPPING_POSITION` : une position ouverte avant que la précédente soit refermée, **écartée**
 *   (le bot n'en tient qu'une par paire : en additionner deux décrirait un résultat impossible) ;
 * - `FILL_WITHOUT_CANDLE` : un remplissage daté hors des bougies, gardé mais signalé — positions et
 *   bougies ne partagent peut-être pas la même unité de temps ;
 * - `PROTECTION_UNAVAILABLE` : une protection que la simulation n'a pas pu calculer (une ancre
 *   encore indéfinie, un contexte d'entrée manquant) : la position y est restée nue, comme elle le
 *   serait en réel ;
 * - `LATENT_REFUSED` : un latent qu'Hyperliquid refuserait à la pose (un ALO qui croiserait le
 *   marché), donc jamais au carnet ;
 * - `ANCHOR_FALLBACK` : une ancre d'expression sans valeur, remplacée par le prix d'entrée, comme le
 *   bot le fait en réel (`resolveAnchorPrice`) — l'ordre a été posé, mais pas là où la stratégie
 *   le demandait.
 *
 * ⚠️ Remplacés en 0.38.0 : `INVALID_SIGNAL`, `ENTER_WHILE_OPEN`, `EXIT_WITHOUT_ENTRY` et
 * `SIGNAL_WITHOUT_CANDLE` décrivaient le rejeu d'une timeline, que ce module ne fait plus.
 */
export const BACKTEST_ANOMALY_CODES = [
  'INVALID_POSITION',
  'OVERLAPPING_POSITION',
  'FILL_WITHOUT_CANDLE',
  'PROTECTION_UNAVAILABLE',
  'LATENT_REFUSED',
  'ANCHOR_FALLBACK',
] as const;
export type BacktestAnomalyCode = (typeof BACKTEST_ANOMALY_CODES)[number];

/**
 * Ce que les positions ou la simulation contiennent d'incohérent. Le rapport ne corrige rien en
 * silence : une position inexploitable est écartée **et** listée ici.
 */
export interface BacktestAnomaly {
  code: BacktestAnomalyCode;
  time: number | null;
  side: PositionSide | null;
  message: string;
}

/**
 * Pourquoi la mesure commence plus tard que demandé : la série ne remonte pas jusqu'à la date voulue,
 * amorçage compris. Hyperliquid ne garde que les 5 000 dernières bougies d'un intervalle, et un marché
 * récent en a moins encore : la cause n'est pas dite ici, seulement les faits.
 *
 * Le début **avance** à `firstCandle` plus l'amorçage, comme chez Freqtrade (`adjust_start_if_necessary`,
 * `freqtrade/configuration/timerange.py`, lu en brut le 2026-12-31) : partir de la première bougie ferait
 * courir l'achat-conservation seul, le temps que les règles aient de quoi s'évaluer.
 */
export interface BacktestLateStart {
  requestedFrom: number;
  /** Ouverture de la première bougie de la série ; `null` si elle est vide. */
  firstCandle: number | null;
  warmupCandles: number;
}

export interface BacktestReport {
  /**
   * Ouverture de la première bougie **mesurée** ; `null` si la fenêtre est vide.
   *
   * Lu sur les bougies depuis 0.62.0, comme `to`. Jusque-là le rapport répétait la date demandée, même
   * sans bougie pour la couvrir : mesuré le 2026-12-31 sur 3 mois en 15 minutes, il annonçait le 2 octobre
   * pour des bougies qui commençaient le 9 novembre.
   */
  from: number | null;
  /** Temps d'ouverture de la dernière bougie de la fenêtre ; `null` si la fenêtre est vide. */
  to: number | null;
  /** `null` quand la mesure couvre la fenêtre demandée. */
  lateStart: BacktestLateStart | null;
  /**
   * Les paliers appliqués, **renvoyés tels qu'ils ont été reçus**.
   *
   * Un rapport qui annonce des chiffres nets sans dire de quoi oblige son
   * lecteur à le deviner — et le mobile ne peut pas : le palier est choisi par
   * le bot. S'il importait `HYPERLIQUID_FEES` pour le nommer, il en ferait une
   * **seconde source de vérité**, qui divergerait en silence le jour où le bot
   * passerait au palier réel de l'utilisateur (volume sur 14 jours, staking
   * HYPE). Le rapport se décrit donc lui-même.
   *
   * ⚠️ C'est un écho, pas une mesure : il dit l'hypothèse sous laquelle les
   * chiffres ont été produits, pas ce qu'un remplissage aurait réellement
   * coûté. Le funding et le glissement restent hors du rapport.
   *
   * Remplace `feePerSide` (0.38.0) : un latent remplit en maker, le reste en taker.
   */
  fees: BacktestFees;
  simulation: BacktestSimulationNotes;
  long: BacktestStats;
  short: BacktestStats;
  /** Toujours défini depuis 0.38.0 : une seule position à la fois (voir `BacktestEquityPoint.total`). */
  total: BacktestStats;
  /** `null` quand la fenêtre n'a aucune bougie : il n'y a alors rien à acheter. */
  hold: BacktestHold | null;
  /**
   * Part des bougies de la fenêtre où une position est ouverte à la clôture, de 0 à 100.
   *
   * Une stratégie à plat 70 % du temps qui égale l'achat-conservation ne lui est
   * pas équivalente — elle est bien meilleure en risque, et c'est invisible sans
   * ce chiffre.
   *
   * ⚠️ Les positions **héritées** comptent, alors qu'elles n'entrent dans aucun
   * autre chiffre du rapport : ce qui se mesure ici est du temps exposé, et une
   * position ouverte avant la fenêtre occupe le compte exactement comme une autre.
   *
   * ⚠️ Du temps, pas une taille : une position à 25 % de l'allocation compte comme une position
   * entière.
   */
  exposurePercent: number;
  trades: BacktestTrade[];
  /**
   * Les trades refermés, groupés par côté et par cause d'entrée (voir `BacktestEntryGroup`) : LONG
   * puis SHORT ; dans un côté, les signaux avant les latents, les combinaisons de branches dans
   * l'ordre (`null` d'abord, puis `[]`, `[0]`, `[0, 2]`, `[1]`…) et les latents par numéro.
   */
  byEntryCause: BacktestEntryGroup[];
  openPositions: BacktestOpenPosition[];
  carriedIn: BacktestCarriedPosition[];
  equity: BacktestEquityPoint[];
  anomalies: BacktestAnomaly[];
}

/**
 * Paliers perpétuels publiés par Hyperliquid, relevés sur la documentation
 * officielle le 2026-10-07. Par côté.
 *
 * ⚠️ Ce sont les paliers de **base** du dex principal. Ils ne tiennent compte
 * ni du volume sur 14 jours, ni du staking HYPE, ni du barème propre à un
 * marché HIP-3. Un appelant qui connaît mieux son palier passe le sien.
 *
 * ⚠️ **Sur un marché HIP-3, l'écart n'est pas un petit supplément, et il ne va
 * pas toujours dans le même sens.** La formule officielle multiplie le taux par
 * `deployerFeeScale × 2` (quand l'échelle vaut au moins 1) puis par `0,1` si le
 * marché est en growth mode. Mesuré le 2026-10-11 sur les 134 marchés du dex
 * `xyz` : `deployerFeeScale` vaut `'1.0'` partout, et `growthMode` est actif
 * sur 109 des 114 marchés vivants. Ces paliers y **surestiment donc le coût
 * d'un facteur 5**, et le sous-estiment d'un facteur 2 sur les 5 autres.
 * Les appliquer tels quels à un `xyz:` ne donne pas un net prudent : il donne
 * un net faux, dans un sens qu'on ne peut pas deviner sans lire le marché.
 */
export const HYPERLIQUID_FEES = {
  /** Palier de base, preneur de liquidité. */
  taker: 0.00045,
  /** Palier de base, apporteur de liquidité. */
  maker: 0.00015,
  /** Pour isoler ce que les frais coûtent. */
  none: 0,
} as const;

/**
 * Ce qui transforme un palier publié en taux réellement facturé sur un marché.
 *
 * Les deux premiers champs sont servis tels quels par `perp-markets`
 * (`deployerFeeScale` est une chaîne décimale côté API — c'est à l'appelant de
 * la convertir, en refusant ce qui n'est pas un nombre plutôt qu'en laissant
 * `Number('')` rendre `0`).
 */
export interface PerpFeeInput {
  /** Palier publié, par côté, en fraction. Positif. */
  baseRatePerSide: number;
  /**
   * `deployerFeeScale` du marché. Absent sur le dex principal — et c'est bien
   * une absence, pas un zéro : une échelle de `0` est un déployeur qui ne
   * prend rien, ce qui n'est pas la même chose que « pas de déployeur ».
   */
  deployerFeeScale?: number | null;
  /** `growthMode` actif sur ce marché. */
  growthMode?: boolean;
  /** `activeReferralDiscount` du point de terminaison `userFees`, entre 0 et 1. */
  referralDiscount?: number;
}

/**
 * Le taux par côté réellement facturé sur un **perp**, d'après la formule
 * publiée par Hyperliquid (« Fee formula for developers », page Fees, relevée
 * le 2026-10-11).
 *
 * Pourquoi cette fonction existe : `HYPERLIQUID_FEES` seul a produit un
 * mensonge durable. Le harnais appliquait le palier du dex principal à
 * `xyz:BRENTOIL` et annonçait que le net était « optimiste », alors qu'il était
 * **cinq fois trop pessimiste**. Des constantes séparées de la transformation
 * qui les rend utilisables, c'est une invitation à les employer crues.
 *
 * La transcription, champ par champ :
 *
 * ```
 * scaleIfHip3 = deployerFeeScale < 1 ? deployerFeeScale + 1 : deployerFeeScale * 2
 * ```
 *
 * Ce n'est pas arbitraire, et le reste de la page le recoupe : le déployeur
 * prend `deployerFeeScale` fois le barème de base, et « if the share is above
 * 100 %, the protocol fee is also increased to be equal to the deployer fee ».
 * À `0,5` : le déployeur prend 0,5×, le protocole 1× → 1,5× au total. À `1,0` :
 * 1× et 1× → 2×. Les deux branches disent la même chose.
 *
 * ⚠️ **Ce qui n'est pas transcrit, et pourquoi :**
 *
 * - `scaleIfStablePair` est propre au **spot**, que ce dépôt ne simule pas ;
 * - la branche `isAlignedQuoteToken` est omise parce qu'aucune donnée des trois
 *   dépôts ne permet de savoir si un marché y a droit. L'ajouter avec un
 *   défaut à `false` donnerait une apparence de complétude à une entrée que
 *   personne ne peut renseigner.
 *
 *   ⚠️ **Ce n'est pas une branche théorique, et elle ne vaut pas −20 %.** Le
 *   facteur brut est bien `× 0,8`, mais la formule le mélange à la part du
 *   déployeur : `(1 − deployerShare) × 0,8 + deployerShare`. Donc −20 % sur le
 *   dex principal (`deployerShare` nul), mais **−10 %** sur un marché HIP-3 à
 *   `deployerFeeScale` 1,0, où `deployerShare` vaut 0,5. Mesuré le 2026-10-12
 *   sur de vrais remplissages : le taker du dex `vntl` porte ce ×0,9, le maker
 *   non — ce qui recoupe « 20 % lower taker fees, 50 % better maker
 *   **rebates** », un maker positif n'étant pas un rebate. Voir
 *   `nest-trading-bot/docs/known-gaps.md`, point 11 ;
 * - la branche **rebate** du maker (`makerPercentage <= 0`) ne l'est pas non
 *   plus. Pour un taux maker **positif**, la page applique exactement la même
 *   chaîne que pour le taker — `scaleIfHip3 × growthModeScale ×
 *   (1 − referralDiscount)` — donc cette fonction vaut pour les deux. Elle
 *   cesse de valoir dès que le taux passe sous zéro, et c'est pour ça qu'elle
 *   le refuse.
 */
export function perpFeePerSide({
  baseRatePerSide,
  deployerFeeScale,
  growthMode = false,
  referralDiscount = 0,
}: PerpFeeInput): number {
  if (!Number.isFinite(baseRatePerSide) || baseRatePerSide < 0) {
    throw new Error(
      `perpFeePerSide: "baseRatePerSide" must be a finite fraction of at least 0, got ${baseRatePerSide}.`,
    );
  }
  if (deployerFeeScale != null && (!Number.isFinite(deployerFeeScale) || deployerFeeScale < 0)) {
    throw new Error(
      `perpFeePerSide: "deployerFeeScale" must be a finite number of at least 0, got ${deployerFeeScale}.`,
    );
  }
  if (!Number.isFinite(referralDiscount) || referralDiscount < 0 || referralDiscount > 1) {
    throw new Error(
      `perpFeePerSide: "referralDiscount" must be between 0 and 1, got ${referralDiscount}.`,
    );
  }

  const scaleIfHip3 =
    deployerFeeScale == null
      ? 1
      : deployerFeeScale < 1
        ? deployerFeeScale + 1
        : deployerFeeScale * 2;
  const growthModeScale = growthMode ? 0.1 : 1;

  return baseRatePerSide * scaleIfHip3 * growthModeScale * (1 - referralDiscount);
}

export function returnPercent(side: PositionSide, entryPrice: number, exitPrice: number): number {
  const delta = side === 'LONG' ? exitPrice - entryPrice : entryPrice - exitPrice;
  return (delta / entryPrice) * 100;
}

/**
 * Mesure les positions d'une simulation.
 *
 * Rien n'est corrigé en silence : une position malformée, ou ouverte par-dessus la précédente, est
 * écartée **et** listée dans `anomalies` ; un paramètre d'appel invalide lève une erreur, parce
 * qu'il fausserait chaque chiffre à la fois.
 */
export function buildBacktestReport({
  fees,
  positions,
  candles,
  from,
  requestedFrom,
  warmupCandles,
  simulation,
  anomalies: reported = [],
}: BacktestReportInput): BacktestReport {
  if (!Number.isFinite(from)) {
    throw new Error(`buildBacktestReport: "from" must be a finite timestamp, got ${from}.`);
  }
  // Mesurer plus tôt que demandé compterait des trades que l'écran ne montre pas.
  if (!Number.isFinite(requestedFrom) || requestedFrom > from) {
    throw new Error(
      `buildBacktestReport: "requestedFrom" must be a finite timestamp, at most "from" (${from}), got ${requestedFrom}.`,
    );
  }
  if (!Number.isInteger(warmupCandles) || warmupCandles < 0) {
    throw new Error(`buildBacktestReport: "warmupCandles" must be a count, got ${warmupCandles}.`);
  }
  /**
   * Un frais négatif gonflerait chaque rendement sans que rien ne le dise.
   *
   * Hyperliquid publie bien des **rebates** maker, jusqu'à −0,003 % pour un gros apporteur de
   * liquidité (page des frais, relevé le 2026-10-11), et depuis 0.38.0 le simulateur remplit des
   * latents en maker : un frais maker négatif aurait donc un sens. Il reste refusé parce qu'aucun
   * producteur ne sait le calculer — `perpFeePerSide` refuse la branche rebate de la formule
   * publiée. L'accepter ici créditerait une rémunération que personne n'a établie.
   */
  for (const role of BACKTEST_FILL_ROLES) {
    const rate = fees?.[role];
    if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) {
      throw new Error(
        `buildBacktestReport: "fees.${role}" must be a finite fraction of at least 0, got ${String(rate)}.`,
      );
    }
  }
  if (!Number.isInteger(simulation?.blockedExits) || simulation.blockedExits < 0) {
    throw new Error(
      `buildBacktestReport: "simulation.blockedExits" must be a count, got ${String(simulation?.blockedExits)}.`,
    );
  }

  const anomalies: BacktestAnomaly[] = [...reported];
  const orderedCandles = [...candles].sort((a, b) => a.time - b.time);
  const candleTimes = new Set(orderedCandles.map((candle) => candle.time));
  const windowCandles = orderedCandles.filter((candle) => candle.time >= from);
  const lastCandle = windowCandles.at(-1) ?? null;

  const held = acceptPositions(positions, candleTimes, anomalies);
  const inWindow = held.filter((p) => p.entryTime >= from);

  const trades: BacktestTrade[] = inWindow.filter(isClosed).map((p) => {
    const closed = valueAfterExits(p, fees);
    const exitFraction = sumFractions(p.exits);
    return {
      side: p.side,
      entryTime: p.entryTime,
      entryPrice: p.entryPrice,
      entryKind: p.entryKind,
      entryCause: p.entryCause,
      entryRole: p.entryRole,
      size: p.size,
      exits: p.exits.map((leg) => ({ ...leg })),
      exitTime: p.exits.at(-1)!.time,
      exitPrice: p.exits.reduce((sum, leg) => sum + leg.fraction * leg.price, 0) / exitFraction,
      grossReturnPercent: closed.gross,
      netReturnPercent: closed.net,
      decidedByConvention: isDecidedByConvention(p),
    };
  });

  const openPositions: BacktestOpenPosition[] = inWindow
    .filter((p) => !isClosed(p))
    .map((p) => {
      const markable = lastCandle !== null && lastCandle.time >= p.entryTime;
      const value = markable ? valueAtClose(p, lastCandle, fees) : null;
      return {
        side: p.side,
        entryTime: p.entryTime,
        entryPrice: p.entryPrice,
        entryKind: p.entryKind,
        entryCause: p.entryCause,
        size: p.size,
        exits: p.exits.map((leg) => ({ ...leg })),
        remaining: remainingFraction(p.exits),
        markTime: markable ? lastCandle.time : null,
        markPrice: markable ? lastCandle.close : null,
        unrealizedGrossPercent: value?.gross ?? null,
        unrealizedNetPercent: value?.net ?? null,
      };
    });

  const carriedIn: BacktestCarriedPosition[] = held
    .filter((p) => p.entryTime < from && (!isClosed(p) || p.exits.at(-1)!.time >= from))
    .map((p) => ({
      side: p.side,
      entryTime: p.entryTime,
      entryPrice: p.entryPrice,
      exitTime: isClosed(p) ? p.exits.at(-1)!.time : null,
      exitPrice:
        p.exits.length === 0
          ? null
          : p.exits.reduce((sum, leg) => sum + leg.fraction * leg.price, 0) / sumFractions(p.exits),
    }));

  const holdPoints = holdEquityPoints(windowCandles.map((candle) => candle.close));

  const sideValue = (
    side: PositionSide,
    candle: AnalysisCandle,
    valueOf: (p: SimulatedPosition, candle: AnalysisCandle) => number,
  ) =>
    inWindow
      .filter((p) => p.side === side && p.entryTime <= candle.time)
      .reduce((sum, p) => sum + valueOf(p, candle), 0);

  const equity: BacktestEquityPoint[] = windowCandles.map((candle, index) => {
    const long = sideValue('LONG', candle, (p, c) => valueAtClose(p, c, fees).net);
    const short = sideValue('SHORT', candle, (p, c) => valueAtClose(p, c, fees).net);
    return { time: candle.time, long, short, total: long + short, hold: holdPoints[index]! };
  });

  /**
   * La même courbe, mais au **pire instant** de chaque bougie (voir `adverseValueDuring`). C'est
   * elle qui porte le drawdown intra-bougie, celui que TradingView publie à côté du close-to-close.
   *
   * `Math.min` avec la courbe de clôture parce que la bougie d'une **sortie** y échappe autrement :
   * la valeur adverse y compte la part sortante sans son frais de sortie, et pourrait dépasser la
   * clôture d'un cheveu. Une courbe « au pire » qui passerait au-dessus de l'autre ne serait plus
   * le pire de rien.
   */
  const adverse: BacktestEquityPoint[] = windowCandles.map((candle, index) => {
    const closed = equity[index]!;
    const long = Math.min(
      closed.long,
      sideValue('LONG', candle, (p, c) => adverseValueDuring(p, c, fees)),
    );
    const short = Math.min(
      closed.short,
      sideValue('SHORT', candle, (p, c) => adverseValueDuring(p, c, fees)),
    );
    return { time: candle.time, long, short, total: long + short, hold: holdPoints[index]! };
  });

  const statsFor = (side: PositionSide | null): BacktestStats => {
    const sideTrades = trades.filter((t) => side === null || t.side === side);
    const sideOpen = openPositions.filter((p) => side === null || p.side === side);
    const valueOf = (point: BacktestEquityPoint) =>
      side === 'LONG' ? point.long : side === 'SHORT' ? point.short : point.total;
    const curve = equity.map((point) => ({ time: point.time, value: valueOf(point) }));
    // Les deux courbes appariées bougie par bougie : `adverseDrawdown` lit le
    // sommet à la clôture et le creux au pire instant, et deux tableaux séparés
    // finiraient par se désaligner.
    const adverseCurve: AdversePoint[] = equity.map((point, index) => ({
      time: point.time,
      value: valueOf(point),
      worst: valueOf(adverse[index]!),
    }));
    return summarize(sideTrades, sideOpen, curve, adverseCurve);
  };

  return {
    from: windowCandles[0]?.time ?? null,
    to: lastCandle?.time ?? null,
    lateStart:
      from > requestedFrom
        ? { requestedFrom, firstCandle: orderedCandles[0]?.time ?? null, warmupCandles }
        : null,
    fees: { maker: fees.maker, taker: fees.taker },
    simulation: { blockedExits: simulation.blockedExits },
    long: statsFor('LONG'),
    short: statsFor('SHORT'),
    total: statsFor(null),
    hold: holdOf(windowCandles, holdPoints),
    exposurePercent: exposureOf(held, windowCandles),
    trades,
    byEntryCause: entryGroupsOf(trades),
    openPositions,
    carriedIn,
    equity,
    anomalies,
  };
}

/**
 * Les trades groupés par côté et par cause d'entrée, dans l'ordre que `BacktestReport.byEntryCause`
 * promet. La clé compare les branches telles quelles : `acceptPositions` a déjà refusé une liste qui
 * ne serait pas strictement croissante, sans quoi `[2, 0]` et `[0, 2]` feraient deux groupes.
 */
function entryGroupsOf(trades: readonly BacktestTrade[]): BacktestEntryGroup[] {
  const groups = new Map<
    string,
    { side: PositionSide; entry: BacktestEntryCause; net: number[] }
  >();
  for (const t of trades) {
    const key = `${t.side}|${entryCauseKey(t.entryCause)}`;
    const group = groups.get(key);
    if (group) group.net.push(t.netReturnPercent);
    else
      groups.set(key, {
        side: t.side,
        entry: copyEntryCause(t.entryCause),
        net: [t.netReturnPercent],
      });
  }
  return [...groups.values()]
    .sort((a, b) => compareEntryGroups(a, b))
    .map(({ side, entry, net }) => {
      const wins = net.filter((value) => value > 0).length;
      const losses = net.filter((value) => value < 0).length;
      return {
        side,
        entry,
        trades: net.length,
        wins,
        losses,
        breakeven: net.length - wins - losses,
        winRatePercent: (wins / net.length) * 100,
        realizedNetPercent: net.reduce((sum, value) => sum + value, 0),
      };
    });
}

function entryCauseKey(cause: BacktestEntryCause): string {
  if (cause.kind === 'latent') return `latent:${cause.index}`;
  return cause.branches === null ? 'signal' : `signal:[${cause.branches.join(',')}]`;
}

function copyEntryCause(cause: BacktestEntryCause): BacktestEntryCause {
  return cause.kind === 'latent'
    ? { kind: 'latent', index: cause.index }
    : { kind: 'signal', branches: cause.branches === null ? null : [...cause.branches] };
}

function compareEntryGroups(
  a: { side: PositionSide; entry: BacktestEntryCause },
  b: { side: PositionSide; entry: BacktestEntryCause },
): number {
  if (a.side !== b.side) return a.side === 'LONG' ? -1 : 1;
  if (a.entry.kind !== b.entry.kind) return a.entry.kind === 'signal' ? -1 : 1;
  if (a.entry.kind === 'latent' && b.entry.kind === 'latent') return a.entry.index - b.entry.index;
  const left = a.entry.kind === 'signal' ? a.entry.branches : null;
  const right = b.entry.kind === 'signal' ? b.entry.branches : null;
  if (left === null || right === null) return left === right ? 0 : left === null ? -1 : 1;
  // Ordre lexicographique : [] < [0] < [0, 2] < [1].
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  }
  return left.length - right.length;
}

/**
 * Une position dont les parts sorties font 1 est refermée. La tolérance absorbe les sommes en
 * flottant (trois tiers ne font pas toujours 1 à l'ulp près), pas une sortie manquante : un écart
 * de 1e-9 sur la taille d'une position n'est pas un ordre qu'un exchange accepte.
 */
const WHOLE_TOLERANCE = 1e-9;

function sumFractions(exits: readonly BacktestExitLeg[]): number {
  return exits.reduce((sum, leg) => sum + leg.fraction, 0);
}

function isClosed(p: SimulatedPosition): boolean {
  return sumFractions(p.exits) >= 1 - WHOLE_TOLERANCE;
}

/** Ce qui reste tenu, jamais négatif : un reste de −1e-17 n'est pas une position à l'envers. */
function remainingFraction(exits: readonly BacktestExitLeg[]): number {
  return Math.max(0, 1 - sumFractions(exits));
}

function isDecidedByConvention(p: SimulatedPosition): boolean {
  return p.entryDecidedByConvention || p.exits.some((leg) => leg.decidedByConvention);
}

/** Le frais d'un remplissage, en % du notionnel **d'entrée** : une sortie se paie sur son propre prix. */
function feePercent(
  p: SimulatedPosition,
  role: BacktestFillRole,
  price: number,
  fees: BacktestFees,
): number {
  return fees[role] * (price / p.entryPrice) * 100;
}

interface PositionValue {
  gross: number;
  net: number;
}

/**
 * La valeur d'une position à la clôture d'une bougie, en % de l'allocation : ses sorties faites
 * jusque-là, plus le reste au close. L'entrée est payée, comme chaque sortie faite ; la sortie du
 * reste ne l'est pas encore.
 */
function valueAtClose(
  p: SimulatedPosition,
  candle: AnalysisCandle,
  fees: BacktestFees,
): PositionValue {
  const done = p.exits.filter((leg) => leg.time <= candle.time);
  const remaining = remainingFraction(done);

  const gross =
    done.reduce(
      (sum, leg) => sum + leg.fraction * returnPercent(p.side, p.entryPrice, leg.price),
      0,
    ) +
    remaining * returnPercent(p.side, p.entryPrice, candle.close);
  const paid =
    feePercent(p, p.entryRole, p.entryPrice, fees) +
    done.reduce((sum, leg) => sum + leg.fraction * feePercent(p, leg.role, leg.price, fees), 0);

  return { gross: p.size * gross, net: p.size * (gross - paid) };
}

/** La valeur d'une position refermée, toutes ses sorties faites. */
function valueAfterExits(p: SimulatedPosition, fees: BacktestFees): PositionValue {
  const gross = p.exits.reduce(
    (sum, leg) => sum + leg.fraction * returnPercent(p.side, p.entryPrice, leg.price),
    0,
  );
  const paid =
    feePercent(p, p.entryRole, p.entryPrice, fees) +
    p.exits.reduce((sum, leg) => sum + leg.fraction * feePercent(p, leg.role, leg.price, fees), 0);
  return { gross: p.size * gross, net: p.size * (gross - paid) };
}

/**
 * La valeur nette d'une position au **pire instant** d'une bougie : le plus bas pour un long, le
 * plus haut pour un short.
 *
 * - Une position entrée **sur signal** à cette bougie n'en a rien vécu : elle s'ouvre à sa clôture.
 *   Sa valeur est celle de la clôture. Un **latent** rempli pendant la bougie, lui, a vécu son
 *   extrême — c'est en le franchissant qu'il a été rempli.
 * - Ce qui sort **avant** la bougie est réalisé, frais payés.
 * - Ce qui sort **pendant** la bougie a été tenu jusqu'à sa sortie : un stop ne descend pas sous
 *   son propre prix tant qu'il tient la part, donc il compte à son prix ; un take-profit ou une
 *   sortie sur signal comptent à l'extrême, le plus bas venant d'abord (la convention qui tranche
 *   aussi le stop contre le take-profit).
 * - Le reste compte à l'extrême. Les frais des sorties de la bougie ne sont pas encore dus.
 *
 * ⚠️ C'est une borne, pas la vérité : l'OHLC ne dit pas l'ordre des événements, et ce calcul
 * suppose le plus défavorable qui reste compatible avec ce que la simulation a décidé.
 */
function adverseValueDuring(
  p: SimulatedPosition,
  candle: AnalysisCandle,
  fees: BacktestFees,
): number {
  if (p.entryTime === candle.time && p.entryKind === 'signal') {
    return valueAtClose(p, candle, fees).net;
  }

  const extreme = p.side === 'LONG' ? candle.low : candle.high;
  const before = p.exits.filter((leg) => leg.time < candle.time);
  const during = p.exits.filter((leg) => leg.time === candle.time);
  const heldAfter = remainingFraction([...before, ...during]);

  const gross =
    before.reduce(
      (sum, leg) => sum + leg.fraction * returnPercent(p.side, p.entryPrice, leg.price),
      0,
    ) +
    during.reduce(
      (sum, leg) =>
        sum +
        leg.fraction *
          returnPercent(p.side, p.entryPrice, leg.reason === 'stop-loss' ? leg.price : extreme),
      0,
    ) +
    heldAfter * returnPercent(p.side, p.entryPrice, extreme);
  const paid =
    feePercent(p, p.entryRole, p.entryPrice, fees) +
    before.reduce((sum, leg) => sum + leg.fraction * feePercent(p, leg.role, leg.price, fees), 0);

  return p.size * (gross - paid);
}

/**
 * Tient une position ouverte à la clôture d'une bougie : entrée au plus tard à cette bougie, et
 * pas encore entièrement sortie. Une position entrée et sortie à la même bougie (un latent rempli
 * puis refermé sur signal à la clôture) n'est donc ouverte à aucune clôture.
 */
function isOpenAt(p: SimulatedPosition, time: number): boolean {
  if (p.entryTime > time) return false;
  return remainingFraction(p.exits.filter((leg) => leg.time <= time)) > WHOLE_TOLERANCE;
}

/**
 * Les positions que le rapport peut mesurer, dans l'ordre de leurs entrées. Une position
 * malformée, ou ouverte avant que la précédente soit refermée, est écartée et listée.
 */
function acceptPositions(
  positions: readonly SimulatedPosition[],
  candleTimes: ReadonlySet<number>,
  anomalies: BacktestAnomaly[],
): SimulatedPosition[] {
  // Tri stable : deux positions au même instant gardent l'ordre de la simulation.
  const ordered = [...positions].sort((a, b) => a.entryTime - b.entryTime);
  const accepted: SimulatedPosition[] = [];
  let busyUntil = -Infinity;

  for (const p of ordered) {
    const invalid = invalidPositionReason(p);
    if (invalid) {
      anomalies.push({
        code: 'INVALID_POSITION',
        time: Number.isFinite(p?.entryTime) ? p.entryTime : null,
        side: isSide(p?.side) ? p.side : null,
        message: `Position ignored: ${invalid}.`,
      });
      continue;
    }

    // Un retournement sort et entre à la même clôture : `<`, et non `<=`.
    if (p.entryTime < busyUntil) {
      anomalies.push({
        code: 'OVERLAPPING_POSITION',
        time: p.entryTime,
        side: p.side,
        message:
          `${p.side} position opened at ${p.entryTime} ignored: the previous position is still open ` +
          `until ${busyUntil === Infinity ? 'the end' : busyUntil}, and the bot holds one position per pair.`,
      });
      continue;
    }

    for (const time of [p.entryTime, ...p.exits.map((leg) => leg.time)]) {
      if (!candleTimes.has(time)) {
        anomalies.push({
          code: 'FILL_WITHOUT_CANDLE',
          time,
          side: p.side,
          message: `${p.side} fill at ${time} matches no candle: positions and candles may not share a time unit.`,
        });
      }
    }

    accepted.push(p);
    busyUntil = isClosed(p) ? p.exits.at(-1)!.time : Infinity;
  }

  return accepted;
}

function isSide(value: unknown): value is PositionSide {
  return (POSITION_SIDES as readonly unknown[]).includes(value);
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return (values as readonly unknown[]).includes(value);
}

function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function isShare(value: unknown): value is number {
  return isPositive(value) && value <= 1;
}

/**
 * Pourquoi une position ne peut pas être mesurée, ou `null`.
 *
 * Les données viennent d'une simulation du bot, mais le rapport voyage : chaque champ est relu
 * comme non typé, et rien n'est réparé.
 */
function invalidPositionReason(p: SimulatedPosition): string | null {
  if (!p || typeof p !== 'object') return 'not an object';
  if (!isSide(p.side)) return `unknown side "${String(p.side)}"`;
  if (!Number.isFinite(p.entryTime)) return `entry time ${String(p.entryTime)} is not a number`;
  if (!isPositive(p.entryPrice)) {
    return `entry price ${String(p.entryPrice)} is not a positive number`;
  }
  if (!isOneOf(BACKTEST_ENTRY_KINDS, p.entryKind)) {
    return `unknown entry kind "${String(p.entryKind)}"`;
  }
  const entryCause = invalidEntryCauseReason(p);
  if (entryCause) return entryCause;
  if (!isOneOf(BACKTEST_FILL_ROLES, p.entryRole)) {
    return `unknown entry role "${String(p.entryRole)}"`;
  }
  if (!isShare(p.size)) return `size ${String(p.size)} is not a share of the allocation in ]0, 1]`;
  if (typeof p.entryDecidedByConvention !== 'boolean') {
    return 'entryDecidedByConvention is not a boolean';
  }
  if (!Array.isArray(p.exits)) return 'exits is not a list';

  let previous = p.entryTime;
  for (const [index, leg] of p.exits.entries()) {
    const at = `exit #${index + 1}`;
    if (!leg || typeof leg !== 'object') return `${at} is not an object`;
    if (!Number.isFinite(leg.time)) return `${at} time ${String(leg.time)} is not a number`;
    if (leg.time < previous) return `${at} at ${leg.time} comes before ${previous}`;
    if (!isPositive(leg.price)) return `${at} price ${String(leg.price)} is not a positive number`;
    if (!isShare(leg.fraction)) {
      return `${at} fraction ${String(leg.fraction)} is not a share of the position in ]0, 1]`;
    }
    if (!isOneOf(BACKTEST_EXIT_REASONS, leg.reason)) {
      return `${at} has an unknown reason "${String(leg.reason)}"`;
    }
    const cause = invalidExitCauseReason(leg);
    if (cause) return `${at} ${cause}`;
    if (!isOneOf(BACKTEST_FILL_ROLES, leg.role)) {
      return `${at} has an unknown role "${String(leg.role)}"`;
    }
    if (typeof leg.decidedByConvention !== 'boolean') {
      return `${at} decidedByConvention is not a boolean`;
    }
    previous = leg.time;
  }

  const exited = sumFractions(p.exits);
  if (exited > 1 + WHOLE_TOLERANCE) return `its exits add up to ${exited} of the position`;
  return null;
}

/**
 * La cause d'une entrée, relue comme non typée : un genre connu, qui concorde avec `entryKind`, et ce
 * que ce genre exige.
 */
function invalidEntryCauseReason(p: SimulatedPosition): string | null {
  const cause = p.entryCause as unknown;
  if (!cause || typeof cause !== 'object') return 'has no entry cause';
  const { kind } = cause as { kind?: unknown };
  if (kind !== p.entryKind) {
    return `has an entry cause "${String(kind)}" for an entry of kind "${String(p.entryKind)}"`;
  }
  if (kind === 'latent') {
    const { index } = cause as { index?: unknown };
    return isIndex(index)
      ? null
      : `has a latent entry cause whose index ${String(index)} is not one`;
  }
  const { branches } = cause as { branches?: unknown };
  if (branches !== null && !(Array.isArray(branches) && branches.every(isIndex))) {
    return 'has signal entry branches that are neither null nor a list of indices';
  }
  // Une liste canonique : c'est elle qui sert de clé au bilan par cause (`byEntryCause`).
  if (branches !== null && branches.some((index, i) => i > 0 && index <= branches[i - 1]!)) {
    return `has signal entry branches [${branches.join(', ')}] that are not strictly ascending`;
  }
  return null;
}

/** La cause d'une sortie, relue comme non typée : un genre connu, qui concorde avec `reason`. */
function invalidExitCauseReason(leg: BacktestExitLeg): string | null {
  const cause = leg.cause as unknown;
  if (!cause || typeof cause !== 'object') return 'has no cause';
  const { kind } = cause as { kind?: unknown };
  if (!isOneOf(BACKTEST_EXIT_CAUSES, kind)) return `has an unknown cause "${String(kind)}"`;

  const byProtection = leg.reason === 'stop-loss' || leg.reason === 'take-profit';
  if ((kind === 'protection') !== byProtection) {
    return `has a cause "${kind}" for a "${leg.reason}" exit`;
  }
  if (kind === 'protection') {
    const { index } = cause as { index?: unknown };
    return isIndex(index) ? null : `has a protection cause whose index ${String(index)} is not one`;
  }
  const { decidedAt, ceased } = cause as { decidedAt?: unknown; ceased?: unknown };
  if (typeof decidedAt !== 'number' || !Number.isFinite(decidedAt)) {
    return `has a cause "${kind}" whose decision time ${String(decidedAt)} is not a number`;
  }
  // Une décision peut précéder sa sortie (`exitBehavior`), jamais la suivre.
  if (decidedAt > leg.time) {
    return `has a cause "${kind}" decided at ${decidedAt}, after the exit itself`;
  }
  if (
    kind === 'entry-no-longer-true' &&
    !(Array.isArray(ceased) && ceased.every((path) => typeof path === 'string'))
  ) {
    return 'has an entry-no-longer-true cause whose ceased conditions are not a list of paths';
  }
  return null;
}

function isIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function summarize(
  trades: readonly BacktestTrade[],
  open: readonly BacktestOpenPosition[],
  curve: readonly { time: number; value: number }[],
  adverseCurve: readonly AdversePoint[],
): BacktestStats {
  const wins = trades.filter((t) => t.netReturnPercent > 0).length;
  const losses = trades.filter((t) => t.netReturnPercent < 0).length;

  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
  const legs = trades.flatMap((t) => t.exits);
  const exitsByReason = Object.fromEntries(
    BACKTEST_EXIT_REASONS.map((reason) => [reason, legs.filter((l) => l.reason === reason).length]),
  ) as Record<BacktestExitReason, number>;

  return {
    trades: trades.length,
    latentEntries: trades.filter((t) => t.entryKind === 'latent').length,
    exitsByReason,
    decidedByConvention: trades.filter((t) => t.decidedByConvention).length,
    wins,
    losses,
    breakeven: trades.length - wins - losses,
    winRatePercent: trades.length === 0 ? null : (wins / trades.length) * 100,
    payoffRatio: payoffRatio(trades.map((t) => t.netReturnPercent)),
    realizedGrossPercent: sum(trades.map((t) => t.grossReturnPercent)),
    realizedNetPercent: sum(trades.map((t) => t.netReturnPercent)),
    unrealizedGrossPercent: sum(open.map((p) => p.unrealizedGrossPercent ?? 0)),
    unrealizedNetPercent: sum(open.map((p) => p.unrealizedNetPercent ?? 0)),
    ...drawdowns(curve),
    maxDrawdownIntrabar: adverseDrawdown(adverseCurve),
  };
}

/**
 * Une bougie vue deux fois : à sa clôture, et à son pire instant.
 *
 * `worst` ne dépasse jamais `value` — c'est garanti à la construction, parce
 * qu'une courbe « au pire » qui passerait au-dessus de l'autre ne serait le pire
 * de rien.
 */
export interface AdversePoint {
  time: number;
  value: number;
  worst: number;
}

/**
 * Le pire creux **intra-bougie** : le sommet se lit sur les clôtures, le creux
 * au pire instant.
 *
 * ⚠️ **Mesurer les deux sur la courbe adverse ne marche pas**, et c'est le
 * défaut que la version 0.31.0 a mis à l'écran : une courbe pointwise plus basse
 * ne donne pas un drawdown plus profond, puisque le creux se rapporte au sommet
 * de **sa propre** courbe. Une mèche sous la bougie du sommet abaisse ce sommet,
 * et le creux rapetisse avec lui. Mesuré sur BTC le 2026-10-14, le mobile
 * affichait un intra-bougie de **2,41 %** sous un close-to-close de 2,86 % —
 * c'est-à-dire l'inverse de ce que la ligne promet.
 *
 * Le sommet monte donc **après** le creux de la même bougie : à l'intérieur
 * d'une bougie, le pire instant précède la clôture, et un sommet posé par cette
 * clôture lui serait postérieur. De là, l'invariant : à sommet égal et creux
 * plus bas, ce drawdown ne peut pas être moins profond que celui des clôtures.
 *
 * ⚠️ Il reste une **borne inférieure** : un vrai sommet intra-bougie (le plus
 * haut de la bougie) le creuserait encore, mais apparier un plus haut et un plus
 * bas à l'intérieur d'une même bougie supposerait un ordre que l'OHLC ne donne
 * pas. Lire le sommet à la clôture, c'est ne rien supposer.
 */
export function adverseDrawdown(curve: readonly AdversePoint[]): BacktestDrawdown {
  let peak = 1;
  let peakTime: number | null = null;
  let worst: BacktestDrawdown = { depthPercent: 0, peakTime: null, troughTime: null };

  for (const point of curve) {
    const atWorst = 1 + point.worst / 100;
    if (atWorst <= 0) {
      return { depthPercent: 100, peakTime, troughTime: point.time };
    }

    const depth = ((peak - atWorst) / peak) * 100;
    if (depth > worst.depthPercent) {
      worst = { depthPercent: depth, peakTime, troughTime: point.time };
    }

    const atClose = 1 + point.value / 100;
    if (atClose >= peak) {
      peak = atClose;
      peakTime = point.time;
    }
  }

  return worst;
}

/**
 * La courbe d'un achat-conservation, dans l'unité de tout ce rapport : des
 * **points de pourcentage cumulés** depuis la première clôture.
 *
 * Exportée, parce que le harnais du bot la calcule aussi — sur des tranches que
 * le rapport ne connaît pas. Deux implémentations d'une même courbe finissent
 * par diverger, et celle-ci sert de référence à la stratégie : elles doivent
 * sortir du même endroit.
 *
 * Hypothèse : tout le capital est engagé à la première clôture et jamais
 * réajusté, ce qui correspond au notionnel fixe de la stratégie.
 *
 * @throws si la première clôture est nulle ou négative — un prix pareil n'existe
 * pas sur un marché, et la division rendrait `Infinity` sans que rien ne le
 * signale.
 */
export function holdEquityPoints(close: readonly number[]): number[] {
  if (close.length === 0) return [];
  const first = close[0]!;
  if (first <= 0) {
    throw new Error('holdEquityPoints cannot measure a series opening at zero or below.');
  }
  return close.map((value) => ((value - first) / first) * 100);
}

/**
 * Le bloc d'achat-conservation : rendement et les **mêmes** trois drawdowns que
 * la stratégie, par les mêmes fonctions.
 *
 * Le creux intra-bougie se lit sur le plus bas de chaque bougie — un hold est
 * long —, **sauf celle de l'achat** : le plus bas qui précède l'achat appartient
 * à un capital qui n'était pas encore exposé. C'est la règle de la bougie
 * d'entrée d'une position, appliquée au même titre.
 */
function holdOf(
  windowCandles: readonly AnalysisCandle[],
  holdPoints: readonly number[],
): BacktestHold | null {
  if (windowCandles.length === 0) return null;

  const first = windowCandles[0]!.close;
  const curve = windowCandles.map((candle, index) => ({
    time: candle.time,
    value: holdPoints[index]!,
  }));
  const adverseCurve: AdversePoint[] = windowCandles.map((candle, index) => ({
    time: candle.time,
    value: holdPoints[index]!,
    worst: index === 0 ? holdPoints[0]! : ((candle.low - first) / first) * 100,
  }));

  const drawdowns = measureDrawdowns(curve);
  return {
    returnPercent: holdPoints.at(-1)!,
    maxDrawdown: drawdowns.max,
    currentDrawdown: drawdowns.current,
    maxDrawdownIntrabar: adverseDrawdown(adverseCurve),
  };
}

/**
 * La part des bougies où une position est ouverte à la clôture.
 *
 * Mesurée sur **toutes** les positions, héritées comprises : une position ouverte avant la
 * fenêtre n'entre dans aucun chiffre, mais elle occupe bien le compte.
 */
function exposureOf(
  positions: readonly SimulatedPosition[],
  windowCandles: readonly AnalysisCandle[],
): number {
  if (windowCandles.length === 0) return 0;

  const held = windowCandles.filter((candle) =>
    positions.some((position) => isOpenAt(position, candle.time)),
  ).length;

  return (held / windowCandles.length) * 100;
}

/**
 * Gain moyen rapporté à la perte moyenne.
 *
 * `null` quand l'un des deux côtés est vide : sans trade perdant le rapport
 * serait infini, et l'annoncer comme un chiffre flatterait un échantillon trop
 * court.
 *
 * Exportée pour la même raison que `holdEquityPoints` : le harnais du bot la
 * calcule sur des séries que le rapport ne voit pas.
 */
export function payoffRatio(netReturns: readonly number[]): number | null {
  const wins = netReturns.filter((value) => value > 0);
  const losses = netReturns.filter((value) => value < 0);
  if (wins.length === 0 || losses.length === 0) return null;

  const mean = (values: readonly number[]) =>
    values.reduce((sum, value) => sum + value, 0) / values.length;

  return mean(wins) / Math.abs(mean(losses));
}

/** Les deux drawdowns sous les noms qu'ils portent dans `BacktestStats`. */
function drawdowns(curve: readonly { time: number; value: number }[]): {
  maxDrawdown: BacktestDrawdown;
  currentDrawdown: BacktestCurrentDrawdown;
} {
  const measured = measureDrawdowns(curve);
  return { maxDrawdown: measured.max, currentDrawdown: measured.current };
}

/**
 * Les deux drawdowns d'une courbe, mesurés en un seul passage : le pire qu'elle
 * ait traversé, et celui dans lequel elle est **encore**.
 *
 * `max(sommet − valeur) / sommet` pour le premier. La courbe est en points de
 * pourcentage cumulés à notionnel fixe ; la valeur de compte est donc
 * `1 + points / 100`, en multiples du capital initial. C'est ce rapport qui
 * porte le dénominateur dont la version précédente manquait.
 *
 * Le second répond à une autre question, et Freqtrade la pose séparément
 * (« Current drawdown ») : un pire creux de 25 % refermé il y a six mois et le
 * même, toujours ouvert, ne demandent pas la même décision. Les deux partagent
 * le sommet courant, d'où une seule fonction — deux passages finiraient par
 * répondre depuis deux sommets différents.
 *
 * ⚠️ L'hypothèse de notionnel fixe sans réinvestissement est celle de tout ce
 * rapport (voir son en-tête). Avec un autre dimensionnement, la même suite de
 * trades donnerait un autre drawdown.
 *
 * **Exportée** pour que la même formule serve aussi aux courbes que ce rapport
 * ne connaît pas — au premier chef l'achat-conservation, la référence à battre.
 * Deux implémentations d'un même drawdown dériveraient, et c'est arrivé : le
 * harnais de backtest du bot en portait une copie jusqu'au 2026-10-08.
 *
 * ⚠️ S'appelait `relativeDrawdown` et ne rendait que le maximum. Renommée avec
 * le changement de forme : une fonction qui garde son nom en changeant ce
 * qu'elle rend laisse un appelant lire `undefined` sans rien casser à l'écran.
 */
export function measureDrawdowns(
  curve: readonly { time: number; value: number }[],
): BacktestDrawdowns {
  /**
   * Le sommet part du **capital intact**, et n'en descend jamais.
   *
   * Établi d'abord à `-Infinity`, c'est-à-dire « le plus haut point observé ».
   * Corrigé le 2026-10-13 : cette définition contredisait le contrat écrit
   * juste au-dessus, où la valeur de compte vaut `1 + points / 100` — le
   * capital au début de la fenêtre **fait partie** de l'historique du compte, et
   * l'ignorer efface une perte réelle. Une courbe ouvrant à −10 points puis
   * descendant à −20 rendait 11,11 % là où le compte a bien perdu 20 %.
   *
   * C'est aussi ce que fait Freqtrade, dont la formule est par ailleurs la
   * nôtre : son pic cumulé est borné par `.clip(lower=0)`, donc le solde de
   * pointe ne descend jamais sous le solde de départ.
   *
   * ⚠️ Conséquence sur `peakTime` : il vaut `null` tant que la courbe n'a pas
   * dépassé le capital intact. Ce n'est pas une absence de sommet, c'est un
   * sommet qui est le **début de la fenêtre** — un appelant qui l'affiche y
   * substitue `BacktestReport.from`.
   */
  let peak = 1;
  let peakTime: number | null = null;

  let worst: BacktestDrawdown = {
    depthPercent: 0,
    peakTime: null,
    troughTime: null,
  };
  // Réécrit à chaque point, donc il décrit le **dernier** quand la boucle sort.
  let current: BacktestCurrentDrawdown = { depthPercent: 0, peakTime: null };

  for (const point of curve) {
    const accountValue = 1 + point.value / 100;

    // `>=` et non `>` : il faut que le premier point d'une courbe partant du
    // capital intact puisse revendiquer le sommet, sinon le cas courant perdrait
    // son `peakTime`. L'effet de bord est souhaitable — sur un sommet touché
    // plusieurs fois, `peakTime` désigne le **dernier** passage, c'est-à-dire le
    // moment où la chute commence, qui est ce qu'une durée de drawdown mesure.
    if (accountValue >= peak) {
      peak = accountValue;
      peakTime = point.time;
    }
    if (accountValue <= 0) {
      // Capital épuisé : la perte est totale, et diviser par un sommet positif
      // décrirait la suite d'une courbe qui ne peut plus exister. Le compte est
      // donc aussi **encore** à −100 % : rien ne l'en sortira.
      return {
        max: { depthPercent: 100, peakTime, troughTime: point.time },
        current: { depthPercent: 100, peakTime },
      };
    }

    const depth = ((peak - accountValue) / peak) * 100;
    if (depth > worst.depthPercent) {
      worst = { depthPercent: depth, peakTime, troughTime: point.time };
    }
    current = { depthPercent: depth, peakTime };
  }

  return { max: worst, current };
}
