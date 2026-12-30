import type {
  ExitBehavior,
  ExpressionAnchor,
  FollowMode,
  IExchangePair,
  IExchangeStrategy,
  PriceAnchor,
  PriceDistance,
  StrategySideKey,
  TpslType,
} from '../exchange/exchange-config.interface.js';
import {
  ANCHOR_SOURCES,
  DISTANCE_UNITS,
  FOLLOW_MODES,
  RULES_STRATEGY_SHORTNAME,
  STRATEGY_SIDE_KEYS,
} from '../exchange/exchange-config.interface.js';
import { legacyShapeMarks } from '../exchange/strategy-migration.js';
import {
  validateIndicatorOperand,
  type IndicatorOperandIssueCode,
} from '../indicators/indicator-operand-validation.js';
import { FUNCTION_REGISTRY } from './function-registry.js';
import { buildOperandKey } from './operand-key.js';
import {
  LATENT_ENTRY_FIELDS,
  PRICE_DISTANCE_FIELDS,
  PROTECTIVE_ENTRY_FIELDS,
  SIDE_SIGNALS_FIELDS,
  STRATEGY_FIELDS,
  STRATEGY_SIDE_FIELDS,
  anchorFieldsOf,
  collectUnknownFieldIssues,
  operandFieldsOf,
  ruleNodeFieldsOf,
} from './strategy-fields.js';
import {
  ARITH_OPERATORS,
  COMPARISON_OPERATORS,
  CROSS_DIRECTIONS,
  FUNCTION_KINDS,
  LOGICAL_OPERATORS,
  MAX_RULE_GROUP_LABEL_LENGTH,
  PRICE_FIELDS,
  TRANSFORM_KINDS,
  TREND_DIRECTIONS,
  TREND_MODES,
  type FunctionKind,
  type Operand,
  type StrategyRules,
} from './strategy-engine.type.js';

/**
 * ============================================================================
 * 🛑 STRATEGY VALIDATION
 * Détection des opérandes indicateur incohérents dans une stratégie.
 *
 * Portée volontairement limitée à la **cohérence référentielle** : est-ce que
 * chaque opérande désigne une valeur calculable et non ambiguë ? Aucun jugement
 * n'est porté sur la pertinence de la stratégie — une stratégie cohérente peut
 * parfaitement ne jamais produire de signal, ce n'est pas le sujet ici.
 *
 * Ces fonctions sont pures et sans dépendance : elles sont destinées à être
 * utilisées aussi bien au moment de la sauvegarde (front) qu'au chargement et
 * à l'exécution (backend), afin que les deux appliquent la même règle.
 * ============================================================================
 */

/**
 * Anomalies de forme de l'arbre de règles : type de nœud inconnu, opérateur
 * hors énumération, groupe logique vide, période invalide, etc.
 *
 * Complémentaire aux codes `IndicatorOperandIssueCode` (qui portent sur la
 * cohérence référentielle d'un opérande `indicator`) : ceux-ci portent sur la
 * forme du nœud lui-même, avant même de savoir si c'est un opérande indicateur.
 */
import { describeUnsatisfiableComparison, describeUnsatisfiableCross } from './price-bounds.js';

export type StrategyStructureIssueCode =
  | 'MISSING_NODE'
  | 'UNKNOWN_NODE_TYPE'
  | 'UNKNOWN_LOGICAL_OPERATOR'
  | 'EMPTY_LOGICAL_CONDITIONS'
  | 'INVALID_GROUP_LABEL'
  | 'DUPLICATE_GROUP_LABEL'
  | 'UNKNOWN_COMPARISON_OPERATOR'
  | 'MISSING_OPERAND'
  | 'UNKNOWN_OPERAND_TYPE'
  | 'INVALID_PRICE_FIELD'
  | 'INVALID_OFFSET'
  | 'INVALID_NUMBER_OPERAND'
  | 'UNKNOWN_TREND_DIRECTION'
  | 'INVALID_TREND_PERIOD'
  | 'UNKNOWN_TREND_MODE'
  | 'UNKNOWN_ARITH_OPERATOR'
  | 'ARITH_TOO_DEEP'
  | 'INVALID_TRANSFORM_KIND'
  | 'INVALID_TRANSFORM_PERIOD'
  | 'TRANSFORM_TOO_DEEP'
  | 'INVALID_FN_KIND'
  | 'INVALID_FN_ARITY'
  | 'FN_TOO_DEEP'
  | 'UNKNOWN_CROSS_DIRECTION'
  | 'UNSATISFIABLE_COMPARISON'
  | 'INVALID_CONSTANT_VALUE'
  | 'EMPTY_STRATEGY_RULES'
  | 'INVALID_EXPRESSION_ID'
  | 'DUPLICATE_EXPRESSION_KEY'
  | 'UNKNOWN_FOLLOW_MODE'
  | 'RETIRED_TRAILING_MODE'
  | 'MISSING_ANCHOR'
  | 'UNKNOWN_ANCHOR_SOURCE'
  | 'RETIRED_INDICATOR_ANCHOR'
  | 'MISSING_DISTANCE'
  | 'UNKNOWN_DISTANCE_UNIT'
  | 'INVALID_DISTANCE_VALUE'
  | 'RETIRED_ATR_MULTIPLIER'
  | 'LEGACY_STRATEGY_SHAPE'
  | 'RETIRED_LATENT_SIDE'
  | 'UNSUPPORTED_LATENT_ORDER_TYPE'
  | 'INVALID_LATENT_SIZE'
  | 'LATENT_SIZE_OVER_ALLOCATION'
  | 'UNKNOWN_EXIT_BEHAVIOR'
  | 'INVALID_SIDE_SIGNALS'
  | 'SIGNALS_ON_CODED_STRATEGY'
  | 'NOTHING_CAN_ACT'
  | 'UNKNOWN_FIELD'
  | 'INVALID_FIELD_VALUE';

/** Anomalie de nœud ou d'opérande, située dans la structure de la stratégie. */
export interface StrategyValidationIssue {
  /** Emplacement du nœud/opérande fautif (ex: `long.entry.conditions[0].left`). */
  path: string;
  code: IndicatorOperandIssueCode | StrategyStructureIssueCode;
  message: string;
  /** Présents uniquement pour les anomalies d'opérande `indicator` (voir `validateIndicatorOperand`). */
  indicator?: unknown;
  subField?: unknown;
  /** Paramètre visé par une anomalie `INVALID_INDICATOR_PARAM`. */
  parameter?: string;
  allowed?: readonly string[];
}

