import type { ChartInterval } from '../chart.type.js';
import type {
  Operand,
  RuleNode,
  SideRules,
  StrategyRules,
  StrategySettings,
} from '../strategies/strategy-engine.type.js';

export type ExitBehavior = 'STRATEGY_SIGNAL' | 'EXIT_ON_PROFIT_ONLY' | 'NEVER';

/**
 * Le comportement de sortie quand une stratégie n'en nomme aucun : celui du
 * moteur du bot avant que le champ existe (`pair.exitBehavior || 'STRATEGY_SIGNAL'`).
 * La migration de l'ancienne forme l'écrit explicitement, et le dit.
 */
export const DEFAULT_EXIT_BEHAVIOR: ExitBehavior = 'STRATEGY_SIGNAL';

/**
 * Le seul `shortname` dont le bot exécute des règles de signal. Les autres
 * (`oracle-flow-reversion`) sont codés en dur : leur code décide, et des
 * `signals` y seraient ignorés — la validation les refuse donc.
 */
export const RULES_STRATEGY_SHORTNAME = 'advanced-rules';

// ─── CORE STRATEGY STRUCTURE ─────────────────────────────────────────────────

/**
 * ============================================================================
 * 🧱 UNE STRATÉGIE, RANGÉE PAR CÔTÉ (depuis 0.36.0)
 *
 * La stratégie **configurée par un utilisateur** : uniquement des données
 * métier, aucune métadonnée d'affichage. Elle dit **quoi faire** — ses règles
 * de signal, ses entrées latentes, ses protections et quand une sortie est
 * acceptée. La paire (`IExchangePair`) dit où, à quel intervalle et pour
 * combien elle s'applique.
 *
 * Avant 0.36.0, `rules`, `latent` et `protective` étaient trois blocs à plat,
 * `exitBehavior` vivait sur la paire, et une protection servait aux deux côtés
 * avec la même ancre : un stop ancré sur `bb.lower` protégeait un long et se
 * posait du mauvais côté pour un short. Chaque côté porte désormais les siens.
 * La décision et ses raisons : `hyperliquid-mobile/docs/strategies/strategy-model.md`.
 * L'ancienne forme est refusée par la validation (`LEGACY_STRATEGY_SHAPE`) et se
 * traduit par `migrateLegacyPair`, jamais en silence.
 *
 * À ne pas confondre avec `StrategyMeta` (`exchange-meta.type.ts`), qui décrit
 * comment construire une stratégie dans un formulaire. Chaque paramètre
 * `rule-builder` de `StrategyMeta` alimente les `signals` d'un côté ; chaque
 * paramètre `number` / `boolean` / `select` alimente une entrée de `settings`.
 * ============================================================================
 */
export interface IExchangeStrategy {
  name: string;
  shortname: string;
  description?: string;
  /** Réglages scalaires. Voir `StrategySettings`. */
  settings?: StrategySettings;
  /**
   * Quand une sortie décidée par un signal est acceptée. Sur la stratégie et
   * non sur la paire : il change ce que fait la stratégie, donc ce qu'un
   * backtest en rapporte.
   */
  exitBehavior: ExitBehavior;
  long?: StrategySide;
  short?: StrategySide;
}

/**
 * Tout ce qu'une stratégie fait d'un côté.
 *
 * Un côté **absent** ne fait rien : ni entrée, ni protection d'une position de
 * ce côté. C'est différent d'un côté dont les règles sont **désactivées**, qui
 * garde ses latents et ses protections.
 */
export interface StrategySide {
  /** Absent pour une stratégie codée en dur, ou un côté sans règle de signal. */
  signals?: SideSignals;
  latent?: LatentOrderEntry[];
  /** Les protections d'une position de **ce** côté, ancres comprises. */
  protective?: ProtectiveOrderEntry[];
}

