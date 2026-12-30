import { describe, expect, it } from '@jest/globals';
import type { IExchangePair } from '../exchange/exchange-config.interface.js';
import { FOLLOW_MODES } from '../exchange/exchange-config.interface.js';
import { MAX_RULE_GROUP_LABEL_LENGTH } from './strategy-engine.type.js';
import {
  CATALOG_DEPENDENT_ISSUE_CODES,
  collectExecutableStrategyRulesIssues,
  collectExpressionIssues,
  collectPairIssues,
  collectRuleTreeIssues,
  collectStrategyRulesIssues,
  isCatalogDependentIssue,
  toStrategyValidationResult,
  type StrategyValidationIssue,
} from './strategy-validation.js';

describe('collectRuleTreeIssues', () => {
  /**
   * La détection elle-même est éprouvée dans `price-bounds.spec.ts`. Ces deux
   * tests vérifient qu'elle est **branchée** : une règle muette doit rendre la
   * stratégie invalide, pas seulement être détectable par une fonction que
   * personne n'appelle.
   */
  it('reports a comparison that can never be true, with its path', () => {
    const tree = {
      type: 'logical',
      operator: 'AND',
      conditions: [
        {
          type: 'comparison',
          operator: 'LT',
          left: { type: 'price', field: 'close' },
          right: {
            type: 'indicator',
            name: 'donchian',
            period: 21,
            subField: 'lower',
          },
        },
      ],
    };

    const issues = collectRuleTreeIssues(tree, 'long.exit');

    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe('UNSATISFIABLE_COMPARISON');
    expect(issues[0]!.path).toBe('long.exit.conditions[0]');
    expect(issues[0]!.message).toContain('"offset": 1');
  });

  it('reports an impossible cross the same way', () => {
    const tree = {
      type: 'cross',
      direction: 'UP',
      left: { type: 'price', field: 'close' },
      right: {
        type: 'indicator',
        name: 'donchian',
        period: 21,
        subField: 'upper',
      },
    };

    const issues = collectRuleTreeIssues(tree, 'long.entry');

    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe('UNSATISFIABLE_COMPARISON');
    expect(issues[0]!.message).toContain('can never happen');
  });

  it('leaves the same rule alone once the bound is offset by one candle', () => {
    // Le correctif que le message recommande doit effectivement lever
    // l'anomalie, sans quoi il envoie l'utilisateur dans un mur.
    const tree = {
      type: 'comparison',
      operator: 'LT',
      left: { type: 'price', field: 'close' },
      right: {
        type: 'indicator',
        name: 'donchian',
        period: 21,
        subField: 'lower',
        offset: 1,
      },
    };

    expect(collectRuleTreeIssues(tree, 'long.exit')).toEqual([]);
  });

  it('reports the path of the faulty operand in a nested tree', () => {
    const tree = {
      type: 'logical',
      operator: 'AND',
      conditions: [
        {
          type: 'comparison',
          operator: 'GT',
          left: { type: 'indicator', name: 'rsi', period: 14 },
          right: { type: 'number', value: 70 },
        },
        {
          type: 'comparison',
          operator: 'GT',
          left: { type: 'indicator', name: 'adx', period: 14 },
          right: { type: 'number', value: 25 },
        },
      ],
    };

    const issues = collectRuleTreeIssues(tree, 'entry');

    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
    expect(issues[0]!.path).toBe('entry.conditions[1].left');
  });

  it('inspects trend node targets', () => {
    const issues = collectRuleTreeIssues(
      {
        type: 'trend',
        direction: 'UP',
        period: 5,
        target: { type: 'indicator', name: 'macd' },
      },
      'exit',
    );

    expect(issues[0]!.path).toBe('exit.target');
    expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
  });

  it('ignores non-indicator operands', () => {
    const issues = collectRuleTreeIssues({
      type: 'comparison',
      operator: 'GT',
      left: { type: 'price', field: 'close' },
      right: { type: 'number', value: 10 },
    });

    expect(issues).toEqual([]);
  });

  it('returns nothing for a fully explicit tree', () => {
    const issues = collectRuleTreeIssues({
      type: 'comparison',
      operator: 'GT',
      left: { type: 'indicator', name: 'adx', period: 14, subField: 'adx' },
      right: { type: 'number', value: 25 },
    });

    expect(issues).toEqual([]);
  });

  // Validation structurelle : la portée du dispositif a été étendue au-delà
  // des opérandes indicateur, pour rejeter un payload malformé avant qu'il
  // n'atteigne le moteur (voir StrategyEngineService, chemin ordres, dans
  // nest-trading-bot).
  describe('structural validation', () => {
    it('reports a missing node', () => {
      const issues = collectRuleTreeIssues(undefined, 'entry');
      expect(issues).toEqual([
        { path: 'entry', code: 'MISSING_NODE', message: expect.any(String) },
      ]);
    });

    it('rejects an unknown node type', () => {
      const issues = collectRuleTreeIssues({ type: 'xor' }, 'entry');
      expect(issues[0]!.code).toBe('UNKNOWN_NODE_TYPE');
    });

    it('rejects an unknown logical operator', () => {
      const issues = collectRuleTreeIssues(
        {
          type: 'logical',
          operator: 'XOR',
          conditions: [
            {
              type: 'comparison',
              operator: 'GT',
              left: { type: 'price', field: 'close' },
              right: { type: 'number', value: 1 },
            },
          ],
        },
        'entry',
      );
      expect(issues.map((i) => i.code)).toContain('UNKNOWN_LOGICAL_OPERATOR');
    });

    it('rejects a logical group with empty conditions', () => {
      const issues = collectRuleTreeIssues(
        { type: 'logical', operator: 'AND', conditions: [] },
        'entry',
      );
      expect(issues).toEqual([
        {
          path: 'entry',
          code: 'EMPTY_LOGICAL_CONDITIONS',
          message: expect.any(String),
        },
      ]);
    });

    describe('the name of a group (since 0.53.0)', () => {
      const close = (value: number) => ({
        type: 'comparison',
        operator: 'GT',
        left: { type: 'price', field: 'close' },
        right: { type: 'number', value },
      });
      const group = (label?: unknown) => ({
        type: 'logical',
        operator: 'AND',
        conditions: [close(1)],
        ...(label === undefined ? {} : { label }),
      });

      it('accepts a group without a name, and one with a name of 1 to 32 characters', () => {
        expect(collectRuleTreeIssues(group(), 'entry')).toEqual([]);
        expect(collectRuleTreeIssues(group('B'), 'entry')).toEqual([]);
        expect(collectRuleTreeIssues(group('Breakout above the 20-day range'), 'entry')).toEqual(
          [],
        );
        expect(
          collectRuleTreeIssues(group('x'.repeat(MAX_RULE_GROUP_LABEL_LENGTH)), 'entry'),
        ).toEqual([]);
      });

      it.each([
        ['empty', ''],
        ['blank', '   '],
        ['untrimmed', ' Breakout'],
        ['over 32 characters', 'x'.repeat(MAX_RULE_GROUP_LABEL_LENGTH + 1)],
        ['on two lines', 'Break\nout'],
        ['with a tab', 'Break\tout'],
        ['not a text', 7],
        ['null', null],
      ])('refuses a name that is %s, on the group itself', (_case, label) => {
        expect(collectRuleTreeIssues(group(label), 'entry')).toEqual([
          {
            path: 'entry',
            code: 'INVALID_GROUP_LABEL',
            message:
              'The name of the group at entry must be a trimmed, non-empty text of at most 32 ' +
              `characters on one line, got ${JSON.stringify(label)}.`,
          },
        ]);
      });

      it('checks the name of a nested group too', () => {
        const tree = { type: 'logical', operator: 'OR', conditions: [group(''), close(2)] };
        expect(collectRuleTreeIssues(tree, 'entry').map((i) => [i.path, i.code])).toEqual([
          ['entry.conditions[0]', 'INVALID_GROUP_LABEL'],
        ]);
      });

      it('refuses two conditions of one group with the same name, on the second one', () => {
        const tree = {
          type: 'logical',
          operator: 'OR',
          conditions: [group('Breakout'), group('Pullback'), group('Breakout')],
        };
        expect(collectRuleTreeIssues(tree, 'entry')).toEqual([
          {
            path: 'entry.conditions[2]',
            code: 'DUPLICATE_GROUP_LABEL',
            message:
              'The group at entry.conditions[2] has the name "Breakout", already given to another ' +
              'condition of entry: each name must tell one branch apart.',
          },
        ]);
      });

      it('allows the same name in two different groups, and names that differ only by case', () => {
        // Deux groupes distincts ne se confondent pas à l'écran : seule une branche du OR de tête y
        // est nommée, et deux de ses branches sont toujours sœurs. « breakout » se lit autrement.
        const tree = {
          type: 'logical',
          operator: 'OR',
          conditions: [
            { type: 'logical', operator: 'AND', conditions: [group('Inner')], label: 'Breakout' },
            { type: 'logical', operator: 'AND', conditions: [group('Inner')], label: 'breakout' },
          ],
        };
        expect(collectRuleTreeIssues(tree, 'entry')).toEqual([]);
      });

      it('is not catalog-dependent: the app may block on it locally', () => {
        expect(isCatalogDependentIssue({ code: 'INVALID_GROUP_LABEL' })).toBe(false);
        expect(isCatalogDependentIssue({ code: 'DUPLICATE_GROUP_LABEL' })).toBe(false);
      });
    });

    it('rejects an unknown comparison operator', () => {
      const issues = collectRuleTreeIssues(
        {
          type: 'comparison',
          operator: 'NEQ',
          left: { type: 'price', field: 'close' },
          right: { type: 'number', value: 1 },
        },
        'entry',
      );
      expect(issues.map((i) => i.code)).toContain('UNKNOWN_COMPARISON_OPERATOR');
    });

    it('reports a missing operand', () => {
      const issues = collectRuleTreeIssues(
        {
          type: 'comparison',
          operator: 'GT',
          left: undefined,
          right: { type: 'number', value: 1 },
        },
        'entry',
      );
      expect(issues).toEqual([
        {
          path: 'entry.left',
          code: 'MISSING_OPERAND',
          message: expect.any(String),
        },
      ]);
    });

    it('rejects an unknown operand type', () => {
      const issues = collectRuleTreeIssues(
        {
          type: 'comparison',
          operator: 'GT',
          left: { type: 'wallet-balance' },
          right: { type: 'number', value: 1 },
        },
        'entry',
      );
      expect(issues.map((i) => i.code)).toContain('UNKNOWN_OPERAND_TYPE');
    });

    it('rejects an unknown price field', () => {
      const issues = collectRuleTreeIssues(
        {
          type: 'comparison',
          operator: 'GT',
          left: { type: 'price', field: 'openInterest' },
          right: { type: 'number', value: 1 },
        },
        'entry',
      );
      expect(issues.map((i) => i.code)).toContain('INVALID_PRICE_FIELD');
    });

    it.each([-1, 1.5, 'foo', NaN])('rejects an invalid price offset (%p)', (offset) => {
      const issues = collectRuleTreeIssues(
        {
          type: 'comparison',
          operator: 'GT',
          left: { type: 'price', field: 'close', offset },
          right: { type: 'number', value: 1 },
        },
        'entry',
      );
      expect(issues.map((i) => i.code)).toContain('INVALID_OFFSET');
    });

    it('accepts an explicit zero or positive integer price offset', () => {
      for (const offset of [0, 1, 20]) {
        const issues = collectRuleTreeIssues({
          type: 'comparison',
          operator: 'GT',
          left: { type: 'price', field: 'close', offset },
          right: { type: 'number', value: 1 },
        });
        expect(issues).toEqual([]);
      }
    });

    it.each([-1, 1.5, 'foo'])('rejects an invalid indicator offset (%p)', (offset) => {
      const issues = collectRuleTreeIssues(
        {
          type: 'comparison',
          operator: 'GT',
          left: { type: 'indicator', name: 'ema', period: 9, offset },
          right: { type: 'number', value: 1 },
        },
        'entry',
      );
      expect(issues.map((i) => i.code)).toContain('INVALID_OFFSET');
    });

    it('accepts an explicit zero or positive integer indicator offset', () => {
      const issues = collectRuleTreeIssues({
        type: 'comparison',
        operator: 'GT',
        left: { type: 'indicator', name: 'ema', period: 9, offset: 3 },
        right: { type: 'number', value: 1 },
      });
      expect(issues).toEqual([]);
    });

    it('rejects a non-finite number operand', () => {
      const issues = collectRuleTreeIssues(
        {
          type: 'comparison',
          operator: 'GT',
          left: { type: 'price', field: 'close' },
          right: { type: 'number', value: NaN },
        },
        'entry',
      );
      expect(issues.map((i) => i.code)).toContain('INVALID_NUMBER_OPERAND');
    });

    it('rejects an unknown trend direction', () => {
      const issues = collectRuleTreeIssues(
        {
          type: 'trend',
          direction: 'SIDEWAYS',
          period: 5,
          target: { type: 'price', field: 'close' },
        },
        'entry',
      );
      expect(issues.map((i) => i.code)).toContain('UNKNOWN_TREND_DIRECTION');
    });

    // Un `period` <= 0 rendrait la boucle du moteur vacuously true : la
    // condition serait toujours vraie. Voir StrategyEngineService.evaluateNode
    // dans nest-trading-bot.
    it.each([0, -1, 1.5, undefined])('rejects an invalid trend period (%p)', (period) => {
      const issues = collectRuleTreeIssues(
        {
          type: 'trend',
          direction: 'UP',
          period,
          target: { type: 'price', field: 'close' },
        },
        'entry',
      );
      expect(issues.map((i) => i.code)).toContain('INVALID_TREND_PERIOD');
    });

    it('accepts an absent trend mode (defaults to STRICT) and each explicit mode', () => {
      for (const mode of [undefined, 'STRICT', 'SOFT', 'NET']) {
        const issues = collectRuleTreeIssues({
          type: 'trend',
          direction: 'UP',
          period: 5,
          mode,
          target: { type: 'price', field: 'close' },
        });
        expect(issues).toEqual([]);
      }
    });

    it('rejects an unknown trend mode', () => {
      const issues = collectRuleTreeIssues(
        {
          type: 'trend',
          direction: 'UP',
          period: 5,
          mode: 'LOOSE',
          target: { type: 'price', field: 'close' },
        },
        'entry',
      );
      expect(issues.map((i) => i.code)).toContain('UNKNOWN_TREND_MODE');
    });

    describe('"not" node', () => {
      it('recurses into the wrapped condition and reports issues at .condition', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'not',
            condition: {
              type: 'comparison',
              operator: 'GT',
              left: { type: 'indicator', name: 'adx' },
              right: { type: 'number', value: 25 },
            },
          },
          'entry',
        );
        expect(issues).toHaveLength(1);
        expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
        expect(issues[0]!.path).toBe('entry.condition.left');
      });

      it('reports a missing condition', () => {
        const issues = collectRuleTreeIssues({ type: 'not' }, 'entry');
        expect(issues).toEqual([
          {
            path: 'entry.condition',
            code: 'MISSING_NODE',
            message: expect.any(String),
          },
        ]);
      });

      it('accepts a well-formed wrapped condition', () => {
        const issues = collectRuleTreeIssues({
          type: 'not',
          condition: {
            type: 'comparison',
            operator: 'GT',
            left: { type: 'price', field: 'close' },
            right: { type: 'number', value: 1 },
          },
        });
        expect(issues).toEqual([]);
      });
    });

    describe('"cross" node', () => {
      it('rejects an unknown cross direction', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'cross',
            direction: 'SIDEWAYS',
            left: { type: 'indicator', name: 'ema', period: 9 },
            right: { type: 'indicator', name: 'ema', period: 20 },
          },
          'entry',
        );
        expect(issues.map((i) => i.code)).toContain('UNKNOWN_CROSS_DIRECTION');
      });

      it('inspects both operands', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'cross',
            direction: 'UP',
            left: { type: 'indicator', name: 'adx' },
            right: { type: 'indicator', name: 'macd' },
          },
          'entry',
        );
        expect(issues.map((i) => i.path)).toEqual(['entry.left', 'entry.right']);
      });

      it('accepts a well-formed cross node', () => {
        const issues = collectRuleTreeIssues({
          type: 'cross',
          direction: 'ANY',
          left: { type: 'indicator', name: 'ema', period: 9 },
          right: { type: 'indicator', name: 'ema', period: 20 },
        });
        expect(issues).toEqual([]);
      });
    });

    describe('"constant" node', () => {
      it.each([undefined, 'true', 1, null])('rejects a non-boolean value (%p)', (value) => {
        const issues = collectRuleTreeIssues({ type: 'constant', value }, 'entry');
        expect(issues).toEqual([
          {
            path: 'entry',
            code: 'INVALID_CONSTANT_VALUE',
            message: expect.any(String),
          },
        ]);
      });

      it.each([true, false])('accepts a boolean value (%p)', (value) => {
        expect(collectRuleTreeIssues({ type: 'constant', value })).toEqual([]);
      });
    });

    describe('"arith" operand', () => {
      it('rejects an unknown arithmetic operator', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'comparison',
            operator: 'GT',
            left: { type: 'price', field: 'close' },
            right: {
              type: 'arith',
              operator: 'MOD',
              left: { type: 'number', value: 1 },
              right: { type: 'number', value: 2 },
            },
          },
          'entry',
        );
        expect(issues.map((i) => i.code)).toContain('UNKNOWN_ARITH_OPERATOR');
      });

      it('recurses into both sides, reporting the nested path', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'comparison',
            operator: 'GT',
            left: { type: 'price', field: 'close' },
            right: {
              type: 'arith',
              operator: 'ADD',
              left: { type: 'indicator', name: 'ema', period: 20 },
              right: { type: 'indicator', name: 'adx' }, // missing subField
            },
          },
          'entry',
        );
        expect(issues).toHaveLength(1);
        expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
        expect(issues[0]!.path).toBe('entry.right.right');
      });

      it('accepts a well-formed nested arithmetic expression', () => {
        const issues = collectRuleTreeIssues({
          type: 'comparison',
          operator: 'GT',
          left: { type: 'price', field: 'close' },
          right: {
            type: 'arith',
            operator: 'ADD',
            left: { type: 'indicator', name: 'ema', period: 20 },
            right: {
              type: 'arith',
              operator: 'MUL',
              left: { type: 'indicator', name: 'atr', period: 14 },
              right: { type: 'number', value: 2 },
            },
          },
        });
        expect(issues).toEqual([]);
      });

      // Protège le chemin bougie d'un arbre pathologique : voir MAX_ARITH_DEPTH.
      it('rejects arithmetic expressions nested beyond the maximum depth', () => {
        let deeplyNested: unknown = { type: 'number', value: 1 };
        for (let i = 0; i < 10; i++) {
          deeplyNested = {
            type: 'arith',
            operator: 'ADD',
            left: deeplyNested,
            right: { type: 'number', value: 1 },
          };
        }

        const issues = collectRuleTreeIssues({
          type: 'comparison',
          operator: 'GT',
          left: { type: 'price', field: 'close' },
          right: deeplyNested,
        });

        expect(issues.map((i) => i.code)).toContain('ARITH_TOO_DEEP');
      });
    });

    describe('"transform" operand', () => {
      it('rejects an unknown transform kind', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'comparison',
            operator: 'LT',
            left: {
              type: 'transform',
              kind: 'bogus',
              period: 200,
              source: { type: 'indicator', name: 'bbw', period: 20 },
            },
            right: { type: 'number', value: 20 },
          },
          'entry',
        );
        expect(issues.map((i) => i.code)).toContain('INVALID_TRANSFORM_KIND');
      });

      it.each([0, 1, -5, 1.5, NaN, 'ten', null])(
        'rejects an invalid period when provided (%p)',
        (period) => {
          const issues = collectRuleTreeIssues(
            {
              type: 'comparison',
              operator: 'LT',
              left: {
                type: 'transform',
                kind: 'zscore',
                period,
                source: { type: 'indicator', name: 'bbw', period: 20 },
              },
              right: { type: 'number', value: -1 },
            },
            'entry',
          );
          expect(issues.map((i) => i.code)).toContain('INVALID_TRANSFORM_PERIOD');
        },
      );

      it('accepts an omitted period (resolved later from TRANSFORM_REGISTRY)', () => {
        const issues = collectRuleTreeIssues({
          type: 'comparison',
          operator: 'LT',
          left: {
            type: 'transform',
            kind: 'percentile',
            source: { type: 'indicator', name: 'bbw', period: 20 },
          },
          right: { type: 'number', value: 20 },
        });
        expect(issues).toEqual([]);
      });

      it('rejects an invalid offset', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'comparison',
            operator: 'LT',
            left: {
              type: 'transform',
              kind: 'zscore',
              period: 200,
              offset: -1,
              source: { type: 'indicator', name: 'bbw', period: 20 },
            },
            right: { type: 'number', value: -1 },
          },
          'entry',
        );
        expect(issues.map((i) => i.code)).toContain('INVALID_OFFSET');
      });

      it('recurses into "source", reporting the nested path', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'comparison',
            operator: 'LT',
            left: {
              type: 'transform',
              kind: 'zscore',
              period: 200,
              source: { type: 'indicator', name: 'adx' }, // missing subField
            },
            right: { type: 'number', value: -1 },
          },
          'entry',
        );
        expect(issues).toHaveLength(1);
        expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
        expect(issues[0]!.path).toBe('entry.left.source');
      });

      it('accepts a well-formed transform composed on another transform (e.g. ZScore of a Slope)', () => {
        const issues = collectRuleTreeIssues({
          type: 'comparison',
          operator: 'LT',
          left: {
            type: 'transform',
            kind: 'zscore',
            period: 200,
            source: {
              type: 'transform',
              kind: 'slope',
              period: 20,
              source: { type: 'indicator', name: 'ema', period: 50 },
            },
          },
          right: { type: 'number', value: -1 },
        });
        expect(issues).toEqual([]);
      });

      // Protège le chemin bougie d'un arbre pathologique : voir MAX_OPERAND_DEPTH.
      it('rejects transform expressions nested beyond the maximum depth', () => {
        let deeplyNested: unknown = { type: 'indicator', name: 'sma', period: 20 };
        for (let i = 0; i < 10; i++) {
          deeplyNested = {
            type: 'transform',
            kind: 'zscore',
            period: 200,
            source: deeplyNested,
          };
        }

        const issues = collectRuleTreeIssues({
          type: 'comparison',
          operator: 'LT',
          left: deeplyNested,
          right: { type: 'number', value: -1 },
        });

        expect(issues.map((i) => i.code)).toContain('TRANSFORM_TOO_DEEP');
      });
    });

    describe('"fn" operand', () => {
      it('rejects an unknown function kind', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'comparison',
            operator: 'GT',
            left: { type: 'price', field: 'close' },
            right: {
              type: 'fn',
              kind: 'avg',
              args: [
                { type: 'number', value: 1 },
                { type: 'number', value: 2 },
              ],
            },
          },
          'entry',
        );
        expect(issues.map((i) => i.code)).toContain('INVALID_FN_KIND');
      });

      it.each([{ args: [] }, { args: [{ type: 'number', value: 1 }] }])(
        'rejects "max" with fewer than 2 args (%#)',
        ({ args }) => {
          const issues = collectRuleTreeIssues(
            {
              type: 'comparison',
              operator: 'GT',
              left: { type: 'price', field: 'close' },
              right: { type: 'fn', kind: 'max', args },
            },
            'entry',
          );
          expect(issues.map((i) => i.code)).toContain('INVALID_FN_ARITY');
        },
      );

      it('rejects "max" whose "args" is not an array', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'comparison',
            operator: 'GT',
            left: { type: 'price', field: 'close' },
            right: { type: 'fn', kind: 'max', args: 'bogus' },
          },
          'entry',
        );
        expect(issues.map((i) => i.code)).toContain('INVALID_FN_ARITY');
      });

      it('rejects "max" beyond the structural argument cap', () => {
        const args = Array.from({ length: 9 }, (_, i) => ({
          type: 'number' as const,
          value: i,
        }));

        const issues = collectRuleTreeIssues({
          type: 'comparison',
          operator: 'GT',
          left: { type: 'price', field: 'close' },
          right: { type: 'fn', kind: 'max', args },
        });
        expect(issues.map((i) => i.code)).toContain('INVALID_FN_ARITY');
      });

      it('accepts a well-formed variadic "max" (Kumo top: spanA, spanB)', () => {
        const issues = collectRuleTreeIssues({
          type: 'comparison',
          operator: 'GT',
          left: { type: 'price', field: 'close' },
          right: {
            type: 'fn',
            kind: 'max',
            args: [
              { type: 'indicator', name: 'ichimoku', subField: 'spanA' },
              { type: 'indicator', name: 'ichimoku', subField: 'spanB' },
            ],
          },
        });
        expect(issues).toEqual([]);
      });

      it('recurses into each arg, reporting the nested path', () => {
        const issues = collectRuleTreeIssues(
          {
            type: 'comparison',
            operator: 'GT',
            left: { type: 'price', field: 'close' },
            right: {
              type: 'fn',
              kind: 'max',
              args: [
                { type: 'indicator', name: 'ema', period: 20 },
                { type: 'indicator', name: 'adx' }, // missing subField
              ],
            },
          },
          'entry',
        );
        expect(issues).toHaveLength(1);
        expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
        expect(issues[0]!.path).toBe('entry.right.args[1]');
      });

      it('accepts a "fn" composed of another "fn" and a "transform" (mixed composition)', () => {
        const issues = collectRuleTreeIssues({
          type: 'comparison',
          operator: 'GT',
          left: { type: 'price', field: 'close' },
          right: {
            type: 'fn',
            kind: 'min',
            args: [
              {
                type: 'fn',
                kind: 'max',
                args: [
                  { type: 'indicator', name: 'ema', period: 9 },
                  { type: 'indicator', name: 'ema', period: 20 },
                ],
              },
              {
                type: 'transform',
                kind: 'zscore',
                period: 200,
                source: { type: 'indicator', name: 'adx', subField: 'adx' },
              },
            ],
          },
        });
        expect(issues).toEqual([]);
      });

      // Protège le chemin bougie d'un arbre pathologique : voir MAX_OPERAND_DEPTH.
      it('rejects function expressions nested beyond the maximum depth', () => {
        let deeplyNested: unknown = { type: 'number', value: 1 };
        for (let i = 0; i < 10; i++) {
          deeplyNested = {
            type: 'fn',
            kind: 'max',
            args: [deeplyNested, { type: 'number', value: 1 }],
          };
        }

        const issues = collectRuleTreeIssues({
          type: 'comparison',
          operator: 'GT',
          left: { type: 'price', field: 'close' },
          right: deeplyNested,
        });

        expect(issues.map((i) => i.code)).toContain('FN_TOO_DEEP');
      });
    });

    it('does not flag an absent optional field as a missing node', () => {
      // `exit` est une absence légitime (optionnel dans `SideRules`) : c'est
      // aux call sites de ne pas appeler `collectRuleTreeIssues` dessus, pas à
      // la fonction de les tolérer en silence.
      expect(
        collectStrategyRulesIssues({
          long: {
            entry: {
              type: 'logical',
              operator: 'AND',
              conditions: [
                {
                  type: 'comparison',
                  operator: 'GT',
                  left: { type: 'price', field: 'close' },
                  right: { type: 'number', value: 1 },
                },
              ],
            },
            // exit absent
          },
        }),
      ).toEqual([]);
    });
  });
});