/**
 * Codes d'anomalie dont le verdict dépend d'un **catalogue runtime** — noms
 * d'indicateur (`IndicatorOperandIssueCode`, résolus via `INDICATOR_NAMES` /
 * `INDICATOR_SUBFIELDS`) ou `kind` de transform/fonction (résolus via
 * `TRANSFORM_KINDS` / `FUNCTION_KINDS`) — et non d'une union TypeScript figée
 * à la compilation.
 *
 * Un serveur peut faire grandir ces catalogues (nouvel indicateur, nouvelle
 * transformation) sans que ça exige un nouveau type ni un rebuild — c'est
 * précisément ce qui rend un catalogue préférable à une union pour ces
 * cas-là (voir `docs/trading/mobile-app-integration.md` dans
 * nest-trading-bot). Mais ça signifie aussi qu'une copie compilée du
 * paquet, côté client, peut être en retard sur le catalogue réellement
 * exécuté par le serveur au moment où elle valide.
 *
 * Un client ne doit donc **jamais** bloquer localement sur l'un de ces
 * codes : un "kind" ou un nom d'indicateur qu'il ne reconnaît pas peut
 * simplement être plus récent que sa propre copie. Seul `POST
 * /exchanges/strategies/validate` (qui exécute le catalogue à jour) fait
 * autorité pour eux — le client les ignore localement et attend le verdict
 * serveur au moment de la sauvegarde.
 *
 * `UNKNOWN_FIELD` en fait partie : les paramètres d'un indicateur viennent du
 * registre, et un champ que ce build ne connaît pas peut avoir été ajouté
 * depuis (`LogicalGroup.label` l'a été en 0.53.0).
 *
 * Tous les autres codes portent sur la **grammaire** de l'AST (type de
 * nœud, opérateur, arité, profondeur...) : ils dépendent d'unions
 * TypeScript figées à la compilation, dont la liste ne peut de toute façon
 * pas diverger entre client et serveur sans qu'un rebuild soit déjà
 * nécessaire des deux côtés. Ceux-là restent sûrs à bloquer localement.
 */
export const CATALOG_DEPENDENT_ISSUE_CODES: ReadonlySet<StrategyValidationIssue['code']> = new Set<
  StrategyValidationIssue['code']
>([
  'UNKNOWN_INDICATOR',
  'MISSING_SUBFIELD',
  'UNKNOWN_SUBFIELD',
  'UNEXPECTED_SUBFIELD',
  'INVALID_TRANSFORM_KIND',
  'INVALID_FN_KIND',
  'INVALID_FN_ARITY',
  'UNKNOWN_FIELD',
]);

/**
 * Un client ne doit bloquer localement que sur les anomalies de grammaire
 * (voir `CATALOG_DEPENDENT_ISSUE_CODES`) : celles qui dépendent d'un
 * catalogue runtime doivent rester silencieuses côté client et attendre le
 * verdict de `POST /exchanges/strategies/validate`.
 */
export function isCatalogDependentIssue(issue: Pick<StrategyValidationIssue, 'code'>): boolean {
  return CATALOG_DEPENDENT_ISSUE_CODES.has(issue.code);
}

/** Une valeur de nœud/opérande telle qu'elle arrive du JSON : non typée. */
type RawNode = Record<string, unknown> | null | undefined;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/** Absent, ou écrit `null` : les deux disent « rien ici » là où un champ est facultatif. */
function isAbsent(value: unknown): value is undefined | null {
  return value === undefined || value === null;
}

/**
 * Une valeur que son champ n'admet pas.
 *
 * Le pendant d'`UNKNOWN_FIELD` : le champ est le bon, mais ce qu'il porte serait lu de travers, et
 * sans un mot. `tpsl: "SL"` n'est ni un stop ni un objectif, donc rien n'est posé ; `enabled: "false"`
 * n'est pas `false`, donc l'entrée reste active.
 *
 * Une chaîne garde ses guillemets dans le message : c'est souvent toute la différence.
 */
function invalidFieldValue(
  value: unknown,
  path: string,
  expected: string,
  allowed?: readonly string[],
): StrategyValidationIssue {
  const received =
    typeof value === 'string'
      ? JSON.stringify(value)
      : asRecord(value)
        ? Array.isArray(value)
          ? 'a list'
          : 'an object'
        : String(value);

  return {
    path,
    code: 'INVALID_FIELD_VALUE',
    message: `Invalid value at ${path}: received ${received}, expected ${expected}.`,
    ...(allowed ? { allowed } : {}),
  };
}

/** Un interrupteur facultatif. `null` est refusé : rien ne dit s'il veut dire éteint ou « par défaut ». */
function collectSwitchIssues(value: unknown, path: string): StrategyValidationIssue[] {
  if (value === undefined || typeof value === 'boolean') return [];
  return [invalidFieldValue(value, path, 'true or false, without quotes')];
}

/**
 * `offset` regarde `offset` bougies en arrière (t-offset), sur `price` comme
 * sur `indicator`. Négatif ou non entier lirait une bougie future — biais de
 * look-ahead en backtest, et hors bornes en fin de série côté moteur (voir
 * StrategyEngineService.resolveOperandValue dans nest-trading-bot).
 */
function collectOffsetIssue(offset: unknown, path: string): StrategyValidationIssue | null {
  if (offset === undefined) return null;

  if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) {
    return {
      path,
      code: 'INVALID_OFFSET',
      message:
        `Operand at ${path} has an invalid "offset" (received: ${String(offset)}). ` +
        `Must be a non-negative integer when present.`,
    };
  }

  return null;
}

/** Un `arith` ou un `transform` imbriqué au-delà de cette profondeur est
 * rejeté plutôt que parcouru : protège le chemin bougie (évaluation par
 * candle) d'un arbre pathologique, accidentel ou non. Constante interne
 * (non exportée) : les deux nœuds partagent la même limite mais chacun son
 * propre code d'anomalie (`ARITH_TOO_DEEP` / `TRANSFORM_TOO_DEEP`), pour que
 * le diagnostic reste précis. */
const MAX_OPERAND_DEPTH = 6;

/**
 * Plafond structurel du nombre d'arguments d'un nœud `fn` variadique (ex:
 * `min`/`max`) : protège le chemin bougie d'un arbre pathologique, dans le
 * même esprit que `MAX_OPERAND_DEPTH` mais sur l'arité plutôt que la
 * profondeur. Constante interne, pas une caractéristique métier d'une
 * fonction donnée — `FunctionMetadata.maxArgs` (function-registry.ts) peut
 * être plus restrictive mais jamais plus permissive que ce plafond.
 */
const MAX_FN_ARGS = 8;

/**
 * Valide la forme d'un opérande (`price` | `indicator` | `number` | `arith` |
 * `transform`), quel que soit l'emplacement d'où il est référencé
 * (`comparison.left/right`, `trend.target`, `cross.left/right`, une
 * expression de chart — voir `collectExpressionIssues` — ou récursivement un
 * côté d'`arith` ou la `source` d'un `transform`).
 *
 * Exportée (au-delà de son usage interne par `collectRuleTreeIssues`) car
 * `collectExpressionIssues` valide un `Operand` isolé, hors de tout arbre de
 * règles : la même fonction sert les deux besoins plutôt que d'en dupliquer
 * une variante.
 */
export function collectOperandStructureIssues(
  operand: unknown,
  path: string,
  depth = 0,
): StrategyValidationIssue[] {
  const node = asRecord(operand);
  if (!node) {
    return [
      {
        path,
        code: 'MISSING_OPERAND',
        message: `Missing operand at ${path}.`,
      },
    ];
  }

  return [
    // Un `subField` sur un indicateur à une seule ligne a déjà son code (`UNEXPECTED_SUBFIELD`).
    ...collectUnknownFieldIssues(node, operandFieldsOf(node), path, ['subField']),
    ...collectKnownOperandIssues(node, path, depth),
  ];
}