/**
 * Les règles de signal d'un côté, et si elles décident.
 *
 * ⚠️ `enabled: false` ne veut **pas** dire « plus de signal ». Des règles
 * désactivées n'entrent pas et **ne font jamais sortir**. Des règles actives
 * ne font sortir que sur un `EXIT` de leur timeline **survenu après
 * l'ouverture** de la position, selon `exitBehavior` : l'absence de signal
 * n'est pas une sortie (décidé le 2026-11-26, « la sortie sur un changement
 * d'avis », `hyperliquid-mobile/docs/strategies/strategy-model.md`). Une
 * position ouverte par un latent ou à la main est donc tenue tant que les
 * règles ne changent pas d'avis.
 */
export interface SideSignals extends SideRules {
  enabled: boolean;
}

/** Le côté d'une position, ou d'une moitié de stratégie. */
export type StrategySideKey = 'long' | 'short';

export const STRATEGY_SIDE_KEYS = ['long', 'short'] as const satisfies readonly StrategySideKey[];

export type IExchange = {
  enabled?: boolean;
  pairs: IExchangePair[];
};

/**
 * L'application d'une stratégie à un marché : où, à quel intervalle, pour
 * combien, et si elle est active. L'intervalle reste ici et non sur la
 * stratégie, par décision : la même stratégie peut s'essayer en 15m comme en 4h.
 */
export type IExchangePair = {
  name: string;
  ratio: number;
  enabled?: boolean;
  interval: ChartInterval;
  /** Une copie figée : éditer la bibliothèque ne change pas ce qu'un bot exécute. */
  strategy?: IExchangeStrategy;
};

// ─── ANCHORING SYSTEM ────────────────────────────────────────────────────────

/** Execution mechanism for the exchange order (standard limit or conditional triggers). */
export type OrderExecutionType = 'limit' | 'trigger_market' | 'trigger_limit';

/** Price origin reference used as the base for order anchoring offsets. */
export type AnchorSource = 'MARKET' | 'ENTRY' | 'EXPRESSION';

/**
 * ============================================================================
 * 📍 OÙ SE POSE UN ORDRE
 *
 * Deux origines que rien ne peut exprimer autrement, et une expression pour
 * tout le reste :
 *
 * - `ENTRY` — le prix d'entrée de la position. Le rule-builder n'a pas
 *   d'opérande pour ça : il ne connaît que des bougies ;
 * - `MARKET` — le dernier prix échangé, bougie en cours comprise. Distinct de
 *   `price.close`, qui est la dernière bougie **close** ;
 * - `EXPRESSION` — n'importe quel `Operand` du rule-builder, évalué sur la
 *   fenêtre du passage. Un indicateur seul (`bb.lower`), une composition
 *   (`max(spanA, spanB)`), une formule (`bb.lower − 1,5 × ATR(21)`), un
 *   décalage en bougies (`offset`), voire une constante.
 *
 * `EXPRESSION` remplace l'ancien `INDICATOR`, qui n'était qu'un
 * `IndicatorOperand` déguisé : garder les deux, c'était deux façons d'écrire la
 * même chose, que l'app aurait dû départager et que le bot aurait dû résoudre
 * deux fois. La validation refuse explicitement l'ancienne forme plutôt que de
 * la traduire en silence — voir `RETIRED_INDICATOR_ANCHOR`.
 *
 * La garantie de type qui motivait la branche `INDICATOR` est conservée, et
 * elle est même plus large : `Operand` impose déjà `subField` sur un
 * indicateur multi-lignes et le type exact de chaque paramètre. C'est la même
 * validation que pour une condition de règle, et c'est voulu — une ancre
 * ambiguë ferait un prix faux exactement comme une condition ambiguë fait un
 * signal faux.
 * ============================================================================
 */
export type PriceAnchor = { source: 'MARKET' | 'ENTRY' } | ExpressionAnchor;

/**
 * Miroir runtime d'`AnchorSource`, dans le même esprit que `FOLLOW_MODES` :
 * la validation a besoin de la liste pour dire ce qu'elle attendait.
 */
export const ANCHOR_SOURCES = [
  'MARKET',
  'ENTRY',
  'EXPRESSION',
] as const satisfies readonly AnchorSource[];

/** La branche `EXPRESSION`, isolée pour les appelants qui ont déjà discriminé sur `source`. */
export type ExpressionAnchor = { source: 'EXPRESSION'; expression: Operand };

