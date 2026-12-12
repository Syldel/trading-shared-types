import { describe, expect, it } from '@jest/globals';
import {
  checkBotDecision,
  checkBotDecisionBatch,
  MAX_BOT_DECISION_CHARS,
  MAX_BOT_DECISIONS_PER_BATCH,
  type BotDecision,
} from './bot-decision.js';
import type { RuleTrace } from './rule-trace.js';

const H = 3_600_000;
const T0 = 1_796_878_800_000;

const trace = (time: number, rule = 'rules.long.entry'): RuleTrace => ({
  rule,
  time,
  root: {
    type: 'logical',
    operator: 'AND',
    verdict: true,
    children: [{ type: 'comparison', verdict: true, left: 110, right: 50 }],
  },
});

const ENTRY: BotDecision = {
  id: 'bd_0123456789abcdef01234567',
  ownerId: '6988f407ce0abe569e99edab',
  pairId: 'pr_00112233445566778899aabb',
  pairVersion: 4,
  coin: 'xyz:BRENTOIL',
  interval: '60',
  action: 'enter',
  side: 'LONG',
  decisionCandleTime: T0,
  sentAt: T0 + H + 31_000,
  cause: { kind: 'signal', branches: null },
  trace: trace(T0),
  orders: [
    { oid: 101, tif: 'Alo', filledBase: '0' },
    { oid: 102, tif: 'Ioc', filledBase: '0.25' },
  ],
  filledBase: '0.25',
  fullyFilled: true,
  sharedTypesVersion: '0.54.0',
};

const EXIT: BotDecision = {
  ...ENTRY,
  id: 'bd_fedcba9876543210fedcba98',
  action: 'exit',
  decisionCandleTime: T0 + 5 * H,
  cause: { kind: 'exit-rule', decidedAt: T0 + 3 * H },
  trace: { kind: 'exit-rule', rule: trace(T0 + 3 * H, 'rules.long.exit') },
};

const codesOf = (raw: unknown) => checkBotDecision(raw).map((issue) => [issue.field, issue.code]);

