import { describe, expect, it } from '@jest/globals';
import type {
  IExchangePair,
  IExchangeStrategy,
  LatentOrderEntry,
  ProtectiveOrderEntry,
} from '../exchange/exchange-config.interface.js';
import { INDICATOR_DEFAULTS } from '../indicators/indicator-defaults.js';
import { INDICATOR_REGISTRY } from '../indicators/indicator-registry.js';
import type { IndicatorName, IndicatorOperand } from '../indicators/indicator-request.types.js';
import { getIndicatorSubFieldNames } from '../indicators/indicator-subfields.js';
import type { LogicalGroup, Operand } from './strategy-engine.type.js';
import {
  collectExpressionIssues,
  collectOperandStructureIssues,
  collectPairIssues,
  collectRuleTreeIssues,
  collectStrategyIssues,
} from './strategy-validation.js';

const EMA: Operand = { type: 'indicator', name: 'ema', period: 21 };
const CLOSE: Operand = { type: 'price', field: 'close' };
const RULE: LogicalGroup = {
  type: 'logical',
  operator: 'AND',
  conditions: [{ type: 'comparison', left: CLOSE, operator: 'GT', right: EMA }],
};
const LATENT: LatentOrderEntry = {
  orderType: 'limit',
  anchor: { source: 'MARKET' },
  distance: { unit: 'ATR', value: 1 },
  sizePercent: 100,
};
const STOP: ProtectiveOrderEntry = {
  tpsl: 'sl',
  anchor: { source: 'ENTRY' },
  distance: { unit: 'ATR', value: 1 },
  sizePercent: 100,
};
const STRATEGY: IExchangeStrategy = {
  name: 'Rules',
  shortname: 'advanced-rules',
  exitBehavior: 'STRATEGY_SIGNAL',
  long: { signals: { enabled: true, entry: RULE }, latent: [LATENT], protective: [STOP] },
};

/** La même stratégie, avec un champ de plus à l'endroit nommé (`long.latent.0.distance`). */
const withExtra = (where: string, extra: Record<string, unknown>): IExchangeStrategy => {
  const copy = structuredClone(STRATEGY);
  const target = where
    .split('.')
    .filter(Boolean)
    .reduce<Record<string, unknown>>(
      (node, key) => node[key] as Record<string, unknown>,
      copy as unknown as Record<string, unknown>,
    );
  Object.assign(target, extra);
  return copy;
};
const found = (strategy: IExchangeStrategy) =>
  collectStrategyIssues(strategy).map(({ code, path }) => [code, path]);