/** Ce que portent les champs connus d'un opérande, ses opérandes imbriqués compris. */
function collectKnownOperandIssues(
  node: Record<string, unknown>,
  path: string,
  depth: number,
): StrategyValidationIssue[] {
  switch (node.type) {
    case 'price': {
      const issues: StrategyValidationIssue[] = [];

      if (!PRICE_FIELDS.includes(node.field as (typeof PRICE_FIELDS)[number])) {
        issues.push({
          path,
          code: 'INVALID_PRICE_FIELD',
          allowed: PRICE_FIELDS,
          message:
            `Unknown price field "${String(node.field)}" at ${path}. ` +
            `Allowed: ${PRICE_FIELDS.join(', ')}.`,
        });
      }

      const offsetIssue = collectOffsetIssue(node.offset, path);
      if (offsetIssue) issues.push(offsetIssue);

      return issues;
    }

    case 'number':
      if (typeof node.value !== 'number' || !Number.isFinite(node.value)) {
        return [
          {
            path,
            code: 'INVALID_NUMBER_OPERAND',
            message:
              `Operand at ${path} has type "number" but "value" is not a ` +
              `finite number (received: ${String(node.value)}).`,
          },
        ];
      }
      return [];

    case 'indicator': {
      const issues: StrategyValidationIssue[] = [];
      const issue = validateIndicatorOperand(node);
      if (issue) issues.push({ ...issue, path });

      const offsetIssue = collectOffsetIssue(node.offset, path);
      if (offsetIssue) issues.push(offsetIssue);

      return issues;
    }

    case 'arith': {
      const issues: StrategyValidationIssue[] = [];

      if (!ARITH_OPERATORS.includes(node.operator as (typeof ARITH_OPERATORS)[number])) {
        issues.push({
          path,
          code: 'UNKNOWN_ARITH_OPERATOR',
          allowed: ARITH_OPERATORS,
          message:
            `Unknown arithmetic operator "${String(node.operator)}" at ${path}. ` +
            `Allowed: ${ARITH_OPERATORS.join(', ')}.`,
        });
      }

      if (depth >= MAX_OPERAND_DEPTH) {
        issues.push({
          path,
          code: 'ARITH_TOO_DEEP',
          message:
            `Arithmetic expression at ${path} exceeds the maximum nesting ` +
            `depth (${MAX_OPERAND_DEPTH}).`,
        });
        return issues;
      }

      return [
        ...issues,
        ...collectOperandStructureIssues(node.left, `${path}.left`, depth + 1),
        ...collectOperandStructureIssues(node.right, `${path}.right`, depth + 1),
      ];
    }

    case 'transform': {
      const issues: StrategyValidationIssue[] = [];

      if (!TRANSFORM_KINDS.includes(node.kind as (typeof TRANSFORM_KINDS)[number])) {
        issues.push({
          path,
          code: 'INVALID_TRANSFORM_KIND',
          allowed: TRANSFORM_KINDS,
          message:
            `Unknown transform kind "${String(node.kind)}" at ${path}. ` +
            `Allowed: ${TRANSFORM_KINDS.join(', ')}.`,
        });
      }

      // `period` est optionnel (résolu via TRANSFORM_REGISTRY si omis, voir
      // strategy-engine.type.ts) : seule une valeur *fournie* est validée
      // ici. Plancher à 2, pas 1 : une fenêtre d'un seul point ne définit ni
      // variance (zscore) ni régression (slope) — ce n'est pas un jugement
      // de pertinence, la sortie serait mathématiquement indéterminée.
      if (
        node.period !== undefined &&
        (typeof node.period !== 'number' || !Number.isInteger(node.period) || node.period < 2)
      ) {
        issues.push({
          path,
          code: 'INVALID_TRANSFORM_PERIOD',
          message:
            `Transform period at ${path} must be an integer >= 2 when ` +
            `present (received: ${String(node.period)}).`,
        });
      }

      const offsetIssue = collectOffsetIssue(node.offset, path);
      if (offsetIssue) issues.push(offsetIssue);

      if (depth >= MAX_OPERAND_DEPTH) {
        issues.push({
          path,
          code: 'TRANSFORM_TOO_DEEP',
          message:
            `Transform expression at ${path} exceeds the maximum nesting ` +
            `depth (${MAX_OPERAND_DEPTH}).`,
        });
        return issues;
      }

      return [
        ...issues,
        ...collectOperandStructureIssues(node.source, `${path}.source`, depth + 1),
      ];
    }

    case 'fn': {
      const issues: StrategyValidationIssue[] = [];

      const isKnownKind = FUNCTION_KINDS.includes(node.kind as (typeof FUNCTION_KINDS)[number]);
      if (!isKnownKind) {
        issues.push({
          path,
          code: 'INVALID_FN_KIND',
          allowed: FUNCTION_KINDS,
          message:
            `Unknown function kind "${String(node.kind)}" at ${path}. ` +
            `Allowed: ${FUNCTION_KINDS.join(', ')}.`,
        });
      }

      const args = node.args;
      const argCount = Array.isArray(args) ? args.length : -1;

      // L'arité dépend du kind (`FUNCTION_REGISTRY`), contrairement au
      // plancher de période d'un `transform` (fixe, `>= 2` pour tous les
      // kinds) : elle n'est donc validée que si le kind est connu.
      if (isKnownKind) {
        const meta = FUNCTION_REGISTRY[node.kind as FunctionKind];
        const maxAllowed = Math.min(meta.maxArgs ?? MAX_FN_ARGS, MAX_FN_ARGS);

        if (argCount < meta.minArgs || argCount > maxAllowed) {
          issues.push({
            path,
            code: 'INVALID_FN_ARITY',
            message:
              `Function "${node.kind}" at ${path} requires between ${meta.minArgs} ` +
              `and ${maxAllowed} arguments ` +
              `(received: ${argCount < 0 ? String(args) : argCount}).`,
          });
        }
      }

      if (!Array.isArray(args)) return issues;

      if (depth >= MAX_OPERAND_DEPTH) {
        issues.push({
          path,
          code: 'FN_TOO_DEEP',
          message:
            `Function expression at ${path} exceeds the maximum nesting ` +
            `depth (${MAX_OPERAND_DEPTH}).`,
        });
        return issues;
      }

      return [
        ...issues,
        ...args.flatMap((arg, index) =>
          collectOperandStructureIssues(arg, `${path}.args[${index}]`, depth + 1),
        ),
      ];
    }

    default:
      return [
        {
          path,
          code: 'UNKNOWN_OPERAND_TYPE',
          message:
            `Unknown operand type "${String(node.type)}" at ${path}. ` +
            `Allowed: price, indicator, number, arith, transform, fn.`,
        },
      ];
  }
}

/**
 * Le nom d'un groupe (`LogicalGroup.label`, depuis 0.53.0) et ceux de ses enfants directs.
 *
 * Un nom absent est permis ; un nom présent est un texte nettoyé, non vide, sans caractère de
 * contrôle, d'au plus `MAX_RULE_GROUP_LABEL_LENGTH` caractères — refusé et non tronqué. Deux
 * enfants d'un même groupe ne portent pas le même nom : l'écran du rapport ferait d'eux une seule
 * branche. L'anomalie se place sur le groupe fautif, pour que l'éditeur le désigne.
 */
function collectGroupLabelIssues(
  group: Record<string, unknown>,
  path: string,
): StrategyValidationIssue[] {
  const issues: StrategyValidationIssue[] = [];
  const { label } = group;
  if (
    label !== undefined &&
    (typeof label !== 'string' ||
      label.length === 0 ||
      label !== label.trim() ||
      label.length > MAX_RULE_GROUP_LABEL_LENGTH ||
      // eslint-disable-next-line no-control-regex
      /[\u0000-\u001f\u007f]/.test(label))
  ) {
    issues.push({
      path,
      code: 'INVALID_GROUP_LABEL',
      message:
        `The name of the group at ${path} must be a trimmed, non-empty text of at most ` +
        `${MAX_RULE_GROUP_LABEL_LENGTH} characters on one line, got ${JSON.stringify(label)}.`,
    });
  }

  if (!Array.isArray(group.conditions)) return issues;
  const seen = new Set<string>();
  group.conditions.forEach((child, index) => {
    const childLabel = asRecord(child)?.label;
    if (typeof childLabel !== 'string') return;
    if (seen.has(childLabel)) {
      const childPath = `${path}.conditions[${index}]`;
      issues.push({
        path: childPath,
        code: 'DUPLICATE_GROUP_LABEL',
        message:
          `The group at ${childPath} has the name ${JSON.stringify(childLabel)}, already given to ` +
          `another condition of ${path}: each name must tell one branch apart.`,
      });
    }
    seen.add(childLabel);
  });
  return issues;
}