describe('collectStrategyRulesIssues', () => {
  it('covers both sides and both entry and exit trees', () => {
    const issues = collectStrategyRulesIssues({
      long: {
        entry: {
          type: 'logical',
          operator: 'AND',
          conditions: [
            {
              type: 'comparison',
              operator: 'GT',
              left: { type: 'indicator', name: 'bb' },
              right: { type: 'number', value: 1 },
            },
          ],
        } as never,
        exit: {
          type: 'trend',
          direction: 'UP',
          period: 5,
          target: { type: 'indicator', name: 'stochrsi' },
        } as never,
      },
    });

    expect(issues.map((i: StrategyValidationIssue) => i.path)).toEqual([
      'rules.long.entry.conditions[0].left',
      'rules.long.exit.target',
    ]);
  });

  // Tolérant par conception : une stratégie codée en dur n'a aucune règle.
  it.each([undefined, null, {}])('tolerates an absent rule set (%p)', (rules) => {
    expect(collectStrategyRulesIssues(rules as never)).toEqual([]);
  });
});

describe('collectExecutableStrategyRulesIssues', () => {
  // Sur le chemin d'exécution directe (backtest), l'absence de règles est un
  // rejet explicite plutôt qu'une réponse vide silencieuse.
  it.each([undefined, null, {}])('rejects an empty rule set (%p)', (rules) => {
    expect(collectExecutableStrategyRulesIssues(rules as never)).toEqual([
      {
        path: 'rules',
        code: 'EMPTY_STRATEGY_RULES',
        message: expect.any(String),
      },
    ]);
  });

  it('validates the trees once at least one side is present', () => {
    const issues = collectExecutableStrategyRulesIssues({
      short: {
        entry: {
          type: 'comparison',
          operator: 'GT',
          left: { type: 'indicator', name: 'adx' },
          right: { type: 'number', value: 25 },
        } as never,
      },
    });

    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
    expect(issues[0]!.path).toBe('rules.short.entry.left');
  });
});