describe('a field nothing reads', () => {
  /**
   * Le cas réel du 2026-12-24 : la période était rangée dans un `params` que rien ne lit, la stratégie
   * était « valide », et le bot a tradé une EMA 9 au lieu d'une EMA 21.
   */
  it('refuses the misplaced period that turned an EMA 21 into an EMA 9', () => {
    const issues = collectOperandStructureIssues(
      { type: 'indicator', name: 'ema', params: { period: 21 } },
      'long.entry.right',
    );

    expect(issues).toEqual([
      {
        path: 'long.entry.right.params',
        code: 'UNKNOWN_FIELD',
        allowed: ['type', 'name', 'period', 'offset'],
        message:
          'Unknown field "params" at long.entry.right. Nothing reads it, so what it asks for would ' +
          'be silently ignored. Allowed there: type, name, period, offset.',
      },
    ]);
  });

  it('accepts the strategy these cases start from', () => {
    expect(found(STRATEGY)).toEqual([]);
  });

  // Chacun de ces champs laisserait un défaut s'appliquer sans un mot : une entrée posée sans sa
  // condition, une entrée éteinte qui reste active, un stop qui ne suit plus rien.
  it.each([
    ['', 'exitBehaviour', 'NEVER'],
    ['long', 'protections', []],
    ['long.signals', 'exits', RULE],
    ['long.signals.entry', 'name', 'Breakout'],
    ['long.signals.entry.conditions.0', 'offset', 1],
    ['long.signals.entry.conditions.0.left', 'ofset', 1],
    ['long.latent.0', 'conditions', RULE],
    ['long.latent.0', 'enable', false],
    ['long.latent.0.anchor', 'offset', 1],
    ['long.latent.0.distance', 'period', 21],
    ['long.protective.0', 'followmode', 'TIGHTEN_ONLY'],
    ['long.protective.0', 'boundByEntry', true],
    ['long.protective.0.anchor', 'offset', 1],
    ['long.protective.0.distance', 'period', 21],
  ])('is refused in "%s": %s', (where, field, value) => {
    const path = ['strategy', ...where.split('.').filter(Boolean), field]
      .join('.')
      .replace(/\.(\d+)/g, '[$1]');

    expect(found(withExtra(where, { [field]: value }))).toEqual([['UNKNOWN_FIELD', path]]);
  });

  it('is refused on every kind of rule node', () => {
    const nodes = [
      { type: 'logical', operator: 'OR', conditions: [RULE] },
      { type: 'comparison', left: CLOSE, operator: 'GT', right: EMA },
      { type: 'trend', target: EMA, direction: 'UP', period: 3 },
      { type: 'not', condition: RULE },
      { type: 'cross', left: CLOSE, right: EMA, direction: 'UP' },
      { type: 'constant', value: true },
    ];

    for (const node of nodes) {
      expect(collectRuleTreeIssues(node, 'r')).toEqual([]);
      expect(collectRuleTreeIssues({ ...node, extra: 1 }, 'r')).toMatchObject([
        { code: 'UNKNOWN_FIELD', path: 'r.extra' },
      ]);
    }
  });

  it('is refused on every kind of operand', () => {
    const operands = [
      CLOSE,
      EMA,
      { type: 'number', value: 1 },
      { type: 'arith', operator: 'ADD', left: CLOSE, right: EMA },
      { type: 'transform', kind: 'slope', source: EMA },
      { type: 'fn', kind: 'min', args: [CLOSE, EMA] },
    ];

    for (const operand of operands) {
      expect(collectOperandStructureIssues(operand, 'o')).toEqual([]);
      expect(collectOperandStructureIssues({ ...operand, extra: 1 }, 'o')).toMatchObject([
        { code: 'UNKNOWN_FIELD', path: 'o.extra' },
      ]);
    }
  });

  it('is found however deep the operand sits', () => {
    const stray = { type: 'indicator', name: 'rsi', length: 7 };
    const deep = {
      type: 'arith',
      operator: 'SUB',
      left: { type: 'fn', kind: 'max', args: [CLOSE, stray] },
      right: { type: 'transform', kind: 'slope', source: stray },
    };

    expect(collectOperandStructureIssues(deep, 'o').map((issue) => issue.path)).toEqual([
      'o.left.args[1].length',
      'o.right.source.length',
    ]);
  });

  it('is named once per field, beside the other issues of the same node', () => {
    const issues = collectOperandStructureIssues(
      { type: 'price', field: 'close', offset: -1, a: 1, b: 2 },
      'o',
    );

    expect(issues.map(({ code, path }) => [code, path])).toEqual([
      ['UNKNOWN_FIELD', 'o.a'],
      ['UNKNOWN_FIELD', 'o.b'],
      ['INVALID_OFFSET', 'o'],
    ]);
  });

  it('also refuses the pair, and an expression of the chart', () => {
    const pair: IExchangePair = {
      name: 'xyz:BRENTOIL',
      ratio: 20,
      interval: '15',
      strategy: withExtra('long.latent.0', { enable: false }),
    };

    expect(collectPairIssues(pair)).toMatchObject([
      { code: 'UNKNOWN_FIELD', path: 'xyz:BRENTOIL.strategy.long.latent[0].enable' },
    ]);
    expect(collectExpressionIssues([{ operand: { ...EMA, length: 21 } }])).toMatchObject([
      { code: 'UNKNOWN_FIELD', path: 'expressions[0].operand.length' },
    ]);
  });
});

