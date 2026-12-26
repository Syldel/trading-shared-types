import type {
  AnchorSource,
  ExpressionAnchor,
  IExchangeStrategy,
  LatentOrderEntry,
  PriceAnchor,
  PriceDistance,
  ProtectiveOrderEntry,
  SideSignals,
  StrategySide,
} from '../exchange/exchange-config.interface.js';
import { INDICATOR_REGISTRY } from '../indicators/indicator-registry.js';
import { isIndicatorName, isMultiLineIndicator } from '../indicators/indicator-subfields.js';
import type { Operand, RuleNode } from './strategy-engine.type.js';
import type { StrategyValidationIssue } from './strategy-validation.js';

/**
 * ============================================================================
 * 🔎 LES CHAMPS QU'UNE STRATÉGIE PEUT PORTER
 *
 * Presque tout champ facultatif d'une stratégie a un sens quand il manque : une période absente
 * vaut celle du registre, une condition absente vaut « toujours », `enabled` absent vaut actif. Un
 * champ mal nommé n'est donc pas neutre, il fait appliquer ce défaut à la place de ce qui était
 * demandé, et rien ne le dit.
 *
 * Mesuré en réel le 2026-12-24 : une stratégie écrivait `params: { period: 21 }` là où le contrat
 * attend `period: 21`. Le bot a tradé une EMA 9, valide de bout en bout. La validation refuse donc
 * tout champ qu'elle ne connaît pas (`UNKNOWN_FIELD`), partout sauf dans `settings`, dont les noms
 * appartiennent à chaque stratégie codée.
 *
 * ⚠️ Chaque liste est un `Record` sur les clés du type qu'elle décrit : un champ ajouté au type sans
 * l'être ici ne compile pas. Sans cela, il serait refusé à la première stratégie qui s'en sert.
 * ============================================================================
 */
type FieldsOf<T> = Readonly<Record<keyof T, true>>;

type PlainOperandType = Exclude<Operand['type'], 'indicator'>;

const OPERAND_FIELDS: {
  readonly [K in PlainOperandType]: FieldsOf<Extract<Operand, { type: K }>>;
} = {
  price: { type: true, field: true, offset: true },
  number: { type: true, value: true },
  arith: { type: true, operator: true, left: true, right: true },
  transform: { type: true, kind: true, period: true, source: true, offset: true },
  fn: { type: true, kind: true, args: true },
};

const RULE_NODE_FIELDS: {
  readonly [K in RuleNode['type']]: FieldsOf<Extract<RuleNode, { type: K }>>;
} = {
  logical: { type: true, operator: true, conditions: true, label: true },
  comparison: { type: true, left: true, operator: true, right: true },
  trend: { type: true, target: true, direction: true, period: true, mode: true },
  not: { type: true, condition: true },
  cross: { type: true, left: true, right: true, direction: true },
  constant: { type: true, value: true },
};

/** Par source : une `expression` sous `ENTRY` ou `MARKET` ne serait lue par personne. */
const PLAIN_ANCHOR_FIELDS: FieldsOf<Exclude<PriceAnchor, ExpressionAnchor>> = { source: true };
const EXPRESSION_ANCHOR_FIELDS: FieldsOf<ExpressionAnchor> = { source: true, expression: true };

const ANCHOR_FIELDS: Readonly<Record<AnchorSource, readonly string[]>> = {
  MARKET: Object.keys(PLAIN_ANCHOR_FIELDS),
  ENTRY: Object.keys(PLAIN_ANCHOR_FIELDS),
  EXPRESSION: Object.keys(EXPRESSION_ANCHOR_FIELDS),
};

