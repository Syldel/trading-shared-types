import { describe, expect, it } from '@jest/globals';
import {
  checkMarketplacePublish,
  isPublishedStrategyId,
  type MarketplacePublish,
} from './strategy-marketplace.js';
import {
  MAX_STRATEGY_DESCRIPTION_LENGTH,
  type StrategyLibraryIssueCode,
} from './strategy-library.js';

/**
 * Ce que le compte accepte comme demande de publication. Le contenu publié n'en fait pas partie :
 * le compte copie ce qu'il range à la version nommée.
 */
const PUBLISH: MarketplacePublish = {
  strategyId: 'st_c0db1eb1-ee7a-4a02-9bdd-a3dbada738f0',
  version: 3,
  description: 'Long when the HMA 9 crosses above the HMA 21.',
};

const codesOf = (raw: unknown): StrategyLibraryIssueCode[] =>
  checkMarketplacePublish(raw).map((issue) => issue.code);

describe('checkMarketplacePublish', () => {
  it('accepts a document, its version on the account and a description', () => {
    expect(checkMarketplacePublish(PUBLISH)).toEqual([]);
  });

  it('refuses what is not an object', () => {
    expect(codesOf(null)).toEqual(['NOT_AN_OBJECT']);
    expect(codesOf([PUBLISH])).toEqual(['NOT_AN_OBJECT']);
  });

  // Le contenu publié est celui que le compte range, jamais celui de la requête.
  it('refuses a body that carries the content to publish', () => {
    const issues = checkMarketplacePublish({ ...PUBLISH, block: {} });

    expect(issues).toEqual([expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'block' })]);
  });

  it.each([
    ['missing', undefined],
    ['with a slash', 'st/1'],
  ])('refuses a strategy id %s', (_label, strategyId) => {
    expect(codesOf({ ...PUBLISH, strategyId })).toEqual(['INVALID_ID']);
  });

  // 0 désigne un document jamais rangé : il n'y a rien à copier.
  it.each([
    ['0', 0],
    ['fractional', 2.5],
    ['a text', '3'],
    ['missing', undefined],
  ])('refuses a version %s', (_label, version) => {
    expect(codesOf({ ...PUBLISH, version })).toEqual(['INVALID_VERSION']);
  });

  // Facultative dans la bibliothèque, obligatoire à la publication.
  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['blank', '   '],
    ['untrimmed', ' Crosses'],
    ['too long', 'a'.repeat(MAX_STRATEGY_DESCRIPTION_LENGTH + 1)],
  ])('refuses a description %s', (_label, description) => {
    expect(codesOf({ ...PUBLISH, description })).toEqual(['INVALID_DESCRIPTION']);
  });

  it('accepts a description at its maximum length', () => {
    expect(
      codesOf({ ...PUBLISH, description: 'a'.repeat(MAX_STRATEGY_DESCRIPTION_LENGTH) }),
    ).toEqual([]);
  });
});

describe('isPublishedStrategyId', () => {
  it('recognises "pub_" and a lowercase UUID', () => {
    expect(isPublishedStrategyId('pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c')).toBe(true);
  });

  it.each([
    ['a library id', 'st_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c'],
    ['a Mongo id', '6988f407ce0abe569e99edab'],
    ['an uppercase UUID', 'pub_5B0E7C1A-2F3D-4E8B-9A6C-1D2E3F4A5B6C'],
    ['a text with more after it', 'pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c/x'],
    ['not a text', 7],
  ])('refuses %s', (_label, id) => {
    expect(isPublishedStrategyId(id)).toBe(false);
  });
});