describe('collectPairIssues', () => {
  const pairWith = (strategy: unknown, extra: Record<string, unknown> = {}): IExchangePair =>
    ({
      name: 'BTC',
      ratio: 1,
      interval: '60',
      strategy,
      ...extra,
    }) as IExchangePair;

  const SOUND_SL = {
    tpsl: 'sl',
    anchor: { source: 'ENTRY' },
    distance: { unit: 'ATR', value: 1.5 },
    sizePercent: 100,
  };

  const SOUND_LATENT = {
    orderType: 'limit',
    anchor: { source: 'MARKET' },
    distance: { unit: 'ATR', value: 1 },
    sizePercent: 100,
  };

  const ENTRY_RULE = {
    type: 'comparison',
    operator: 'GT',
    left: { type: 'price', field: 'close' },
    right: { type: 'number', value: 0 },
  };

  /** Une stratégie à règles, sur la nouvelle forme, avec ce qu'on lui ajoute. */
  const rulesStrategy = (sides: Record<string, unknown>): Record<string, unknown> => ({
    name: 'Advanced',
    shortname: 'advanced-rules',
    exitBehavior: 'STRATEGY_SIGNAL',
    ...sides,
  });

  /** Une seule protection, côté long : le cas le plus courant des tests. */
  const protectiveWith = (entry: Record<string, unknown>) =>
    pairWith(rulesStrategy({ long: { protective: [entry] } }));

  const codesOf = (pair: IExchangePair) => collectPairIssues(pair).map((issue) => issue.code);

  it('reports an ambiguous protective order anchor', () => {
    const issues = collectPairIssues(
      protectiveWith({
        ...SOUND_SL,
        anchor: { source: 'EXPRESSION', expression: { type: 'indicator', name: 'keltner' } },
      }),
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
    expect(issues[0]!.path).toBe('BTC.strategy.long.protective[0].anchor.expression');
  });

  describe("l'ancienne forme, d'avant 0.36.0", () => {
    // Un bloc à plat ne se lit pas « au cas où » : deux modèles vivraient côte
    // à côte, et une stratégie qui porterait les deux n'aurait pas de sens sûr.
    it.each(['rules', 'latent', 'protective'])('refuses a flat "%s" block', (field) => {
      const issues = collectPairIssues(pairWith(rulesStrategy({ [field]: {} })));

      expect(issues).toHaveLength(1);
      expect(issues[0]!.code).toBe('LEGACY_STRATEGY_SHAPE');
      expect(issues[0]!.message).toContain(`strategy.${field}`);
      expect(issues[0]!.message).toContain('migrateLegacyPair');
    });

    it('refuses an exitBehavior left on the pair', () => {
      const issues = collectPairIssues(
        pairWith(rulesStrategy({ long: { signals: { enabled: true, entry: ENTRY_RULE } } }), {
          exitBehavior: 'NEVER',
        }),
      );

      expect(issues.map((issue) => issue.code)).toEqual(['LEGACY_STRATEGY_SHAPE']);
      expect(issues[0]!.message).toContain('pair.exitBehavior');
    });

    it('reports the legacy shape alone, without validating what it refuses', () => {
      // Un arbre invalide dans un bloc qu'on refuse en bloc ne ferait que du
      // bruit : la seule action utile est la migration.
      const issues = collectPairIssues(
        pairWith({
          name: 'Advanced',
          shortname: 'advanced-rules',
          rules: { long: { entry: { type: 'nonsense' } } },
        }),
      );

      expect(issues.map((issue) => issue.code)).toEqual(['LEGACY_STRATEGY_SHAPE']);
    });

    it('refuses a legacy exitBehavior even on a pair without strategy', () => {
      expect(codesOf(pairWith(undefined, { exitBehavior: 'NEVER' }))).toEqual([
        'LEGACY_STRATEGY_SHAPE',
      ]);
    });
  });

  describe('le comportement de sortie, désormais sur la stratégie', () => {
    it.each(['STRATEGY_SIGNAL', 'EXIT_ON_PROFIT_ONLY', 'NEVER'])('accepts %s', (exitBehavior) => {
      expect(
        codesOf(pairWith({ ...rulesStrategy({ long: { protective: [SOUND_SL] } }), exitBehavior })),
      ).toEqual([]);
    });

    it('refuses a missing exitBehavior rather than assuming the default', () => {
      // Le défaut fait sortir sur signal : le supposer, c'est décider à la place
      // de la configuration quand une position se ferme.
      const strategy = rulesStrategy({ long: { protective: [SOUND_SL] } });
      delete strategy.exitBehavior;

      const issues = collectPairIssues(pairWith(strategy));
      expect(issues.map((issue) => issue.code)).toEqual(['UNKNOWN_EXIT_BEHAVIOR']);
      expect(issues[0]!.path).toBe('BTC.strategy.exitBehavior');
    });

    it('refuses an unknown exitBehavior', () => {
      expect(
        codesOf(
          pairWith({
            ...rulesStrategy({ long: { protective: [SOUND_SL] } }),
            exitBehavior: 'SOON',
          }),
        ),
      ).toEqual(['UNKNOWN_EXIT_BEHAVIOR']);
    });
  });

  describe('les règles de signal, par côté', () => {
    it('inspects the rule trees of each side', () => {
      const issues = collectPairIssues(
        pairWith(
          rulesStrategy({
            short: {
              signals: {
                enabled: true,
                entry: {
                  type: 'comparison',
                  operator: 'GT',
                  left: { type: 'indicator', name: 'supertrend' },
                  right: { type: 'number', value: 0 },
                },
              },
            },
          }),
        ),
      );

      expect(issues).toHaveLength(1);
      expect(issues[0]!.path).toBe('BTC.strategy.short.signals.entry.left');
    });

    it('still validates the trees of disabled signals', () => {
      // Désactivées aujourd'hui, réactivées demain : un arbre cassé doit se voir
      // avant le jour où il décide.
      const issues = collectPairIssues(
        pairWith(
          rulesStrategy({
            long: {
              signals: { enabled: false, entry: { type: 'nonsense' } },
              protective: [SOUND_SL],
            },
          }),
        ),
      );

      expect(issues.map((issue) => issue.code)).toEqual(['UNKNOWN_NODE_TYPE']);
    });

    it('tolerates a side with only an entry configured', () => {
      expect(
        codesOf(
          pairWith(rulesStrategy({ long: { signals: { enabled: true, entry: ENTRY_RULE } } })),
        ),
      ).toEqual([]);
    });

    it.each([undefined, 'true', 1])('refuses signals whose "enabled" is %p', (enabled) => {
      // Désactivé ne veut pas dire « plus de signal » : un drapeau qu'on ne sait
      // pas lire ne se devine pas.
      expect(
        codesOf(pairWith(rulesStrategy({ long: { signals: { enabled, entry: ENTRY_RULE } } }))),
      ).toEqual(['INVALID_SIDE_SIGNALS', 'NOTHING_CAN_ACT']);
    });

    it('refuses signals on a strategy that decides in code', () => {
      // `oracle-flow-reversion` ignorerait ces règles : les accepter laisserait
      // croire qu'elles décident.
      const issues = collectPairIssues(
        pairWith({
          name: 'Oracle',
          shortname: 'oracle-flow-reversion',
          exitBehavior: 'STRATEGY_SIGNAL',
          long: { signals: { enabled: true, entry: ENTRY_RULE } },
        }),
      );

      expect(issues.map((issue) => issue.code)).toEqual(['SIGNALS_ON_CODED_STRATEGY']);
      expect(issues[0]!.path).toBe('BTC.strategy.long.signals');
    });
  });

  describe('ce qui peut agir', () => {
    it('refuses a rules strategy that can neither open nor protect a position', () => {
      const issues = collectPairIssues(
        pairWith(
          rulesStrategy({
            long: {
              signals: { enabled: false, entry: ENTRY_RULE },
              latent: [{ ...SOUND_LATENT, enabled: false }],
              protective: [{ ...SOUND_SL, enabled: false }],
            },
          }),
        ),
      );

      expect(issues.map((issue) => issue.code)).toEqual(['NOTHING_CAN_ACT']);
      expect(issues[0]!.path).toBe('BTC.strategy');
    });

    it('refuses a rules strategy with no side at all', () => {
      expect(codesOf(pairWith(rulesStrategy({})))).toEqual(['NOTHING_CAN_ACT']);
    });

    it('accepts a strategy of protections only: the guard', () => {
      // Règles désactivées des deux côtés, aucun latent : elle protège une
      // position ouverte ailleurs, et c'est une stratégie valide.
      expect(
        codesOf(
          pairWith(
            rulesStrategy({
              long: { signals: { enabled: false, entry: ENTRY_RULE }, protective: [SOUND_SL] },
            }),
          ),
        ),
      ).toEqual([]);
    });

    it('accepts a strategy of latent entries only', () => {
      expect(codesOf(pairWith(rulesStrategy({ long: { latent: [SOUND_LATENT] } })))).toEqual([]);
    });

    it('accepts a strategy that decides in code without any side', () => {
      // Son code décide des entrées : elle peut agir sans rien porter ici.
      expect(
        codesOf(
          pairWith({
            name: 'Oracle',
            shortname: 'oracle-flow-reversion',
            exitBehavior: 'STRATEGY_SIGNAL',
          }),
        ),
      ).toEqual([]);
    });
  });

  describe("le mode de suivi d'une protection", () => {
    it.each(FOLLOW_MODES)('accepts %s', (mode) => {
      expect(collectPairIssues(protectiveWith({ ...SOUND_SL, followMode: mode }))).toEqual([]);
    });

    it('accepts an entry that names no mode at all', () => {
      // L'absence vaut FIXED, et c'est ce que l'app produit aujourd'hui : la
      // refuser couperait le trading de toutes les paires existantes.
      expect(collectPairIssues(protectiveWith(SOUND_SL))).toEqual([]);
    });

    it('refuses an unknown mode rather than falling back on the default', () => {
      // Retomber sur FIXED poserait un stop immobile la ou la configuration en
      // demandait un qui suit, et personne ne l'apprendrait.
      const issues = collectPairIssues(protectiveWith({ ...SOUND_SL, followMode: 'TRAILING' }));

      expect(issues).toHaveLength(1);
      expect(issues[0]!.code).toBe('UNKNOWN_FOLLOW_MODE');
      expect(issues[0]!.path).toBe('BTC.strategy.long.protective[0].followMode');
      expect(issues[0]!.allowed).toEqual(FOLLOW_MODES);
    });

    it('refuses a residual trailingMode, and says how to translate it', () => {
      const issues = collectPairIssues(protectiveWith({ ...SOUND_SL, trailingMode: true }));

      expect(issues).toHaveLength(1);
      expect(issues[0]!.code).toBe('RETIRED_TRAILING_MODE');
      expect(issues[0]!.message).toContain('TIGHTEN_ONLY');
      expect(issues[0]!.message).toContain('FIXED');
    });

    it('refuses trailingMode even set to false', () => {
      // Le champ lui-meme est le probleme : sa presence dit que la
      // configuration vient d'avant le remplacement, et son intention doit etre
      // traduite a la main plutot que devinee.
      const issues = collectPairIssues(protectiveWith({ ...SOUND_SL, trailingMode: false }));

      expect(issues.map((i) => i.code)).toEqual(['RETIRED_TRAILING_MODE']);
    });

    it('has no meaning on a latent entry, where it is refused as any unknown field', () => {
      // `followMode` n'appartient qu'aux protections : un ordre latent n'est pas
      // encore une position, il n'a rien a resserrer. Accepté jusqu'à 0.59.0,
      // sans que rien ne dise que le champ n'avait aucun effet.
      const issues = collectPairIssues(
        pairWith(rulesStrategy({ long: { latent: [{ ...SOUND_LATENT, trailingMode: true }] } })),
      );

      expect(issues.map(({ code, path }) => [code, path])).toEqual([
        ['UNKNOWN_FIELD', 'BTC.strategy.long.latent[0].trailingMode'],
      ]);
    });
  });

  describe('les entrées latentes', () => {
    it('accepts a limit entry anchored on the market', () => {
      expect(codesOf(pairWith(rulesStrategy({ short: { latent: [SOUND_LATENT] } })))).toEqual([]);
    });

    it('refuses a residual side, and names the side that carries the entry', () => {
      // Un `side` contraire au côté qui porte l'entrée serait ignoré en silence.
      const issues = collectPairIssues(
        pairWith(rulesStrategy({ short: { latent: [{ ...SOUND_LATENT, side: 'LONG' }] } })),
      );

      expect(issues.map((issue) => issue.code)).toEqual(['RETIRED_LATENT_SIDE']);
      expect(issues[0]!.path).toBe('BTC.strategy.short.latent[0].side');
      expect(issues[0]!.message).toContain('"short"');
    });

    it.each(['trigger_market', 'trigger_limit'])(
      'refuses a %s entry, which could never open a position',
      (orderType) => {
        const issues = collectPairIssues(
          pairWith(rulesStrategy({ long: { latent: [{ ...SOUND_LATENT, orderType }] } })),
        );

        expect(issues.map((issue) => issue.code)).toEqual(['UNSUPPORTED_LATENT_ORDER_TYPE']);
        expect(issues[0]!.allowed).toEqual(['limit']);
      },
    );

    // Décidé le 2026-11-27 : une bougie qui traverse tous les latents d'un côté les remplit tous.
    describe('their size', () => {
      const latentOf = (sizePercent: unknown, extra: Record<string, unknown> = {}) => ({
        ...SOUND_LATENT,
        sizePercent,
        ...extra,
      });

      it.each([0, -10, 100.5, 250, Number.NaN, '50', undefined])(
        'refuses a size of %s, which is not a share of the allocation',
        (sizePercent) => {
          const issues = collectPairIssues(
            pairWith(rulesStrategy({ long: { latent: [latentOf(sizePercent)] } })),
          );

          expect(issues.map((issue) => issue.code)).toEqual(['INVALID_LATENT_SIZE']);
          expect(issues[0]!.path).toBe('BTC.strategy.long.latent[0].sizePercent');
        },
      );

      it('accepts several latents of one side that engage the allocation exactly', () => {
        expect(
          codesOf(pairWith(rulesStrategy({ long: { latent: [latentOf(60), latentOf(40)] } }))),
        ).toEqual([]);
      });

      it('refuses the latents of one side that always engage more than the allocation together', () => {
        const issues = collectPairIssues(
          pairWith(rulesStrategy({ short: { latent: [latentOf(60), latentOf(50)] } })),
        );

        expect(issues.map((issue) => issue.code)).toEqual(['LATENT_SIZE_OVER_ALLOCATION']);
        expect(issues[0]!.path).toBe('BTC.strategy.short.latent');
        expect(issues[0]!.message).toContain('110 %');
      });

      // Le bot sert ceux dont la condition est vraie dans l'ordre de la liste, sans dépasser l'allocation.
      describe('when a condition decides when they are placed', () => {
        const closeIs = (operator: 'GT' | 'LT') => ({
          condition: { ...ENTRY_RULE, operator, right: { type: 'number', value: 100 } },
        });
        const ABOVE = closeIs('GT');
        const BELOW = closeIs('LT');
        const sideOf = (...latent: unknown[]) =>
          collectPairIssues(pairWith(rulesStrategy({ long: { latent } })));

        it('accepts two latents of one side that each take the whole allocation', () => {
          expect(sideOf(latentOf(100, ABOVE), latentOf(100, BELOW))).toEqual([]);
        });

        it('accepts a conditional latent next to one that already takes the whole allocation', () => {
          expect(sideOf(latentOf(100, ABOVE), latentOf(100))).toEqual([]);
        });

        // Eux sont toujours au carnet ensemble : la règle d'avant leur reste, et eux seuls sont comptés.
        it('still refuses the ones without a condition, and counts only them', () => {
          const issues = sideOf(latentOf(60), latentOf(100, ABOVE), latentOf(50));

          expect(issues.map((issue) => issue.code)).toEqual(['LATENT_SIZE_OVER_ALLOCATION']);
          expect(issues[0]!.message).toContain('110 %');
        });

        // Le moteur lit `null` comme une absence : ce latent est toujours posé.
        it('counts a latent whose condition is null as one without a condition', () => {
          expect(
            sideOf(latentOf(60, { condition: null }), latentOf(50)).map((issue) => issue.code),
          ).toEqual(['LATENT_SIZE_OVER_ALLOCATION']);
        });

        it('still bounds each of them to the allocation', () => {
          expect(sideOf(latentOf(150, ABOVE)).map((issue) => issue.code)).toEqual([
            'INVALID_LATENT_SIZE',
          ]);
        });
      });

      // Le bot ne pose pas un latent éteint : il n'engage rien.
      it('leaves a disabled latent out of the sum', () => {
        expect(
          codesOf(
            pairWith(
              rulesStrategy({
                long: { latent: [latentOf(100), latentOf(100, { enabled: false })] },
              }),
            ),
          ),
        ).toEqual([]);
      });

      // Un long et un short ne s'additionnent pas : le second remplissage réduirait la position.
      it('bounds each side on its own', () => {
        expect(
          codesOf(
            pairWith(
              rulesStrategy({
                long: { latent: [latentOf(100)] },
                short: { latent: [latentOf(100)] },
              }),
            ),
          ),
        ).toEqual([]);
      });

      it('still checks the size of a disabled latent, which can be switched back on', () => {
        expect(
          codesOf(
            pairWith(
              rulesStrategy({
                long: {
                  latent: [latentOf(50), latentOf(500, { enabled: false })],
                },
              }),
            ),
          ),
        ).toEqual(['INVALID_LATENT_SIZE']);
      });
    });
  });

  it('returns nothing for a pair without strategy', () => {
    expect(collectPairIssues(pairWith(undefined))).toEqual([]);
  });

  // `settings` est volontairement hors du perimetre fail-closed tant qu'aucun
  // consommateur ne le lit : un reglage inerte ne doit pas couper le trading.
  it('ignores settings entirely', () => {
    const issues = collectPairIssues(
      pairWith({
        name: 'Oracle',
        shortname: 'oracle-flow-reversion',
        exitBehavior: 'STRATEGY_SIGNAL',
        settings: { atrPeriod: 14, useAdaptiveMultiplier: true },
      }),
    );

    expect(issues).toEqual([]);
  });

  describe('où se pose un ordre, et à quelle distance', () => {
    const SOUND = SOUND_SL;

    // Le cas qui a motivé tout le contrat : la bande basse de Bollinger, moins
    // un multiple d'un ATR dont la période n'est pas celle du bot. Une seule
    // expression, et rien d'autre à inventer.
    it('accepts the case the contract was made for: bb.lower minus 1.5 x ATR(21)', () => {
      const issues = collectPairIssues(
        protectiveWith({
          ...SOUND,
          anchor: {
            source: 'EXPRESSION',
            expression: {
              type: 'arith',
              operator: 'SUB',
              left: {
                type: 'indicator',
                name: 'bb',
                subField: 'lower',
                period: 20,
                stdDev: 2,
              },
              right: {
                type: 'arith',
                operator: 'MUL',
                left: { type: 'number', value: 1.5 },
                right: { type: 'indicator', name: 'atr', period: 21 },
              },
            },
          },
          distance: { unit: 'ATR', value: 0.5 },
        }),
      );

      expect(issues).toEqual([]);
    });

    it('accepts a composed anchor: the top of the Ichimoku cloud', () => {
      expect(
        codesOf(
          protectiveWith({
            ...SOUND,
            anchor: {
              source: 'EXPRESSION',
              expression: {
                type: 'fn',
                kind: 'max',
                args: [
                  { type: 'indicator', name: 'ichimoku', subField: 'spanA' },
                  { type: 'indicator', name: 'ichimoku', subField: 'spanB' },
                ],
              },
            },
          }),
        ),
      ).toEqual([]);
    });

    it('validates every leaf of the expression, not just its shape', () => {
      // `adx` sans ligne : la meme ambiguite qu'en condition de regle, refusee
      // au meme titre. Le chemin dit ou chercher, feuille comprise.
      const issues = collectPairIssues(
        protectiveWith({
          ...SOUND,
          anchor: {
            source: 'EXPRESSION',
            expression: {
              type: 'arith',
              operator: 'ADD',
              left: { type: 'indicator', name: 'adx' },
              right: { type: 'number', value: 1 },
            },
          },
        }),
      );

      expect(issues).toHaveLength(1);
      expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
      expect(issues[0]!.path).toBe('BTC.strategy.long.protective[0].anchor.expression.left');
    });

    it('refuses a retired INDICATOR anchor, and says how to translate it', () => {
      const issues = collectPairIssues(
        protectiveWith({
          ...SOUND,
          anchor: { source: 'INDICATOR', name: 'bb', subField: 'lower' },
        }),
      );

      expect(issues).toHaveLength(1);
      expect(issues[0]!.code).toBe('RETIRED_INDICATOR_ANCHOR');
      expect(issues[0]!.message).toContain('source: "EXPRESSION"');
    });

    it('refuses an anchor that is missing rather than assuming the entry', () => {
      const withoutAnchor: Record<string, unknown> = { ...SOUND };
      delete withoutAnchor.anchor;

      expect(codesOf(protectiveWith(withoutAnchor))).toEqual(['MISSING_ANCHOR']);
    });

    it('refuses an anchor source it does not know', () => {
      expect(codesOf(protectiveWith({ ...SOUND, anchor: { source: 'ORACLE' } }))).toEqual([
        'UNKNOWN_ANCHOR_SOURCE',
      ]);
    });

    it('accepts a percentage distance, the stop Freqtrade defaults to', () => {
      expect(
        codesOf(protectiveWith({ ...SOUND, distance: { unit: 'PERCENT', value: 10 } })),
      ).toEqual([]);
    });

    it('refuses a distance that is missing', () => {
      const withoutDistance: Record<string, unknown> = { ...SOUND };
      delete withoutDistance.distance;

      expect(codesOf(protectiveWith(withoutDistance))).toEqual(['MISSING_DISTANCE']);
    });

    it('refuses a unit it cannot compute', () => {
      expect(codesOf(protectiveWith({ ...SOUND, distance: { unit: 'TICKS', value: 3 } }))).toEqual([
        'UNKNOWN_DISTANCE_UNIT',
      ]);
    });

    // Une distance ne porte jamais de signe : le cote de l'ordre decide du sens.
    // Zero non plus, qui demanderait une protection posee sur son ancre exacte.
    it.each([0, -1.5, Number.NaN, Number.POSITIVE_INFINITY])(
      'refuses the distance value %p',
      (value) => {
        expect(codesOf(protectiveWith({ ...SOUND, distance: { unit: 'ATR', value } }))).toEqual([
          'INVALID_DISTANCE_VALUE',
        ]);
      },
    );

    it('refuses a distance value that arrived as a string', () => {
      expect(
        codesOf(protectiveWith({ ...SOUND, distance: { unit: 'ATR', value: '1.5' } })),
      ).toEqual(['INVALID_DISTANCE_VALUE']);
    });

    it('refuses a residual atrMultiplier, and says how to translate it', () => {
      const issues = collectPairIssues(protectiveWith({ ...SOUND, atrMultiplier: 1.5 }));

      expect(issues).toHaveLength(1);
      expect(issues[0]!.code).toBe('RETIRED_ATR_MULTIPLIER');
      expect(issues[0]!.message).toContain('unit: "ATR", value: 1.5');
    });

    // La casse n'est pas rattrapee, et c'est voulu : accepter 'atr' ici
    // obligerait chaque lecteur a normaliser de son cote, ou a oublier de le
    // faire. C'est l'erreur de saisie la plus probable des deux.
    it('refuses a unit that is only a casing away from a real one', () => {
      expect(codesOf(protectiveWith({ ...SOUND, distance: { unit: 'atr', value: 1 } }))).toEqual([
        'UNKNOWN_DISTANCE_UNIT',
      ]);
    });

    it('refuses a source that is only a casing away from a real one', () => {
      expect(codesOf(protectiveWith({ ...SOUND, anchor: { source: 'Entry' } }))).toEqual([
        'UNKNOWN_ANCHOR_SOURCE',
      ]);
    });

    // Une chaine numerique est le defaut que `ion-input type="number"` a deja
    // produit deux fois dans l'app. Elle se coerce sans broncher, donc seul un
    // `typeof` la voit : c'est ce test qui tient ce `typeof` en place.
    it('refuses a percentage that arrived as a numeric string', () => {
      expect(
        codesOf(protectiveWith({ ...SOUND, distance: { unit: 'PERCENT', value: '10' } })),
      ).toEqual(['INVALID_DISTANCE_VALUE']);
    });

    // Le champ existe, il est vide : ce que rend un formulaire qu'on n'a pas
    // rempli, et ce qui traverserait un `typeof` mal place.
    it('refuses a distance whose value was never filled in', () => {
      expect(
        codesOf(protectiveWith({ ...SOUND, distance: { unit: 'ATR', value: undefined } })),
      ).toEqual(['INVALID_DISTANCE_VALUE']);
    });

    // Les deux familles d'entrees portent le meme couple, donc les memes refus.
    it('refuses a latent entry that names neither anchor nor distance', () => {
      const issues = collectPairIssues(
        pairWith(rulesStrategy({ long: { latent: [{ orderType: 'limit', sizePercent: 100 }] } })),
      );

      expect(issues.map((issue) => issue.code).sort()).toEqual([
        'MISSING_ANCHOR',
        'MISSING_DISTANCE',
      ]);
    });

    it('holds latent entries to the very same contract', () => {
      const issues = collectPairIssues(
        pairWith(
          rulesStrategy({
            long: {
              latent: [
                {
                  orderType: 'limit',
                  anchor: { source: 'INDICATOR', name: 'ema' },
                  atrMultiplier: 2,
                  sizePercent: 100,
                },
              ],
            },
          }),
        ),
      );

      expect(issues.map((issue) => issue.code).sort()).toEqual([
        'MISSING_DISTANCE',
        'RETIRED_ATR_MULTIPLIER',
        'RETIRED_INDICATOR_ANCHOR',
      ]);
    });
  });
});

describe('toStrategyValidationResult', () => {
  it('reports valid: true and no issues for an empty set', () => {
    expect(toStrategyValidationResult([])).toEqual({
      valid: true,
      issues: [],
    });
  });

  it('reports valid: false and strips indicator/subField from each issue', () => {
    const result = toStrategyValidationResult([
      {
        path: 'strategy.long.entry.left',
        code: 'MISSING_SUBFIELD',
        message: 'Indicator "adx" requires an explicit subField.',
        indicator: { name: 'adx' },
        subField: undefined,
        allowed: ['adx', 'pdi', 'mdi'],
      },
    ]);

    expect(result).toEqual({
      valid: false,
      issues: [
        {
          path: 'strategy.long.entry.left',
          code: 'MISSING_SUBFIELD',
          message: 'Indicator "adx" requires an explicit subField.',
          allowed: ['adx', 'pdi', 'mdi'],
        },
      ],
    });
  });
});

describe('collectExpressionIssues', () => {
  it('returns nothing for an absent or empty list', () => {
    expect(collectExpressionIssues(undefined)).toEqual([]);
    expect(collectExpressionIssues(null)).toEqual([]);
    expect(collectExpressionIssues([])).toEqual([]);
  });

  it('accepts a well-formed expression without an id', () => {
    const issues = collectExpressionIssues([
      { operand: { type: 'indicator', name: 'ema', period: 9 } },
    ]);
    expect(issues).toEqual([]);
  });

  it('accepts a well-formed expression with an explicit id', () => {
    const issues = collectExpressionIssues([
      {
        id: 'myTrendZone',
        operand: {
          type: 'transform',
          kind: 'percentile',
          period: 200,
          source: { type: 'indicator', name: 'bbw', period: 20 },
        },
      },
    ]);
    expect(issues).toEqual([]);
  });

  it.each([1, '', true, {}])('rejects a non-empty-string id (%p)', (id) => {
    const issues = collectExpressionIssues([
      { id, operand: { type: 'indicator', name: 'ema', period: 9 } },
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe('INVALID_EXPRESSION_ID');
    expect(issues[0]!.path).toBe('expressions[0].id');
  });

  it('reports a structurally invalid operand at the nested "operand" path', () => {
    const issues = collectExpressionIssues([
      { operand: { type: 'indicator', name: 'adx', period: 14 } }, // missing subField
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
    expect(issues[0]!.path).toBe('expressions[0].operand');
  });

  it('does not compute a duplicate-key check for an expression whose operand is already invalid', () => {
    // Un deuxième opérande identique et VALIDE ne doit pas être signalé comme
    // doublon d'un premier opérande invalide : ce dernier n'a jamais atteint
    // le calcul de clé.
    const issues = collectExpressionIssues([
      { operand: { type: 'indicator', name: 'adx', period: 14 } }, // invalide (subField manquant)
      { operand: { type: 'indicator', name: 'ema', period: 9 } }, // valide, unique
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe('MISSING_SUBFIELD');
  });

  it('flags two expressions sharing the same explicit id', () => {
    const issues = collectExpressionIssues([
      { id: 'dup', operand: { type: 'indicator', name: 'ema', period: 9 } },
      { id: 'dup', operand: { type: 'indicator', name: 'sma', period: 20 } },
    ]);

    expect(issues).toHaveLength(2);
    expect(issues.map((i) => i.code)).toEqual([
      'DUPLICATE_EXPRESSION_KEY',
      'DUPLICATE_EXPRESSION_KEY',
    ]);
    expect(issues.map((i) => i.path)).toEqual(['expressions[0]', 'expressions[1]']);
  });

  it('flags two expressions whose operands resolve to the same computed key (no id on either)', () => {
    const issues = collectExpressionIssues([
      { operand: { type: 'indicator', name: 'ema', period: 9 } },
      { operand: { type: 'indicator', name: 'ema', period: 9 } },
    ]);

    expect(issues.map((i) => i.code)).toEqual([
      'DUPLICATE_EXPRESSION_KEY',
      'DUPLICATE_EXPRESSION_KEY',
    ]);
  });

  it("flags an explicit id colliding with another expression's computed key", () => {
    const issues = collectExpressionIssues([
      { id: 'ema_9', operand: { type: 'indicator', name: 'sma', period: 20 } },
      { operand: { type: 'indicator', name: 'ema', period: 9 } },
    ]);

    expect(issues.map((i) => i.code)).toEqual([
      'DUPLICATE_EXPRESSION_KEY',
      'DUPLICATE_EXPRESSION_KEY',
    ]);
  });

  it('does not flag distinct expressions (different ids, different operands)', () => {
    const issues = collectExpressionIssues([
      { id: 'a', operand: { type: 'indicator', name: 'ema', period: 9 } },
      { operand: { type: 'indicator', name: 'ema', period: 20 } },
      {
        operand: {
          type: 'transform',
          kind: 'zscore',
          period: 200,
          source: { type: 'indicator', name: 'atr', period: 14 },
        },
      },
    ]);
    expect(issues).toEqual([]);
  });
});

describe('CATALOG_DEPENDENT_ISSUE_CODES / isCatalogDependentIssue', () => {
  // Verrouille la partition exacte : un code ajouté ici sans mise à jour de
  // ce test doit faire échouer la CI, pas passer inaperçu — c'est le seul
  // rempart contre un client qui bloquerait à tort sur un catalogue plus
  // récent côté serveur (voir l'en-tête de CATALOG_DEPENDENT_ISSUE_CODES).
  it('contains exactly the catalog-backed codes (indicator names/subFields, transform/fn kinds, fn arity, unknown fields)', () => {
    expect([...CATALOG_DEPENDENT_ISSUE_CODES].sort()).toEqual(
      [
        'UNKNOWN_INDICATOR',
        'MISSING_SUBFIELD',
        'UNKNOWN_SUBFIELD',
        'UNEXPECTED_SUBFIELD',
        'INVALID_TRANSFORM_KIND',
        'INVALID_FN_KIND',
        'INVALID_FN_ARITY',
        'UNKNOWN_FIELD',
      ].sort(),
    );
  });

  it.each([
    'UNKNOWN_INDICATOR',
    'MISSING_SUBFIELD',
    'UNKNOWN_SUBFIELD',
    'UNEXPECTED_SUBFIELD',
    'INVALID_TRANSFORM_KIND',
    'INVALID_FN_KIND',
    'INVALID_FN_ARITY',
    'UNKNOWN_FIELD',
  ] as const)('flags "%s" as catalog-dependent', (code) => {
    expect(isCatalogDependentIssue({ code })).toBe(true);
  });

  it.each([
    'MISSING_NODE',
    'UNKNOWN_NODE_TYPE',
    'EMPTY_LOGICAL_CONDITIONS',
    'UNKNOWN_ARITH_OPERATOR',
    'INVALID_OFFSET',
    'UNKNOWN_TREND_MODE',
    'UNKNOWN_CROSS_DIRECTION',
    'ARITH_TOO_DEEP',
    'EMPTY_STRATEGY_RULES',
    'DUPLICATE_EXPRESSION_KEY',
    'INVALID_FIELD_VALUE',
  ] as const)('does not flag "%s" — a compile-time AST code, safe to block on locally', (code) => {
    expect(isCatalogDependentIssue({ code })).toBe(false);
  });
});