/**
 * Parcourt récursivement un arbre de règles et collecte toutes les anomalies
 * de structure (type de nœud, opérateur, arité) et d'opérandes indicateur
 * qu'il contient.
 *
 * Un nœud invalide interrompt la descente sur cette branche (inutile de
 * valider les enfants d'un groupe logique sans opérateur reconnu), mais pas
 * sur les branches voisines.
 */
export function collectRuleTreeIssues(
  node: RawNode | unknown,
  path = 'rule',
): StrategyValidationIssue[] {
  const current = asRecord(node);
  if (!current) {
    return [{ path, code: 'MISSING_NODE', message: `Missing rule node at ${path}.` }];
  }

  return [
    ...collectUnknownFieldIssues(current, ruleNodeFieldsOf(current.type), path),
    ...collectKnownRuleNodeIssues(current, path),
  ];
}

/** Ce que portent les champs connus d'un nœud de règle, ses enfants compris. */
function collectKnownRuleNodeIssues(
  current: Record<string, unknown>,
  path: string,
): StrategyValidationIssue[] {
  switch (current.type) {
    case 'logical': {
      const issues: StrategyValidationIssue[] = [];

      if (!LOGICAL_OPERATORS.includes(current.operator as (typeof LOGICAL_OPERATORS)[number])) {
        issues.push({
          path,
          code: 'UNKNOWN_LOGICAL_OPERATOR',
          allowed: LOGICAL_OPERATORS,
          message:
            `Unknown logical operator "${String(current.operator)}" at ${path}. ` +
            `Allowed: ${LOGICAL_OPERATORS.join(', ')}.`,
        });
      }

      issues.push(...collectGroupLabelIssues(current, path));

      if (!Array.isArray(current.conditions) || current.conditions.length === 0) {
        issues.push({
          path,
          code: 'EMPTY_LOGICAL_CONDITIONS',
          message:
            `Logical group at ${path} has no conditions. A group must ` +
            `contain at least one condition.`,
        });
        return issues;
      }

      return [
        ...issues,
        ...current.conditions.flatMap((child, index) =>
          collectRuleTreeIssues(child, `${path}.conditions[${index}]`),
        ),
      ];
    }

    case 'comparison': {
      const issues: StrategyValidationIssue[] = [];

      if (
        !COMPARISON_OPERATORS.includes(current.operator as (typeof COMPARISON_OPERATORS)[number])
      ) {
        issues.push({
          path,
          code: 'UNKNOWN_COMPARISON_OPERATOR',
          allowed: COMPARISON_OPERATORS,
          message:
            `Unknown comparison operator "${String(current.operator)}" at ${path}. ` +
            `Allowed: ${COMPARISON_OPERATORS.join(', ')}.`,
        });
      }

      /**
       * Une comparaison grammaticalement parfaite peut être **structurellement
       * muette** : jamais vraie, à aucune bougie. Elle ne lèverait rien et
       * laisserait croire qu'une condition protège une position. Voir
       * `price-bounds.ts` pour ce qui est prouvé, et ce qui est volontairement
       * laissé passer.
       */
      const unsatisfiable = describeUnsatisfiableComparison(
        current.left,
        current.operator,
        current.right,
      );
      if (unsatisfiable !== null) {
        issues.push({
          path,
          code: 'UNSATISFIABLE_COMPARISON',
          message: `Comparison at ${path} can never be true. ${unsatisfiable}`,
        });
      }

      return [
        ...issues,
        ...collectOperandStructureIssues(current.left, `${path}.left`),
        ...collectOperandStructureIssues(current.right, `${path}.right`),
      ];
    }

    case 'trend': {
      const issues: StrategyValidationIssue[] = [];

      if (!TREND_DIRECTIONS.includes(current.direction as (typeof TREND_DIRECTIONS)[number])) {
        issues.push({
          path,
          code: 'UNKNOWN_TREND_DIRECTION',
          allowed: TREND_DIRECTIONS,
          message:
            `Unknown trend direction "${String(current.direction)}" at ${path}. ` +
            `Allowed: ${TREND_DIRECTIONS.join(', ')}.`,
        });
      }

      if (
        typeof current.period !== 'number' ||
        !Number.isInteger(current.period) ||
        current.period < 1
      ) {
        issues.push({
          path,
          code: 'INVALID_TREND_PERIOD',
          message:
            `Trend period at ${path} must be an integer >= 1 ` +
            `(received: ${String(current.period)}).`,
        });
      }

      if (
        current.mode !== undefined &&
        !TREND_MODES.includes(current.mode as (typeof TREND_MODES)[number])
      ) {
        issues.push({
          path,
          code: 'UNKNOWN_TREND_MODE',
          allowed: TREND_MODES,
          message:
            `Unknown trend mode "${String(current.mode)}" at ${path}. ` +
            `Allowed: ${TREND_MODES.join(', ')}.`,
        });
      }

      return [...issues, ...collectOperandStructureIssues(current.target, `${path}.target`)];
    }

    case 'not': {
      // Rien à valider sur le nœud lui-même : `not` n'a ni opérateur ni
      // opérande, seulement le sous-arbre qu'il inverse.
      return collectRuleTreeIssues(current.condition, `${path}.condition`);
    }

    case 'cross': {
      const issues: StrategyValidationIssue[] = [];

      if (!CROSS_DIRECTIONS.includes(current.direction as (typeof CROSS_DIRECTIONS)[number])) {
        issues.push({
          path,
          code: 'UNKNOWN_CROSS_DIRECTION',
          allowed: CROSS_DIRECTIONS,
          message:
            `Unknown cross direction "${String(current.direction)}" at ${path}. ` +
            `Allowed: ${CROSS_DIRECTIONS.join(', ')}.`,
        });
      }

      const impossibleCross = describeUnsatisfiableCross(
        current.left,
        current.right,
        current.direction,
      );
      if (impossibleCross !== null) {
        issues.push({
          path,
          code: 'UNSATISFIABLE_COMPARISON',
          message: `Cross at ${path} can never happen. ${impossibleCross}`,
        });
      }

      return [
        ...issues,
        ...collectOperandStructureIssues(current.left, `${path}.left`),
        ...collectOperandStructureIssues(current.right, `${path}.right`),
      ];
    }

    case 'constant': {
      if (typeof current.value !== 'boolean') {
        return [
          {
            path,
            code: 'INVALID_CONSTANT_VALUE',
            message:
              `Constant condition at ${path} must have a boolean "value" ` +
              `(received: ${String(current.value)}).`,
          },
        ];
      }
      return [];
    }

    default:
      return [
        {
          path,
          code: 'UNKNOWN_NODE_TYPE',
          message:
            `Unknown rule node type "${String(current.type)}" at ${path}. ` +
            `Allowed: logical, comparison, trend, not, cross, constant.`,
        },
      ];
  }
}

