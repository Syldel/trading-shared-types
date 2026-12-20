import { describe, expect, it } from '@jest/globals';
import { MAX_PAIR_HISTORY_WINDOW_MS } from './pair-history.js';
import { PAIR_REVIEW_ROUTE, pairReviewPath, readPairReviewQuery } from './pair-review.js';

const PAIR = 'pr_00112233445566778899aabb';
const T0 = 1_796_878_800_000;
const DAY = 24 * 3_600_000;

describe('readPairReviewQuery', () => {
  it('reads the pair of the path and the window of the URL', () => {
    expect(readPairReviewQuery(PAIR, { from: String(T0), to: String(T0 + DAY) })).toEqual({
      query: { pairId: PAIR, from: T0, to: T0 + DAY },
      issues: [],
    });
  });

  // Le compte se lit dans le jeton : un `ownerId` en paramètre choisirait celui d'un autre.
  it('refuses an account given as a parameter', () => {
    const reading = readPairReviewQuery(PAIR, {
      ownerId: '6988f407ce0abe569e99edab',
      from: String(T0),
      to: String(T0 + DAY),
    });
    expect(reading.query).toBeNull();
    expect(reading.issues).toEqual([
      expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'ownerId' }),
    ]);
  });

  it('refuses a pair that cannot exist', () => {
    expect(readPairReviewQuery('BTC', { from: String(T0), to: String(T0 + DAY) }).issues).toEqual([
      expect.objectContaining({ code: 'INVALID_FIELD', field: 'pairId' }),
    ]);
  });

  it('refuses the windows the history refuses, with the same issues', () => {
    expect(
      readPairReviewQuery(PAIR, { from: T0, to: T0 + MAX_PAIR_HISTORY_WINDOW_MS + 1 }).issues,
    ).toEqual([expect.objectContaining({ code: 'WINDOW_TOO_LONG', field: 'to' })]);
    expect(readPairReviewQuery(PAIR, { from: T0, to: T0 }).issues).toEqual([
      expect.objectContaining({ code: 'INVALID_FIELD', field: 'to' }),
    ]);
    expect(readPairReviewQuery(PAIR, { from: '1e12', to: String(T0) }).issues).toEqual([
      expect.objectContaining({ code: 'INVALID_FIELD', field: 'from' }),
    ]);
  });

  it('says every fault at once', () => {
    expect(readPairReviewQuery('x', { coin: 'BTC' }).issues.map((issue) => issue.field)).toEqual([
      'coin',
      'pairId',
      'from',
      'to',
    ]);
  });

  it('refuses a query that is not an object of parameters', () => {
    expect(readPairReviewQuery(PAIR, null).query).toBeNull();
  });
});

describe('pairReviewPath', () => {
  it('fills the route with the pair', () => {
    expect(pairReviewPath(PAIR)).toBe(PAIR_REVIEW_ROUTE.replace(':pairId', PAIR));
  });
});