export const DISTANCE_UNITS = ['ATR', 'PERCENT'] as const;
export type DistanceUnit = (typeof DISTANCE_UNITS)[number];

/**
 * ============================================================================
 * 📏 À QUELLE DISTANCE DE L'ANCRE
 *
 * Le sens n'est pas porté ici : il découle du côté et de la position
 * (`isAbove` dans `protective-plan.ts`). Une distance est toujours **positive**
 * et **éloigne** du prix courant.
 *
 * - `ATR` — `value × ATR`. C'est l'unique unité qui existait, sous le nom
 *   `atrMultiplier`. ⚠️ La période de l'ATR n'est pas configurable : le bot
 *   calcule un seul ATR(14) par passage. Ouvrir la période demanderait d'en
 *   transporter plusieurs, y compris dans le contexte d'entrée ; un `period?`
 *   optionnel s'ajoutera sans rien casser le jour où le besoin se montre. En
 *   attendant, une autre période s'écrit dans l'**ancre** :
 *   `bb.lower − 1,5 × ATR(21)` est une expression parfaitement valide ;
 * - `PERCENT` — `value %` **du prix de l'ancre**, et non du prix d'entrée. Les
 *   deux coïncident seulement quand l'ancre est `ENTRY`. C'est l'unité du stop
 *   par défaut de Freqtrade (`stoploss = -0.10`), que le modèle précédent ne
 *   savait pas exprimer du tout.
 *
 * Un seul champ `value` plutôt qu'un nom par unité : le formulaire se réduit à
 * un nombre et un sélecteur, et lire la valeur n'oblige pas à discriminer.
 * ============================================================================
 */
export interface PriceDistance {
  unit: DistanceUnit;
  /** Toujours positive. Voir l'unité pour ce qu'elle multiplie. */
  value: number;
}

// ─── LATENT ORDERS (HORS POSITION) ───────────────────────────────────────────

/**
 * Une entrée posée d'avance au carnet. Son côté est celui de la `StrategySide`
 * qui la porte : le champ `side` d'avant 0.36.0 est refusé s'il reparaît.
 *
 * ⚠️ Seul `limit` peut ouvrir une position aujourd'hui : un déclencheur passe
 * par la route des protections, où le gateway force `reduceOnly`. La validation
 * le refuse (`UNSUPPORTED_LATENT_ORDER_TYPE`) ; voir
 * `nest-trading-bot/docs/known-gaps.md`, « Une entrée latente à déclencheur ne
 * peut rien ouvrir ».
 */
export interface LatentOrderEntry {
  enabled?: boolean;
  orderType: OrderExecutionType;
  anchor: PriceAnchor;
  condition?: RuleNode;
  distance: PriceDistance;
  /**
   * La part du capital alloué à la paire que l'ordre engage, dans ]0, 100]. Les
   * latents au carnet d'un côté ne dépassent pas 100 % ensemble : une bougie qui
   * les traverse tous les remplit tous. À chaque passage, le bot sert ceux dont
   * la condition est vraie dans l'ordre de la liste : le dernier servi prend ce
   * qui reste, et les suivants attendent.
   *
   * La validation refuse une taille hors de ces bornes (`INVALID_LATENT_SIZE`) et
   * des latents actifs **sans condition** qui dépassent 100 % ensemble
   * (`LATENT_SIZE_OVER_ALLOCATION`). Ceux qui ont une condition ne comptent pas
   * depuis 0.61.0 : rien ne dit qu'ils seront posés en même temps.
   */
  sizePercent: number;
}

// ─── Protective order types ───────────────────────────────────────────────────

export type TpslType = 'tp' | 'sl';

/**
 * Dans quel sens une protection déjà posée a le droit de se déplacer, **lu par
 * rapport au prix courant**.
 *
 * Le sens est volontairement relatif au marché et non au trade : « se
 * resserrer » veut dire la même chose pour un stop-loss et pour un take-profit,
 * pour un long et pour un short. C'est ce qui manquait au booléen
 * `trailingMode` qu'il remplace : son cliquet était écrit « dans le sens du
 * trade », si bien qu'une même ligne de code resserrait le stop et **éloignait**
 * la cible — pour un long, un take-profit ne pouvait que fuir devant le prix.
 *
 * `FIXED` est le défaut, et décrit ce que produit l'app aujourd'hui.
 */