/** Valide une ancre d'ordre : seules les ancres `INDICATOR` sont concernées. */
export function collectAnchorIssues(
  anchor: PriceAnchor | undefined,
  path: string,
): StrategyValidationIssue[] {
  if (!anchor) {
    return [
      {
        path,
        code: 'MISSING_ANCHOR',
        message:
          `Missing anchor at ${path}. An order has to say where it sits: ` +
          `${ANCHOR_SOURCES.join(', ')}.`,
        allowed: ANCHOR_SOURCES,
      },
    ];
  }

  const source = (anchor as { source?: unknown }).source;

  // Refusé, pas traduit. Une ancre `INDICATOR` était un `IndicatorOperand`
  // porté à plat ; la même chose s'écrit désormais comme une expression, et la
  // deviner ici ferait exactement le repli silencieux que ce dépôt proscrit.
  if (source === 'INDICATOR') {
    return [
      {
        path,
        code: 'RETIRED_INDICATOR_ANCHOR',
        message:
          `"INDICATOR" anchors were replaced by expressions at ${path}. ` +
          `An indicator is one operand among others, and keeping both was two ` +
          `ways of writing the same thing. Translate it explicitly: ` +
          `{ source: "INDICATOR", name: "bb", subField: "lower" } becomes ` +
          `{ source: "EXPRESSION", expression: { type: "indicator", name: "bb", subField: "lower" } }.`,
        allowed: ANCHOR_SOURCES,
      },
    ];
  }

  if (source === 'ENTRY' || source === 'MARKET') {
    return collectUnknownFieldIssues(anchor, anchorFieldsOf(source), path);
  }

  if (source !== 'EXPRESSION') {
    return [
      {
        path,
        code: 'UNKNOWN_ANCHOR_SOURCE',
        message:
          `Unknown anchor source "${String(source)}" at ${path}. ` +
          `Expected one of: ${ANCHOR_SOURCES.join(', ')}.`,
        allowed: ANCHOR_SOURCES,
      },
    ];
  }

  // Exactement la validation d'un opérande de règle : une ancre ambiguë ferait
  // un prix faux comme une condition ambiguë fait un signal faux.
  return [
    ...collectUnknownFieldIssues(anchor, anchorFieldsOf(source), path),
    ...collectOperandStructureIssues((anchor as ExpressionAnchor).expression, `${path}.expression`),
  ];
}

/**
 * La distance qui sépare l'ordre de son ancre.
 *
 * Toujours positive : le sens ne se configure pas, il découle du côté et de la
 * position. Une valeur négative demanderait un ordre **du mauvais côté** de son
 * ancre, ce qu'aucun appelant ne sait interpréter.
 */
export function collectDistanceIssues(
  distance: PriceDistance | undefined,
  path: string,
): StrategyValidationIssue[] {
  if (!distance) {
    return [
      {
        path,
        code: 'MISSING_DISTANCE',
        message:
          `Missing distance at ${path}. An order has to say how far from its ` +
          `anchor it sits: ${DISTANCE_UNITS.join(', ')}.`,
        allowed: DISTANCE_UNITS,
      },
    ];
  }

  const issues = collectUnknownFieldIssues(distance, PRICE_DISTANCE_FIELDS, path);
  const { unit, value } = distance as { unit?: unknown; value?: unknown };

  if (!(DISTANCE_UNITS as readonly string[]).includes(unit as string)) {
    issues.push({
      path: `${path}.unit`,
      code: 'UNKNOWN_DISTANCE_UNIT',
      message:
        `Unknown distance unit "${String(unit)}" at ${path}.unit. ` +
        `Expected one of: ${DISTANCE_UNITS.join(', ')}.`,
      allowed: DISTANCE_UNITS,
    });
  }

  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    issues.push({
      path: `${path}.value`,
      code: 'INVALID_DISTANCE_VALUE',
      message:
        `Distance value at ${path}.value must be a finite number above zero ` +
        `(received: ${String(value)}). A distance never carries a sign: the ` +
        `side of the order decides which way it goes.`,
    });
  }

  return issues;
}

/**
 * Les champs qu'une entrée ne doit plus porter, latente comme protectrice.
 *
 * Même raison que `RETIRED_TRAILING_MODE` : un champ abandonné se refuse
 * bruyamment, il ne se lit pas « au cas où ».
 */
function collectRetiredEntryFieldIssues(entry: unknown, path: string): StrategyValidationIssue[] {
  const record = asRecord(entry);
  if (!record || !('atrMultiplier' in record)) return [];

  return [
    {
      path: `${path}.atrMultiplier`,
      code: 'RETIRED_ATR_MULTIPLIER',
      message:
        `"atrMultiplier" was replaced by "distance" at ${path}. It was the ` +
        `only unit there was, which left no way to express a percentage stop. ` +
        `Translate it explicitly: atrMultiplier 1.5 becomes ` +
        `distance { unit: "ATR", value: 1.5 }.`,
      allowed: DISTANCE_UNITS,
    },
  ];
}

/**
 * Valide les arbres de règles présents, sans exiger qu'il y en ait.
 *
 * Tolérant par conception : une stratégie codée en dur
 * (`tol-langit-atr-v7-pro` et consorts) n'a légitimement aucune règle, et une
 * stratégie en cours de configuration peut n'avoir qu'un seul côté. `exit`
 * étant optionnel dans `SideRules`, son absence n'est pas non plus une
 * anomalie. Seul `entry` est obligatoire — et cette contrainte est portée par
 * le type, donc déjà satisfaite à la compilation pour tout appelant typé ; la
 * vérification qui suit ne protège que des données non typées venues du
 * réseau ou de la base.
 */
export function collectStrategyRulesIssues(
  rules: StrategyRules | undefined | null,
  path = 'rules',
): StrategyValidationIssue[] {
  if (!rules) return [];

  const sides = ['long', 'short'] as const;

  return sides.flatMap((side) => {
    const config = rules[side];
    if (!config) return [];

    return [
      ...collectRuleTreeIssues(config.entry, `${path}.${side}.entry`),
      ...(config.exit ? collectRuleTreeIssues(config.exit, `${path}.${side}.exit`) : []),
    ];
  });
}

/**
 * Variante stricte pour les chemins d'**exécution directe** (backtest, requête
 * d'analyse), où les règles sont la raison même de l'appel.
 *
 * Une stratégie sans `long` ni `short` n'a rien à évaluer :
 * `StrategyEngineService.execute` renverrait silencieusement un tableau de
 * signaux vide. Mieux vaut un rejet explicite qu'une réponse 200 vide qui
 * masque une requête mal formée.
 */
export function collectExecutableStrategyRulesIssues(
  rules: StrategyRules | undefined | null,
  path = 'rules',
): StrategyValidationIssue[] {
  if (!rules || (!rules.long && !rules.short)) {
    return [
      {
        path,
        code: 'EMPTY_STRATEGY_RULES',
        message:
          `Strategy at ${path} has neither "long" nor "short" rules: ` +
          `there is nothing to evaluate.`,
      },
    ];
  }

  return collectStrategyRulesIssues(rules, path);
}

/** Forme minimale acceptée en entrée : les données viennent de JSON, donc non typées. */
interface RawExpression {
  id?: unknown;
  operand?: unknown;
}