describe('what stays accepted', () => {
  it('takes every field of the contract at once', () => {
    const everything: IExchangeStrategy = {
      name: 'Everything',
      shortname: 'advanced-rules',
      description: 'Each optional field, written',
      settings: { atrPeriod: 10 },
      exitBehavior: 'EXIT_ON_PROFIT_ONLY',
      short: {
        signals: {
          enabled: false,
          entry: {
            type: 'logical',
            operator: 'OR',
            label: 'Breakout',
            conditions: [
              {
                type: 'trend',
                target: { ...EMA, offset: 1 },
                direction: 'UP',
                period: 3,
                mode: 'NET',
              },
              {
                type: 'comparison',
                left: { type: 'transform', kind: 'zscore', period: 20, source: CLOSE, offset: 1 },
                operator: 'LT',
                right: { type: 'number', value: 1 },
              },
            ],
          },
          exit: RULE,
        },
        latent: [
          {
            ...LATENT,
            enabled: true,
            condition: RULE,
            anchor: { source: 'EXPRESSION', expression: EMA },
          },
        ],
        protective: [
          { ...STOP, enabled: true, condition: RULE, followMode: 'FREE', boundedByEntry: true },
        ],
      },
    };

    expect(found(everything)).toEqual([]);
  });

  /** Ses noms appartiennent à chaque stratégie codée : rien ici ne peut les connaître. */
  it('leaves the names of the settings free', () => {
    expect(found({ ...STRATEGY, settings: { anythingAtAll: 1 } })).toEqual([]);
  });

  /** Un champ `undefined` disparaît en JSON ; un `null`, lui, voyage. */
  it('counts a field left undefined as absent, not one set to null', () => {
    expect(collectOperandStructureIssues({ ...EMA, params: undefined }, 'o')).toEqual([]);
    expect(collectOperandStructureIssues({ ...EMA, params: null }, 'o')).toHaveLength(1);
  });

  /**
   * Le tableau est typé sur `IndicatorOperand` : un paramètre ajouté au type sans l'être ici ne compile
   * pas, et le test tombe s'il manque au registre. Il serait sinon refusé dès qu'une stratégie l'écrit.
   */
  it('knows every parameter the operand type declares, for every indicator', () => {
    type OperandNamed<O, N> = O extends { name: infer M } ? (N extends M ? O : never) : never;
    type ParametersOf<N> = Exclude<keyof OperandNamed<IndicatorOperand, N>, 'name' | 'subField'>;
    const declared: { [N in IndicatorName]: Record<ParametersOf<N>, true> } = {
      ema: { period: true },
      sma: { period: true },
      hma: { period: true },
      rsi: { period: true },
      atr: { period: true },
      sd: { period: true },
      chop: { period: true },
      adx: { period: true },
      obv: {},
      macd: { fastPeriod: true, slowPeriod: true, signalPeriod: true },
      ichimoku: { conversionPeriod: true, basePeriod: true, spanPeriod: true, displacement: true },
      bb: { period: true, stdDev: true },
      bbw: { period: true, stdDev: true },
      bbp: { period: true, stdDev: true },
      supertrend: { period: true, multiplier: true },
      keltner: { period: true, multiplier: true },
      donchian: { period: true },
      stochrsi: { rsiPeriod: true, stochasticPeriod: true, kPeriod: true, dPeriod: true },
      pivotpoints: { pivotType: true },
    };

    for (const [name, parameters] of Object.entries(declared)) {
      const registered = INDICATOR_REGISTRY[name as IndicatorName].parameters.map((p) => p.name);
      expect([name, ...registered.sort()]).toEqual([name, ...Object.keys(parameters).sort()]);

      // Tous écrits à la fois, comme l'éditeur du mobile le fait : aucun n'est refusé.
      const operand = {
        type: 'indicator',
        name,
        ...INDICATOR_DEFAULTS[name as IndicatorName],
        subField: getIndicatorSubFieldNames(name as IndicatorName)[0],
      };
      expect([name, collectOperandStructureIssues(operand, 'o')]).toEqual([name, []]);
    }
  });
});