describe('checkBotDecision', () => {
  it('accepts an entry and an exit as the bot builds them', () => {
    expect(checkBotDecision(ENTRY)).toEqual([]);
    expect(checkBotDecision(EXIT)).toEqual([]);
  });

  it('accepts an order refused by the exchange: nothing filled, no attempt reached it', () => {
    expect(checkBotDecision({ ...ENTRY, orders: [], filledBase: '0', fullyFilled: false })).toEqual(
      [],
    );
  });

  // 0.55.0 : l'ordre est parti, sa réponse s'est perdue. `orders` garde les tentatives déjà connues.
  it('accepts an order whose result is unknown, with or without an attempt already read', () => {
    const unknown = { filledBase: null, fullyFilled: null };
    expect(checkBotDecision({ ...ENTRY, ...unknown, orders: [] })).toEqual([]);
    expect(
      checkBotDecision({
        ...EXIT,
        ...unknown,
        orders: [{ oid: 101, tif: 'Alo', filledBase: '0.1' }],
      }),
    ).toEqual([]);
  });

  it.each([
    ['fullyFilled', { filledBase: null }, 'filledBase'],
    ['filledBase', { fullyFilled: null }, 'fullyFilled'],
  ])('refuses a result unknown by half: %s is still given', (_given, patch, field) => {
    expect(codesOf({ ...ENTRY, ...patch })).toEqual([[field, 'INVALID_FIELD']]);
  });

  it('refuses a result that is absent: unknown is said, never left out', () => {
    expect(codesOf({ ...ENTRY, filledBase: undefined, fullyFilled: undefined })).toEqual([
      ['filledBase', 'INVALID_FIELD'],
      ['fullyFilled', 'INVALID_FIELD'],
    ]);
  });

  it('accepts the branches of a top OR, strictly increasing', () => {
    expect(checkBotDecision({ ...ENTRY, cause: { kind: 'signal', branches: [0, 2] } })).toEqual([]);
  });

  it.each([
    ['repeated', [1, 1]],
    ['unordered', [2, 0]],
    ['empty', []],
    ['negative', [-1]],
  ])('refuses branches that are %s', (_case, branches) => {
    expect(codesOf({ ...ENTRY, cause: { kind: 'signal', branches } })).toEqual([
      ['cause', 'INVALID_FIELD'],
    ]);
  });

  it('accepts a decision taken in code, without a trace, and refuses one with a trace', () => {
    expect(checkBotDecision({ ...ENTRY, cause: { kind: 'coded' }, trace: null })).toEqual([]);
    expect(checkBotDecision({ ...EXIT, cause: { kind: 'coded' }, trace: null })).toEqual([]);
    expect(codesOf({ ...ENTRY, cause: { kind: 'coded' } })).toEqual([
      ['trace', 'CAUSE_TRACE_MISMATCH'],
    ]);
  });

  it('refuses a signal entry without the trace of its rule', () => {
    expect(codesOf({ ...ENTRY, trace: null })).toEqual([['trace', 'CAUSE_TRACE_MISMATCH']]);
    expect(codesOf({ ...ENTRY, trace: { rule: 'rules.long.entry', time: T0 } })).toEqual([
      ['trace', 'CAUSE_TRACE_MISMATCH'],
    ]);
  });

  it('refuses an exit whose trace is not the one its cause names', () => {
    expect(codesOf({ ...EXIT, trace: { kind: 'reversal', opposite: trace(T0 + 3 * H) } })).toEqual([
      ['trace', 'CAUSE_TRACE_MISMATCH'],
    ]);
    expect(
      codesOf({
        ...EXIT,
        cause: { kind: 'entry-no-longer-true', decidedAt: T0 + 3 * H, ceased: [] },
        trace: { kind: 'entry-no-longer-true', before: trace(T0 + 2 * H) },
      }),
    ).toEqual([['trace', 'CAUSE_TRACE_MISMATCH']]);
  });

  it('accepts each signal exit with its own trace', () => {
    expect(
      checkBotDecision({
        ...EXIT,
        cause: {
          kind: 'entry-no-longer-true',
          decidedAt: T0 + 3 * H,
          ceased: ['rules.long.entry'],
        },
        trace: {
          kind: 'entry-no-longer-true',
          before: trace(T0 + 2 * H),
          after: trace(T0 + 3 * H),
        },
      }),
    ).toEqual([]);
    expect(
      checkBotDecision({
        ...EXIT,
        cause: { kind: 'reversal', decidedAt: T0 + 5 * H },
        trace: { kind: 'reversal', opposite: trace(T0 + 5 * H, 'rules.short.entry') },
      }),
    ).toEqual([]);
  });

  // Une protection n'est pas une décision du bot ici (4a) : elle se lira chez Hyperliquid.
  it('refuses a protection, and an entry cause on an exit', () => {
    expect(codesOf({ ...EXIT, cause: { kind: 'protection', index: 0 } })).toEqual([
      ['cause', 'INVALID_FIELD'],
    ]);
    // Même datée comme une sortie sur signal, une protection reste refusée pour ce qu'elle est.
    expect(
      codesOf({
        ...EXIT,
        cause: { kind: 'protection', index: 0, decidedAt: T0 + 3 * H },
        trace: { kind: 'protection', rule: trace(T0 + 3 * H) },
      }),
    ).toEqual([['cause', 'INVALID_FIELD']]);
    expect(codesOf({ ...EXIT, cause: { kind: 'signal', branches: null } })).toEqual([
      ['cause', 'INVALID_FIELD'],
    ]);
  });

  // `exitBehavior` peut retenir une sortie : décidée avant, jamais après la bougie du passage.
  it('refuses an exit decided after the candle the pass decided on', () => {
    expect(codesOf({ ...EXIT, cause: { kind: 'exit-rule', decidedAt: T0 + 6 * H } })).toEqual([
      ['cause', 'INVALID_FIELD'],
    ]);
  });

  it.each([
    ['id', 'bd_123'],
    ['ownerId', 'not-an-id'],
    ['pairId', 'pr_xyz'],
    ['pairVersion', 0],
    ['coin', ' BTC'],
    ['interval', ''],
    ['side', 'BUY'],
    ['decisionCandleTime', -1],
    ['sentAt', '1796878800000'],
    ['filledBase', '1e-3'],
    ['fullyFilled', 'yes'],
    ['sharedTypesVersion', 'latest'],
    ['orders', [{ oid: 101, tif: 'Fok', filledBase: '0' }]],
    ['orders', [{ oid: 0, tif: 'Alo', filledBase: '0' }]],
    ['orders', [{ oid: 101, tif: 'Alo', filledBase: '0', extra: 1 }]],
    // ALO puis IOC : un ordre au marché du bot n'a jamais plus de deux tentatives.
    [
      'orders',
      [
        { oid: 101, tif: 'Alo', filledBase: '0' },
        { oid: 102, tif: 'Ioc', filledBase: '0' },
        { oid: 103, tif: 'Ioc', filledBase: '0' },
      ],
    ],
  ])('refuses a decision whose %s is %j', (field, value) => {
    expect(codesOf({ ...ENTRY, [field]: value })).toEqual([[field, 'INVALID_FIELD']]);
  });

  it('refuses an unknown field instead of storing it unread', () => {
    expect(codesOf({ ...ENTRY, note: 'hi' })).toEqual([['note', 'UNKNOWN_FIELD']]);
  });

  it(`refuses a decision over ${MAX_BOT_DECISION_CHARS} characters`, () => {
    const big = {
      ...ENTRY,
      coin: 'BTC',
      trace: { ...trace(T0), rule: 'x'.repeat(MAX_BOT_DECISION_CHARS) },
    };
    expect(codesOf(big)).toEqual([[undefined, 'TOO_LARGE']]);
  });

  it('refuses what is not an object', () => {
    expect(codesOf(null)).toEqual([[undefined, 'NOT_AN_OBJECT']]);
    expect(codesOf([ENTRY])).toEqual([[undefined, 'NOT_AN_OBJECT']]);
  });
});

describe('checkBotDecisionBatch', () => {
  it('accepts a batch of valid decisions', () => {
    expect(checkBotDecisionBatch({ decisions: [ENTRY, EXIT] })).toEqual([]);
  });

  it('names the decision at fault by its place in the batch', () => {
    expect(
      checkBotDecisionBatch({ decisions: [ENTRY, { ...EXIT, side: 'BUY' }] }).map((issue) => [
        issue.index,
        issue.field,
        issue.code,
      ]),
    ).toEqual([[1, 'side', 'INVALID_FIELD']]);
  });

  it('refuses the same decision twice in one batch', () => {
    expect(
      checkBotDecisionBatch({ decisions: [ENTRY, ENTRY] }).map((issue) => [
        issue.index,
        issue.code,
      ]),
    ).toEqual([[1, 'INVALID_BATCH']]);
  });

  it.each([
    ['an empty batch', { decisions: [] }],
    ['a batch over the limit', { decisions: Array(MAX_BOT_DECISIONS_PER_BATCH + 1).fill(ENTRY) }],
    ['a bare list', [ENTRY]],
    ['another field', { decisions: [ENTRY], extra: true }],
  ])('refuses %s', (_case, body) => {
    expect(checkBotDecisionBatch(body).map((issue) => issue.code)).toEqual(['INVALID_BATCH']);
  });
});