/**
 * Valide la liste `expressions` d'une requête d'analyse (Chart UI — voir
 * `ExpressionRequest` dans `trading-shared-types`) : cohérence référentielle
 * de chaque `operand` (réutilise `collectOperandStructureIssues`, la même
 * validation qu'un opérande de règle) et unicité de la clé de réponse
 * (`id` explicite, sinon `buildOperandKey(operand)`).
 *
 * Une expression dont l'opérande est déjà invalide n'entre pas dans le calcul
 * des clés dupliquées : `buildOperandKey` suppose un `Operand` structurellement
 * valide, l'appeler sur une donnée déjà rejetée ne produirait rien d'utile.
 */
export function collectExpressionIssues(
  expressions: readonly RawExpression[] | undefined | null,
  path = 'expressions',
): StrategyValidationIssue[] {
  if (!expressions || expressions.length === 0) return [];

  const issues: StrategyValidationIssue[] = [];
  const indicesByKey = new Map<string, number[]>();

  expressions.forEach((expr, index) => {
    const itemPath = `${path}[${index}]`;
    const hasId = expr?.id !== undefined;

    if (hasId && (typeof expr.id !== 'string' || expr.id.length === 0)) {
      issues.push({
        path: `${itemPath}.id`,
        code: 'INVALID_EXPRESSION_ID',
        message:
          `Expression id at ${itemPath}.id must be a non-empty string when ` +
          `present (received: ${String(expr?.id)}). Omit it entirely to ` +
          `derive the response key from the operand instead.`,
      });
      return;
    }

    const operandIssues = collectOperandStructureIssues(expr?.operand, `${itemPath}.operand`);
    if (operandIssues.length > 0) {
      issues.push(...operandIssues);
      return;
    }

    const key = hasId ? (expr.id as string) : buildOperandKey(expr!.operand as Operand);
    const indices = indicesByKey.get(key) ?? [];
    indices.push(index);
    indicesByKey.set(key, indices);
  });

  for (const [key, indices] of indicesByKey) {
    if (indices.length <= 1) continue;
    for (const index of indices) {
      const others = indices.filter((i) => i !== index).join(', ');
      issues.push({
        path: `${path}[${index}]`,
        code: 'DUPLICATE_EXPRESSION_KEY',
        message:
          `Expression at ${path}[${index}] resolves to response key "${key}", ` +
          `also produced by expression(s) at index ${others}. Give each a ` +
          `distinct explicit "id", or ensure their operands differ.`,
      });
    }
  }

  return issues;
}

/**
 * Valide le mode de suivi d'une protection.
 *
 * Deux refus, tous deux **fail-closed** — la paire est écartée du trading
 * plutôt que tradée sur une intention qu'on n'a pas comprise :
 *
 * - un `followMode` inconnu. Retomber sur `FIXED` poserait un stop immobile là
 *   où la configuration en demandait un qui suit, sans rien dire ;
 * - un `trailingMode` **résiduel**, le booléen que `followMode` remplace. Rien
 *   ne l'écrivait au moment du remplacement (2026-09-24), donc aucune migration
 *   silencieuse n'est justifiable : une configuration qui en porte un vient
 *   d'ailleurs, et son intention doit être traduite à la main ;
 * - un `tpsl` autre que `sl` ou `tp`. Le bot range les protections par ces deux
 *   mots exacts : une autre valeur n'entre dans aucun groupe, et la position
 *   reste sans ce stop ;
 * - une taille hors de ]0, 100]. Les **sommes**, elles, ne sont pas bornées
 *   ici : deux stops à 100 % sous des conditions contraires sont légitimes.
 */
function collectProtectiveEntryIssues(
  entry: Record<string, unknown>,
  path: string,
): StrategyValidationIssue[] {
  const issues = [
    ...collectUnknownFieldIssues(entry, PROTECTIVE_ENTRY_FIELDS, path, [
      'trailingMode',
      'atrMultiplier',
    ]),
    ...collectSwitchIssues(entry.enabled, `${path}.enabled`),
    ...collectSwitchIssues(entry.boundedByEntry, `${path}.boundedByEntry`),
  ];

  if (!TPSL_TYPES.includes(entry.tpsl as TpslType)) {
    issues.push(
      invalidFieldValue(entry.tpsl, `${path}.tpsl`, '"sl" or "tp", in lower case', TPSL_TYPES),
    );
  }

  if (!isValidSizePercent(entry.sizePercent)) {
    issues.push(
      invalidFieldValue(
        entry.sizePercent,
        `${path}.sizePercent`,
        `a number above 0 and at most ${MAX_SIZE_PERCENT}, the share of the position it closes`,
      ),
    );
  }

  const mode = entry.followMode;
  if (mode !== undefined && !FOLLOW_MODES.includes(mode as FollowMode)) {
    issues.push({
      path: `${path}.followMode`,
      code: 'UNKNOWN_FOLLOW_MODE',
      message:
        `Unknown followMode "${String(mode)}" at ${path}. ` +
        `Expected one of: ${FOLLOW_MODES.join(', ')}.`,
      allowed: FOLLOW_MODES,
    });
  }

  if ('trailingMode' in entry) {
    issues.push({
      path: `${path}.trailingMode`,
      code: 'RETIRED_TRAILING_MODE',
      message:
        `"trailingMode" was replaced by "followMode" at ${path}. ` +
        `Its ratchet was read in the trade's direction, which tightened a stop ` +
        `but pushed a take-profit away. Translate it explicitly: ` +
        `trailingMode true becomes followMode "TIGHTEN_ONLY", ` +
        `trailingMode false or absent becomes followMode "FIXED".`,
      allowed: FOLLOW_MODES,
    });
  }

  return issues;
}

/**
 * L'ancienne forme, refusée en bloc : `rules`, `latent` ou `protective` à plat
 * sur la stratégie, ou `exitBehavior` sur la paire.
 *
 * Refusée plutôt que lue « au cas où » : une stratégie qui porte les deux
 * formes n'a pas d'interprétation sûre, et lire l'ancienne en silence ferait
 * vivre deux modèles. Elle se traduit par `migrateLegacyPair`, qui dit ce
 * qu'il a fait. Une seule anomalie, et rien d'autre : valider le reste d'un
 * objet qu'on refuse en bloc ne ferait que du bruit.
 */
function collectLegacyShapeIssues(
  pair: Record<string, unknown> | null,
  strategy: Record<string, unknown> | null,
  path: string,
): StrategyValidationIssue[] {
  // La détection vit avec la migration (`legacyShapeMarks`), pour que les deux
  // ne divergent jamais sur ce qui est « l'ancienne forme ».
  const fields = legacyShapeMarks(pair ?? { strategy });
  if (fields.length === 0) return [];

  return [
    {
      path,
      code: 'LEGACY_STRATEGY_SHAPE',
      message:
        `The strategy at ${path} uses the shape retired in 0.36.0 (${fields.join(', ')}). ` +
        `A strategy is now arranged by side: long and short each carry their signals, ` +
        `latent entries and protections, and exitBehavior belongs to the strategy. ` +
        `Translate it with migrateLegacyPair, which reports every change it makes.`,
    },
  ];
}

const EXIT_BEHAVIORS = [
  'STRATEGY_SIGNAL',
  'EXIT_ON_PROFIT_ONLY',
  'NEVER',
] as const satisfies readonly ExitBehavior[];

const TPSL_TYPES = ['sl', 'tp'] as const satisfies readonly TpslType[];

/**
 * Un comportement de sortie absent ou inconnu est refusé : y substituer le
 * défaut ferait sortir, ou retenir, une position autrement que demandé.
 */