describe('a field that already has its own refusal', () => {
  it.each([
    ['long.latent.0', 'side', 'SHORT', 'RETIRED_LATENT_SIDE'],
    ['long.latent.0', 'atrMultiplier', 1.5, 'RETIRED_ATR_MULTIPLIER'],
    ['long.protective.0', 'atrMultiplier', 1.5, 'RETIRED_ATR_MULTIPLIER'],
    ['long.protective.0', 'trailingMode', true, 'RETIRED_TRAILING_MODE'],
    ['long.signals.entry.conditions.0.right', 'subField', 'upper', 'UNEXPECTED_SUBFIELD'],
  ])('is reported once, in %s: %s', (where, field, value, code) => {
    expect(found(withExtra(where, { [field]: value })).map(([only]) => only)).toEqual([code]);
  });

  /** Sous `ENTRY` ou `MARKET`, l'expression ne serait jamais lue : l'ordre se poserait ailleurs que demandé. */
  it.each(['ENTRY', 'MARKET'])('refuses an expression left under an %s anchor', (source) => {
    expect(found(withExtra('long.protective.0', { anchor: { source, expression: EMA } }))).toEqual([
      ['UNKNOWN_FIELD', 'strategy.long.protective[0].anchor.expression'],
    ]);
  });

  it('refuses a field beside the expression of an anchor, and still reads that expression', () => {
    const anchor = {
      source: 'EXPRESSION',
      offset: 1,
      expression: { type: 'indicator', name: 'ema', length: 21 },
    };

    expect(found(withExtra('long.protective.0', { anchor }))).toEqual([
      ['UNKNOWN_FIELD', 'strategy.long.protective[0].anchor.offset'],
      ['UNKNOWN_FIELD', 'strategy.long.protective[0].anchor.expression.length'],
    ]);
  });

  /** Rien ne dit quels champs porterait ce qu'on ne reconnaît pas : une seule anomalie, la vraie. */
  it.each([
    [{ type: 'indicator', name: 'vwap', length: 9 }, 'UNKNOWN_INDICATOR'],
    [{ type: 'vwap', length: 9 }, 'UNKNOWN_OPERAND_TYPE'],
    [{ type: 'constructor', length: 9 }, 'UNKNOWN_OPERAND_TYPE'],
  ])('judges no field of what it does not recognise: %j', (operand, code) => {
    expect(collectOperandStructureIssues(operand, 'o').map((issue) => issue.code)).toEqual([code]);
  });

  it('judges no field of a rule node or an anchor it does not recognise', () => {
    expect(
      collectRuleTreeIssues({ type: 'toString', extra: 1 }, 'r').map((issue) => issue.code),
    ).toEqual(['UNKNOWN_NODE_TYPE']);
    expect(
      found(withExtra('long.latent.0', { anchor: { source: 'INDICATOR', name: 'ema' } })).map(
        ([code]) => code,
      ),
    ).toEqual(['RETIRED_INDICATOR_ANCHOR']);
  });
});

