import { describe, expect, it } from '@jest/globals';
import {
  MAX_PAIR_HISTORY_WINDOW_MS,
  readPairHistoryQuery,
  type PairHistoryVersion,
} from './pair-history.js';

const OWNER = '6988f407ce0abe569e99edab';
const PAIR = 'pr_00112233445566778899aabb';
const T0 = 1_796_878_800_000;
const DAY = 24 * 3_600_000;

/** Une requête telle qu'Express la lit d'une URL : des textes. */
const urlQuery = (overrides: Record<string, unknown> = {}) => ({
  ownerId: OWNER,
  pairId: PAIR,
  from: String(T0),
  to: String(T0 + DAY),
  ...overrides,
});

const codesOf = (raw: unknown) => readPairHistoryQuery(raw).issues.map((issue) => issue.code);
const fieldsOf = (raw: unknown) => readPairHistoryQuery(raw).issues.map((issue) => issue.field);

describe('readPairHistoryQuery', () => {
  it('reads the times of a URL as numbers', () => {
    expect(readPairHistoryQuery(urlQuery())).toEqual({
      query: { ownerId: OWNER, pairId: PAIR, from: T0, to: T0 + DAY },
      issues: [],
    });
  });

  it('takes the times as numbers too, as the bot holds them', () => {
    expect(readPairHistoryQuery(urlQuery({ from: T0, to: T0 + DAY })).query).toEqual({
      ownerId: OWNER,
      pairId: PAIR,
      from: T0,
      to: T0 + DAY,
    });
  });

  it('refuses an unknown parameter rather than ignoring it', () => {
    const reading = readPairHistoryQuery(urlQuery({ coin: 'BTC' }));
    expect(reading.query).toBeNull();
    expect(reading.issues).toEqual([
      expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'coin' }),
    ]);
  });

  it('refuses an account or a pair that cannot exist', () => {
    expect(fieldsOf(urlQuery({ ownerId: 'not-an-account' }))).toEqual(['ownerId']);
    expect(fieldsOf(urlQuery({ pairId: '00112233445566778899aabb' }))).toEqual(['pairId']);
    expect(fieldsOf(urlQuery({ ownerId: undefined, pairId: undefined }))).toEqual([
      'ownerId',
      'pairId',
    ]);
  });

  // Number('1e12') et Number(' 5') sont des nombres : seul un texte de chiffres est un instant d'URL.
  it.each([
    ['1e12'],
    ['-1'],
    ['1.5'],
    [' 1796878800000'],
    [''],
    ['abc'],
    [[String(T0)]],
    [1.5],
    [-1],
  ])('refuses %j as a time', (from) => {
    expect(fieldsOf(urlQuery({ from }))).toEqual(['from']);
  });

  it('refuses a window that ends where it starts, or before', () => {
    expect(fieldsOf(urlQuery({ to: String(T0) }))).toEqual(['to']);
    expect(fieldsOf(urlQuery({ to: String(T0 - 1) }))).toEqual(['to']);
  });

  it('takes a window of 31 days exactly, and refuses one millisecond more', () => {
    expect(codesOf(urlQuery({ to: String(T0 + MAX_PAIR_HISTORY_WINDOW_MS) }))).toEqual([]);
    expect(codesOf(urlQuery({ to: String(T0 + MAX_PAIR_HISTORY_WINDOW_MS + 1) }))).toEqual([
      'WINDOW_TOO_LONG',
    ]);
    expect(MAX_PAIR_HISTORY_WINDOW_MS).toBe(31 * DAY);
  });

  it('says every fault at once', () => {
    expect(codesOf(urlQuery({ ownerId: 'x', from: 'y', extra: '1' }))).toEqual([
      'UNKNOWN_FIELD',
      'INVALID_FIELD',
      'INVALID_FIELD',
    ]);
  });

  it('refuses a query that is not an object of parameters', () => {
    expect(codesOf(null)).toEqual(['INVALID_FIELD']);
    expect(codesOf([urlQuery()])).toEqual(['INVALID_FIELD']);
  });
});

describe('PairHistoryVersion', () => {
  it('ends a period with its cause, or leaves both open for the current version', () => {
    const base = {
      id: PAIR,
      version: 3,
      name: 'xyz:BRENTOIL',
      ratio: 1,
      interval: '15' as const,
      validFrom: T0,
    };
    const ended: PairHistoryVersion = { ...base, validTo: T0 + DAY, endedBy: 'replaced' };
    const current: PairHistoryVersion = { ...base, validTo: null, endedBy: null };
    // @ts-expect-error une période fermée dit ce qui l'a fermée
    const endedWithoutCause: PairHistoryVersion = { ...base, validTo: T0 + DAY, endedBy: null };
    // @ts-expect-error la version courante n'a pas de fin
    const currentWithCause: PairHistoryVersion = { ...base, validTo: null, endedBy: 'deleted' };
    expect([ended, current, endedWithoutCause, currentWithCause]).toHaveLength(4);
  });
});