function collectExitBehaviorIssues(value: unknown, path: string): StrategyValidationIssue[] {
  if (EXIT_BEHAVIORS.includes(value as ExitBehavior)) return [];
  return [
    {
      path,
      code: 'UNKNOWN_EXIT_BEHAVIOR',
      message:
        value === undefined
          ? `Missing exitBehavior at ${path}: a strategy must say when a signal exit is accepted.`
          : `Unknown exitBehavior "${String(value)}" at ${path}.`,
      allowed: EXIT_BEHAVIORS,
    },
  ];
}

/**
 * L'ancre, la distance, la condition et les champs retirés d'une entrée,
 * latente ou protectrice. `condition` absente signifie « toujours applicable »
 * (voir `StrategyEngineService.evaluateCondition`) : ce n'est pas une anomalie.
 *
 * Toute autre valeur doit être une règle. `condition: false` était lu comme une
 * absence, et posait donc toujours l'ordre qu'il semblait éteindre.
 */
function collectOrderEntryIssues(entry: unknown, path: string): StrategyValidationIssue[] {
  const record = asRecord(entry);
  const issues: StrategyValidationIssue[] = [
    ...collectAnchorIssues(record?.anchor as PriceAnchor | undefined, `${path}.anchor`),
    ...collectDistanceIssues(record?.distance as PriceDistance | undefined, `${path}.distance`),
    ...collectRetiredEntryFieldIssues(entry, path),
  ];
  if (!isAbsent(record?.condition)) {
    issues.push(...collectRuleTreeIssues(record.condition as RawNode, `${path}.condition`));
  }
  return issues;
}

/**
 * Les deux refus propres à une entrée latente :
 *
 * - un `side` résiduel. Le côté est désormais celui de la `StrategySide` qui la
 *   porte ; un `side` contraire serait ignoré en silence ;
 * - un déclencheur (`trigger_market`, `trigger_limit`). Il passe par la route
 *   des protections, où le gateway force `reduceOnly` : sans position, il ne
 *   peut rien ouvrir, et rien ne le dirait. Voir
 *   `nest-trading-bot/docs/known-gaps.md`, « Une entrée latente à déclencheur
 *   ne peut rien ouvrir ».
 */
function collectLatentEntryIssues(
  record: Record<string, unknown>,
  side: StrategySideKey,
  path: string,
): StrategyValidationIssue[] {
  const issues = [
    ...collectUnknownFieldIssues(record, LATENT_ENTRY_FIELDS, path, ['side', 'atrMultiplier']),
    ...collectSwitchIssues(record.enabled, `${path}.enabled`),
  ];

  if ('side' in record) {
    issues.push({
      path: `${path}.side`,
      code: 'RETIRED_LATENT_SIDE',
      message:
        `"side" was retired from latent entries in 0.36.0 (found at ${path}). ` +
        `An entry takes the side of the strategy half that carries it, here "${side}": ` +
        `move it under the right side and remove the field.`,
    });
  }

  if (record.orderType !== 'limit') {
    issues.push({
      path: `${path}.orderType`,
      code: 'UNSUPPORTED_LATENT_ORDER_TYPE',
      message:
        `Latent entry at ${path} has orderType "${String(record.orderType)}". ` +
        `Only "limit" can open a position today: a trigger is placed reduce-only by the gateway ` +
        `and could never enter.`,
      allowed: ['limit'],
    });
  }

  return issues;
}

/**
 * ============================================================================
 * 📐 CE QU'UN CÔTÉ PEUT METTRE AU CARNET
 *
 * Un latent prend `sizePercent` du capital alloué à la paire (`ratio`). Entre
 * deux passages, rien n'annule les autres latents d'un côté : une bougie qui
 * les traverse tous les remplit tous, avant que la règle « en position »
 * n'annule le reste (`nest-trading-bot/docs/known-gaps.md`, « Deux latents d'un
 * même côté s'annulaient l'un l'autre »). Le pire cas d'un côté est donc la
 * **somme** de ce qui est au carnet. Décidé le 2026-11-27 : elle ne dépasse pas
 * l'allocation, soit 100 %.
 *
 * Ce qui est au carnet ne se sait qu'au passage, dès qu'une condition s'en mêle :
 * deux latents de 100 % aux conditions contraires n'y sont jamais ensemble. La
 * validation ne refuse donc que ce qui est **toujours** de trop, les latents
 * sans condition (décidé le 2026-12-30 ; avant, tous comptaient).
 *
 * ⚠️ Le reste est à la charge de qui pose les ordres : à chaque passage, servir
 * les latents dont la condition est vraie dans l'ordre de la liste, sans dépasser
 * 100 % en tout. Un bot qui prend cette version **sans** cette borne peut engager
 * plusieurs fois l'allocation sur une seule bougie.
 *
 * Deux refus :
 *
 * - `INVALID_LATENT_SIZE` — une taille absente, non finie, nulle, négative ou
 *   au-delà de 100. Le bot lisait une taille absente comme 100 % : un défaut
 *   qui engage tout le capital ne se suppose pas ;
 * - `LATENT_SIZE_OVER_ALLOCATION` — les latents actifs et **sans condition** d'un
 *   côté dépassent 100 % ensemble. Un latent éteint n'est pas posé : il ne compte
 *   pas, comme une protection éteinte dans la somme que l'app contrôle.
 *
 * Les deux côtés se bornent séparément : un long et un short ne s'additionnent
 * pas, le premier rempli fait annuler l'autre au passage suivant, et le second
 * réduirait la position plutôt que de la faire grandir.
 * ============================================================================
 */
const MAX_SIDE_LATENT_PERCENT = 100;
const MAX_SIZE_PERCENT = 100;

/** La part d'un ordre, latent (du capital alloué) ou protecteur (de la position). */
function isValidSizePercent(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_SIZE_PERCENT
  );
}

function collectLatentSizeIssues(
  latent: readonly unknown[],
  sidePath: string,
): StrategyValidationIssue[] {
  const issues: StrategyValidationIssue[] = [];
  let alwaysPlaced = 0;

  latent.forEach((entry, index) => {
    const record = asRecord(entry);
    if (!record) return; // déjà refusé en bloc
    const size = record.sizePercent;
    if (!isValidSizePercent(size)) {
      issues.push({
        path: `${sidePath}.latent[${index}].sizePercent`,
        code: 'INVALID_LATENT_SIZE',
        message:
          `Latent entry at ${sidePath}.latent[${index}] has sizePercent ${String(size)}: ` +
          `it must be a number above 0 and at most ${MAX_SIZE_PERCENT}, ` +
          `the share of the pair's allocated capital the order engages.`,
      });
      return;
    }
    if (isActiveEntry(entry) && isAbsent(record.condition)) alwaysPlaced += size;
  });

  if (alwaysPlaced > MAX_SIDE_LATENT_PERCENT) {
    issues.push({
      path: `${sidePath}.latent`,
      code: 'LATENT_SIZE_OVER_ALLOCATION',
      message:
        `The active latent entries without a condition at ${sidePath}.latent engage ` +
        `${Math.round(alwaysPlaced * 100) / 100} % of the pair's allocated capital together: ` +
        `at most ${MAX_SIDE_LATENT_PERCENT} %. They would always rest on the book together, ` +
        `and a candle that crosses them all fills them all. An entry with a condition is not counted.`,
    });
  }

  return issues;
}

/** Une entrée compte si elle n'est pas désactivée : `enabled` absent vaut actif. */
function isActiveEntry(entry: unknown): boolean {
  return asRecord(entry)?.enabled !== false;
}