export type FollowMode =
  /**
   * Calculée une fois, à l'ouverture de la position, puis immobile.
   *
   * L'ancre peut être dynamique — un indicateur : c'est sa valeur **au moment
   * de l'entrée** qui sert, pas la valeur courante. Le prix reste donc
   * reconstituable à chaque passage, ce qui permet de reposer l'ordre au même
   * endroit s'il a disparu du carnet ou n'a été exécuté qu'en partie.
   */
  | 'FIXED'
  /** Recalculée à chaque passage, mais ne peut que **se rapprocher** du prix courant. */
  | 'TIGHTEN_ONLY'
  /** Recalculée à chaque passage, mais ne peut que **s'éloigner** du prix courant. */
  | 'WIDEN_ONLY'
  /** Recalculée à chaque passage, et suit son ancre sans contrainte de sens. */
  | 'FREE';

export const FOLLOW_MODES = [
  'FIXED',
  'TIGHTEN_ONLY',
  'WIDEN_ONLY',
  'FREE',
] as const satisfies readonly FollowMode[];

/** Le mode retenu quand la configuration n'en nomme aucun. */
export const DEFAULT_FOLLOW_MODE: FollowMode = 'FIXED';

export interface ProtectiveOrderEntry {
  enabled?: boolean;
  tpsl: TpslType;
  anchor: PriceAnchor;
  condition?: RuleNode;
  distance: PriceDistance;
  /**
   * La part de la position que l'ordre ferme, dans ]0, 100]. La dernière entrée
   * active de son type (`sl` ou `tp`) prend ce qui reste. La validation refuse
   * une autre valeur (`INVALID_FIELD_VALUE`).
   */
  sizePercent: number;
  /** Défaut : `FIXED`. Voir `FollowMode`. */
  followMode?: FollowMode;
  /**
   * Interdit à la protection de s'éloigner du prix courant **au-delà de là où
   * elle était à l'entrée**, quel que soit son mode.
   *
   * La borne est un prix absolu : celui que cette protection aurait sous
   * `FIXED`. Sur un stop-loss, c'est la perte acceptée à l'ouverture, qu'aucun
   * déplacement ultérieur ne peut alors annuler — c'est le rôle de
   * `self.stoploss` chez Freqtrade. Sur un take-profit, c'est la cible
   * d'origine, qui ne peut plus fuir devant le prix.
   *
   * Sans objet sous `FIXED` et `TIGHTEN_ONLY`, qui ne peuvent déjà pas
   * s'éloigner. **Recommandé avec `WIDEN_ONLY` et `FREE`**, les deux seuls
   * modes qui le permettent.
   */
  boundedByEntry?: boolean;
}

/**
 * Les règles de signal d'une stratégie, sous la forme que le moteur évalue :
 * les seuls côtés dont les `signals` sont **actifs**. Un côté désactivé n'y
 * figure pas, si bien que le moteur ne lui produit aucun signal — c'est au
 * décideur de sortie de ne pas lire cette absence comme « plus de signal »
 * (voir `SideSignals`).
 */
export function signalRulesOf(
  strategy: Pick<IExchangeStrategy, 'long' | 'short'> | undefined | null,
): StrategyRules {
  const rules: StrategyRules = {};
  for (const key of STRATEGY_SIDE_KEYS) {
    const signals = strategy?.[key]?.signals;
    if (!signals?.enabled) continue;
    rules[key] = signals.exit
      ? { entry: signals.entry, exit: signals.exit }
      : { entry: signals.entry };
  }
  return rules;
}

/** Vrai si les règles de signal de ce côté décident. */
export function sideSignalsEnabled(
  strategy: Pick<IExchangeStrategy, 'long' | 'short'> | undefined | null,
  side: StrategySideKey,
): boolean {
  return strategy?.[side]?.signals?.enabled === true;
}