const STRATEGY: FieldsOf<IExchangeStrategy> = {
  name: true,
  shortname: true,
  description: true,
  settings: true,
  exitBehavior: true,
  long: true,
  short: true,
};
const SIDE: FieldsOf<StrategySide> = { signals: true, latent: true, protective: true };
const SIGNALS: FieldsOf<SideSignals> = { enabled: true, entry: true, exit: true };
const LATENT: FieldsOf<LatentOrderEntry> = {
  enabled: true,
  orderType: true,
  anchor: true,
  condition: true,
  distance: true,
  sizePercent: true,
};
const PROTECTIVE: FieldsOf<ProtectiveOrderEntry> = {
  enabled: true,
  tpsl: true,
  anchor: true,
  condition: true,
  distance: true,
  sizePercent: true,
  followMode: true,
  boundedByEntry: true,
};
const DISTANCE: FieldsOf<PriceDistance> = { unit: true, value: true };

export const STRATEGY_FIELDS: readonly string[] = Object.keys(STRATEGY);
export const STRATEGY_SIDE_FIELDS: readonly string[] = Object.keys(SIDE);
export const SIDE_SIGNALS_FIELDS: readonly string[] = Object.keys(SIGNALS);
export const LATENT_ENTRY_FIELDS: readonly string[] = Object.keys(LATENT);
export const PROTECTIVE_ENTRY_FIELDS: readonly string[] = Object.keys(PROTECTIVE);
export const PRICE_DISTANCE_FIELDS: readonly string[] = Object.keys(DISTANCE);

export function anchorFieldsOf(source: AnchorSource): readonly string[] {
  return ANCHOR_FIELDS[source];
}

/**
 * Les champs d'un opérande, ou `null` si son type ou son indicateur est inconnu : ce qu'on ne
 * reconnaît pas est déjà signalé, et rien ne dit quels champs il porterait.
 *
 * Les paramètres d'un indicateur viennent du registre, jamais d'une liste recopiée.
 */
export function operandFieldsOf(operand: Readonly<Record<string, unknown>>): string[] | null {
  const { type, name } = operand;

  if (type === 'indicator') {
    if (!isIndicatorName(name)) return null;
    return [
      'type',
      'name',
      ...INDICATOR_REGISTRY[name].parameters.map((parameter) => parameter.name),
      ...(isMultiLineIndicator(name) ? ['subField'] : []),
      'offset',
    ];
  }

  return fieldsByType(OPERAND_FIELDS, type);
}

/** Les champs d'un nœud de règle, ou `null` si son type est inconnu. */
export function ruleNodeFieldsOf(type: unknown): string[] | null {
  return fieldsByType(RULE_NODE_FIELDS, type);
}

function fieldsByType(
  fields: Readonly<Record<string, Readonly<Record<string, true>>>>,
  type: unknown,
): string[] | null {
  // `hasOwn` : le type vient d'un JSON, et `"constructor"` existe sur tout objet.
  if (typeof type !== 'string' || !Object.hasOwn(fields, type)) return null;
  return Object.keys(fields[type]!);
}

/**
 * Une anomalie par champ que rien ne lit.
 *
 * `reportedElsewhere` : les champs qui ont déjà leur propre refus, plus précis (`side` ou
 * `atrMultiplier`, avec leur traduction). Les signaler ici aussi dirait deux fois la même chose.
 *
 * Un champ présent mais `undefined` ne compte pas : il disparaît dès que l'objet passe en JSON.
 */
export function collectUnknownFieldIssues(
  node: unknown,
  allowed: readonly string[] | null,
  path: string,
  reportedElsewhere: readonly string[] = [],
): StrategyValidationIssue[] {
  if (allowed === null || !node || typeof node !== 'object') return [];

  return Object.entries(node)
    .filter(
      ([field, value]) =>
        value !== undefined && !allowed.includes(field) && !reportedElsewhere.includes(field),
    )
    .map(([field]) => ({
      path: `${path}.${field}`,
      code: 'UNKNOWN_FIELD',
      allowed,
      message:
        `Unknown field ${JSON.stringify(field)} at ${path}. Nothing reads it, so what it asks for ` +
        `would be silently ignored. Allowed there: ${allowed.join(', ')}.`,
    }));
}