/**
 * Valide l'intégralité d'une stratégie : sa forme, son comportement de sortie,
 * et pour chaque côté ses règles de signal, ses entrées latentes et ses
 * protections. Un champ que rien ne lit est refusé à chaque étage
 * (`UNKNOWN_FIELD`, voir `strategy-fields.ts`), comme une valeur qui serait lue
 * de travers (`INVALID_FIELD_VALUE`).
 *
 * Elle ne doit **jamais lever**, quoi qu'on lui donne : le bot l'appelle paire
 * par paire au début d'un passage, et une exception y arrêterait toutes les
 * paires, protections comprises.
 *
 * `settings` n'est volontairement pas validé. Cette fonction est fail-closed —
 * une anomalie écarte la paire du trading (voir `rejectUntradablePairs` dans
 * nest-trading-bot) — et aucun consommateur ne lit encore `settings` : rejeter
 * une stratégie pour un réglage sans effet couperait le trading au nom d'un
 * champ inerte. À valider le jour où une stratégie l'exploite réellement.
 *
 * Les données viennent du réseau ou de la base : chaque champ est relu comme
 * non typé, le type `IExchangeStrategy` ne décrivant que ce qu'un écrivain à
 * jour produit.
 */
export function collectStrategyIssues(
  strategy: IExchangeStrategy | undefined | null,
  path = 'strategy',
): StrategyValidationIssue[] {
  return collectStrategyIssuesOf(null, strategy, path);
}

function collectStrategyIssuesOf(
  pair: Record<string, unknown> | null,
  strategy: IExchangeStrategy | undefined | null,
  path: string,
): StrategyValidationIssue[] {
  const raw = asRecord(strategy);
  if (!raw) {
    return [
      ...(isAbsent(strategy) ? [] : [invalidFieldValue(strategy, path, 'an object')]),
      ...collectLegacyShapeIssues(pair, null, path),
    ];
  }

  const legacy = collectLegacyShapeIssues(pair, raw, path);
  if (legacy.length > 0) return legacy;

  const issues = [
    ...collectUnknownFieldIssues(raw, STRATEGY_FIELDS, path),
    ...collectExitBehaviorIssues(raw.exitBehavior, `${path}.exitBehavior`),
  ];
  const isRulesStrategy = raw.shortname === RULES_STRATEGY_SHORTNAME;
  let canAct = !isRulesStrategy; // une stratégie codée en dur décide par son code

  for (const side of STRATEGY_SIDE_KEYS) {
    const sidePath = `${path}.${side}`;
    const half = asRecord(raw[side]);
    if (!half) {
      if (!isAbsent(raw[side])) issues.push(invalidFieldValue(raw[side], sidePath, 'an object'));
      continue;
    }
    issues.push(...collectUnknownFieldIssues(half, STRATEGY_SIDE_FIELDS, sidePath));

    const signals = asRecord(half.signals);
    if (half.signals !== undefined) {
      if (!signals || typeof signals.enabled !== 'boolean') {
        issues.push({
          path: `${sidePath}.signals`,
          code: 'INVALID_SIDE_SIGNALS',
          message:
            `Signals at ${sidePath}.signals must be an object with a boolean "enabled": ` +
            `disabled rules never enter nor exit, and that must be said, not guessed.`,
        });
      } else if (!isRulesStrategy) {
        issues.push({
          path: `${sidePath}.signals`,
          code: 'SIGNALS_ON_CODED_STRATEGY',
          message:
            `Strategy "${String(raw.shortname)}" decides in code: the signals at ` +
            `${sidePath}.signals would be ignored. Only "${RULES_STRATEGY_SHORTNAME}" runs signal rules.`,
        });
      } else {
        issues.push(
          ...collectUnknownFieldIssues(signals, SIDE_SIGNALS_FIELDS, `${sidePath}.signals`),
          ...collectRuleTreeIssues(signals.entry as RawNode, `${sidePath}.signals.entry`),
        );
        if (!isAbsent(signals.exit)) {
          issues.push(
            ...collectRuleTreeIssues(signals.exit as RawNode, `${sidePath}.signals.exit`),
          );
        }
        if (signals.enabled === true) canAct = true;
      }
    }

    const collectEntries = (
      list: unknown,
      listPath: string,
      collect: (entry: Record<string, unknown>, path: string) => StrategyValidationIssue[],
    ): void => {
      if (isAbsent(list)) return;
      if (!Array.isArray(list)) {
        issues.push(invalidFieldValue(list, listPath, 'a list of entries'));
        return;
      }
      list.forEach((value: unknown, index) => {
        const entryPath = `${listPath}[${index}]`;
        const entry = asRecord(value);
        if (!entry) {
          issues.push(invalidFieldValue(value, entryPath, 'an object'));
          return;
        }
        issues.push(...collectOrderEntryIssues(entry, entryPath), ...collect(entry, entryPath));
        if (isActiveEntry(entry)) canAct = true;
      });
    };

    collectEntries(half.latent, `${sidePath}.latent`, (entry, entryPath) =>
      collectLatentEntryIssues(entry, side, entryPath),
    );
    if (Array.isArray(half.latent)) issues.push(...collectLatentSizeIssues(half.latent, sidePath));
    collectEntries(half.protective, `${sidePath}.protective`, collectProtectiveEntryIssues);
  }

  if (!canAct) {
    issues.push({
      path,
      code: 'NOTHING_CAN_ACT',
      message:
        `The strategy at ${path} can neither open nor protect a position: no side has ` +
        `enabled signals, an active latent entry or an active protection.`,
    });
  }

  return issues;
}

/**
 * Valide la stratégie attachée à une paire, et la paire elle-même pour ce qui
 * la concerne : un `exitBehavior` resté sur la paire est l'ancienne forme.
 */
export function collectPairIssues(pair: IExchangePair): StrategyValidationIssue[] {
  return collectStrategyIssuesOf(asRecord(pair), pair.strategy, `${pair.name}.strategy`);
}

/** Rend un ensemble d'anomalies lisible sur une seule ligne de log. */
export function formatStrategyIssues(issues: readonly StrategyValidationIssue[]): string {
  return issues.map((issue) => `[${issue.code}] ${issue.path}: ${issue.message}`).join(' | ');
}

/**
 * Sous-ensemble de `StrategyValidationIssue` destiné à traverser une
 * frontière HTTP. `indicator` / `subField` sont typés `unknown` — des détails
 * de diagnostic interne (voir `validateIndicatorOperand`), pas des valeurs
 * qu'un client peut exploiter tel quel.
 */
export type PublicStrategyValidationIssue = Pick<
  StrategyValidationIssue,
  'code' | 'path' | 'message' | 'allowed'
>;

/**
 * Réponse d'une validation de stratégie, telle qu'exposée à un client (ex:
 * `POST /exchanges/strategies/validate` dans nest-trading-bot).
 */
export interface StrategyValidationResult {
  valid: boolean;
  issues: PublicStrategyValidationIssue[];
}

/**
 * Construit l'enveloppe `StrategyValidationResult` à partir d'un ensemble
 * d'anomalies. Point d'application unique de la troncature vers
 * `PublicStrategyValidationIssue`, pour que chaque consommateur HTTP (bot,
 * app mobile) expose exactement les mêmes champs sans redéfinir la liste.
 */
export function toStrategyValidationResult(
  issues: readonly StrategyValidationIssue[],
): StrategyValidationResult {
  return {
    valid: issues.length === 0,
    issues: issues.map(({ code, path, message, allowed }) => ({
      code,
      path,
      message,
      allowed,
    })),
  };
}
