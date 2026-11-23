import type { ChartInterval } from '../chart.type';
import type {
  AnchorSource,
  DistanceUnit,
  ExitBehavior,
  OrderExecutionType,
  TpslType,
} from './exchange-config.interface';
import type { LogicalGroup } from '../strategies/strategy-engine.type';
import type { FunctionMetadata } from '../strategies/function-registry';
import type { RuleBuilderGrammar } from '../strategies/rule-builder-grammar';
import type { TransformMetadata } from '../strategies/transform-registry';
import type { IndicatorMetadata } from './indicator-meta.type';

// ─── STRATEGY FORM SCHEMA ────────────────────────────────────────────────────
// Ce fichier décrit *comment construire* une stratégie dans une interface.
// Les données que l'utilisateur produit ainsi vivent dans `IExchangeStrategy`
// (`exchange-config.interface.ts`) — ne jamais mélanger les deux.

interface BaseStrategyParameter {
  /**
   * Identifiant du champ. Pour un `rule-builder`, désigne la branche de
   * `StrategyRules` alimentée par ce champ (`long.entry`, `short.exit`) ; pour
   * les autres types, la clé correspondante dans `StrategySettings`.
   */
  id: string;
  label: string;
  description?: string;
  enabled?: boolean;
}

/**
 * Description d'un champ de formulaire de stratégie.
 *
 * `defaultValue` signifie bien ici « valeur pré-remplie du champ », et rien
 * d'autre — même convention que `IndicatorParameter`. La valeur *saisie* par
 * l'utilisateur n'est jamais stockée ici : elle atterrit dans
 * les `signals` d'un côté (`IExchangeStrategy.long` / `.short`) ou dans
 * `IExchangeStrategy.settings`.
 */
export type StrategyParameter =
  | (BaseStrategyParameter & {
      type: 'number';
      defaultValue: number;
    })
  | (BaseStrategyParameter & {
      type: 'boolean';
      defaultValue: boolean;
    })
  | (BaseStrategyParameter & {
      type: 'select';
      options: { label: string; value: string | number }[];
      defaultValue: string | number;
    })
  | (BaseStrategyParameter & {
      type: 'rule-builder';
      defaultValue: LogicalGroup | null;
    });

export interface StrategyMeta {
  name: string;
  shortname: string;
  description?: string;
  parameters?: StrategyParameter[];
}

export interface ExitBehaviorMeta {
  label: string;
  value: ExitBehavior;
  description: string;
}

export interface AnchorSourceMeta {
  value: AnchorSource;
  label: string;
  allowedContexts: ('latent' | 'protective')[];
}

/**
 * Les unités de distance servies au formulaire.
 *
 * Servies, et non déduites du paquet compilé : c'est la même règle que pour
 * `anchorSources` et le catalogue d'indicateurs. Un client qui dériverait la
 * liste de sa propre copie de `DISTANCE_UNITS` pourrait proposer une unité
 * qu'un bot plus ancien ne sait pas calculer.
 */
export interface DistanceUnitMeta {
  value: DistanceUnit;
  label: string;
  /** Ce que `value` multiplie, en une phrase destinée à l'utilisateur. */
  description: string;
}

export interface OrderTypeMeta {
  value: OrderExecutionType;
  label: string;
  requiresTriggerPx: boolean;
}

export interface TpslTypeMeta {
  value: TpslType;
  label: string;
}

export interface PositionSideMeta {
  value: 'LONG' | 'SHORT';
  label: string;
}

export interface StrategyFormSchema {
  anchorSources: AnchorSourceMeta[];
  distanceUnits: DistanceUnitMeta[];
  orderTypes: OrderTypeMeta[];
  tpslTypes: TpslTypeMeta[];
  positionSides: PositionSideMeta[];
  /** Libellés des énumérations du rule-builder (types de nœud, opérateurs, directions). */
  ruleBuilderGrammar: RuleBuilderGrammar;
}

export interface ExchangesMetaResponse {
  /**
   * Version de `@syldel/trading-shared-types` exécutée par ce serveur (voir
   * `PACKAGE_VERSION`, package-version.ts) — handshake de version : un
   * client compare cette valeur à sa propre copie compilée pour détecter un
   * catalogue plus récent côté serveur (indicateur/transform/fonction
   * inconnus localement) plutôt que de le découvrir via un bug invisible.
   */
  packageVersion: string;
  intervals: ChartInterval[];
  exchanges: string[];
  strategies: Record<string, StrategyMeta[]>; // clé = nom d'exchange, ex: "hyperliquid"
  globalOptions: {
    exitBehaviors: ExitBehaviorMeta[];
  };
  indicators: IndicatorMetadata[];
  /** Transformations glissantes disponibles pour un opérande `transform` (voir `TRANSFORM_REGISTRY`). */
  transforms: TransformMetadata[];
  /** Fonctions combinatoires disponibles pour un opérande `fn` (voir `FUNCTION_REGISTRY`). */
  functions: FunctionMetadata[];
  strategyFormSchema: StrategyFormSchema;
}