describe('a value its field does not accept', () => {
  /**
   * Chacune était acceptée jusqu'à 0.59.0, et lue de travers : un stop jamais posé, une entrée qui
   * semblait éteinte et restait active, un ordre toujours posé sous une condition « fausse ».
   */
  it.each([
    ['long.protective.0', 'tpsl', 'SL'],
    ['long.protective.0', 'tpsl', null],
    ['long.protective.0', 'enabled', 'false'],
    ['long.protective.0', 'enabled', null],
    ['long.protective.0', 'enabled', 0],
    ['long.protective.0', 'boundedByEntry', 'true'],
    ['long.protective.0', 'sizePercent', '50'],
    ['long.protective.0', 'sizePercent', 0],
    ['long.protective.0', 'sizePercent', -10],
    ['long.protective.0', 'sizePercent', 100.1],
    ['long.protective.0', 'sizePercent', NaN],
    ['long.latent.0', 'enabled', 'false'],
    ['long', 'protective', STOP],
    ['long', 'protective', 'none'],
    ['long', 'latent', { enabled: true, entries: [LATENT] }],
    ['', 'short', 'none'],
  ])('is refused in "%s": %s = %j', (where, field, value) => {
    const path = ['strategy', ...where.split('.').filter(Boolean), field]
      .join('.')
      .replace(/\.(\d+)/g, '[$1]');

    expect(found(withExtra(where, { [field]: value }))).toEqual([['INVALID_FIELD_VALUE', path]]);
  });

  it('refuses a protection that does not say what it is, nor how much it closes', () => {
    const bare = { anchor: STOP.anchor, distance: STOP.distance };

    expect(found(withExtra('long', { protective: [bare] }))).toEqual([
      ['INVALID_FIELD_VALUE', 'strategy.long.protective[0].tpsl'],
      ['INVALID_FIELD_VALUE', 'strategy.long.protective[0].sizePercent'],
    ]);
  });

  /** Les guillemets sont souvent toute la différence : le message doit les montrer. */
  it('shows the value as it was written, and what was expected', () => {
    const issues = collectStrategyIssues(
      withExtra('long.protective.0', { tpsl: 'SL', enabled: 'false' }),
    );

    expect(issues.map((issue) => issue.message)).toEqual([
      'Invalid value at strategy.long.protective[0].enabled: received "false", expected true or false, without quotes.',
      'Invalid value at strategy.long.protective[0].tpsl: received "SL", expected "sl" or "tp", in lower case.',
    ]);
    expect(issues[1]!.allowed).toEqual(['sl', 'tp']);
  });

  /** `false` était lu comme une condition absente : l'ordre était toujours posé. */
  it.each([
    ['long.protective.0', 'condition'],
    ['long.latent.0', 'condition'],
    ['long.signals', 'exit'],
  ])('refuses in "%s" a %s that is not a rule, and takes null as none', (where, field) => {
    for (const value of [false, 0, '']) {
      expect(found(withExtra(where, { [field]: value })).map(([code]) => code)).toEqual([
        'MISSING_NODE',
      ]);
    }
    expect(found(withExtra(where, { [field]: null }))).toEqual([]);
  });

  /**
   * Une protection écrite en texte faisait lever la validation. Le bot l'appelle paire par paire au
   * début d'un passage : l'exception arrêtait toutes les paires, pas seulement la fautive.
   */
  it.each(['latent', 'protective'])('names an entry of %s that is not an object', (list) => {
    const entries = ['sl', 5, null, true];

    expect(found(withExtra('long', { [list]: entries }))).toEqual(
      entries.map((_, index) => ['INVALID_FIELD_VALUE', `strategy.long.${list}[${index}]`]),
    );
  });

  it('refuses a strategy that is not an object, and still takes none', () => {
    const issuesOf = (strategy: unknown) =>
      collectPairIssues({ name: 'BTC', ratio: 1, interval: '15', strategy } as IExchangePair).map(
        ({ code, path }) => [code, path],
      );

    expect(issuesOf('advanced-rules')).toEqual([['INVALID_FIELD_VALUE', 'BTC.strategy']]);
    expect(issuesOf(undefined)).toEqual([]);
    expect(issuesOf(null)).toEqual([]);
  });

  /** Deux stops à 100 % sous des conditions contraires sont légitimes : la somme n'est pas jugée. */
  it('accepts sizes that add up to more than the position', () => {
    expect(found(withExtra('long', { protective: [STOP, { ...STOP, condition: RULE }] }))).toEqual(
      [],
    );
  });

  /**
   * L'inventaire de ce qui passe encore, champ par champ : une valeur fausse mise tour à tour dans
   * chaque champ d'une stratégie complète. Un champ ajouté demain sans contrôle apparaît ici.
   */
  it('lets through only the values listed here, and never throws', () => {
    const whole = {
      ...STRATEGY,
      description: 'd',
      settings: { atrPeriod: 10 },
      long: {
        signals: { enabled: true, entry: RULE, exit: RULE },
        latent: [{ ...LATENT, enabled: true, condition: RULE, sizePercent: 50 }],
        protective: [
          { ...STOP, enabled: true, condition: RULE, followMode: 'FREE', boundedByEntry: true },
        ],
      },
    };
    const wrong = { null: null, text: 'WRONG', number: -1, boolean: false, object: {}, list: [] };

    const fieldsOf = (node: unknown, path: string[] = []): string[][] =>
      !node || typeof node !== 'object' || path[0] === 'settings'
        ? []
        : Object.entries(node).flatMap(([key, value]) => [
            [...path, key],
            ...fieldsOf(value, [...path, key]),
          ]);

    const accepted: Record<string, string[]> = {};
    for (const path of fieldsOf(whole)) {
      const passing = Object.entries(wrong)
        .filter(([, value]) => {
          const copy = structuredClone(whole) as unknown as Record<string, unknown>;
          const parent = path
            .slice(0, -1)
            .reduce((node, key) => node[key] as Record<string, unknown>, copy);
          // `false` est une valeur juste pour un interrupteur.
          if (typeof parent[path.at(-1)!] === 'boolean' && value === false) return false;
          parent[path.at(-1)!] = value;
          return collectStrategyIssues(copy as unknown as IExchangeStrategy).length === 0;
        })
        .map(([name]) => name);
      if (passing.length > 0) accepted[path.join('.')] = passing;
    }

    const anything = Object.keys(wrong);
    // `null` ou une liste vide disent « rien ici ».
    expect(accepted).toEqual({
      name: anything,
      description: anything,
      settings: anything,
      'long.signals.exit': ['null'],
      'long.latent': ['null', 'list'],
      'long.latent.0.condition': ['null'],
      'long.protective': ['null', 'list'],
      'long.protective.0.condition': ['null'],
    });
  });
});
