import { describe, expect, it } from '@jest/globals';
import {
  checkMarketplaceImport,
  checkMarketplacePublish,
  hasPublishableDescription,
  isPublishedStrategyId,
  type MarketplaceImport,
  type MarketplacePublish,
} from './strategy-marketplace.js';
import type { StrategyLibraryIssueCode } from './strategy-library.js';

/**
 * Ce que le compte accepte comme demande de publication. Le contenu publié n'en fait pas partie :
 * le compte copie ce qu'il range à la version nommée.
 */
const PUBLISH: MarketplacePublish = {
  strategyId: 'st_c0db1eb1-ee7a-4a02-9bdd-a3dbada738f0',
  version: 3,
};

const codesOf = (raw: unknown): StrategyLibraryIssueCode[] =>
  checkMarketplacePublish(raw).map((issue) => issue.code);

describe('checkMarketplacePublish', () => {
  it('accepts a document and its version on the account', () => {
    expect(checkMarketplacePublish(PUBLISH)).toEqual([]);
  });

  it('refuses what is not an object', () => {
    expect(codesOf(null)).toEqual(['NOT_AN_OBJECT']);
    expect(codesOf([PUBLISH])).toEqual(['NOT_AN_OBJECT']);
  });

  // Le contenu publié est celui que le compte range, jamais celui de la requête.
  // La description en fait partie depuis 0.48.0 : une app plus ancienne, qui l'envoie encore, est
  // refusée au lieu de voir son texte ignoré.
  it.each([
    ['block', {}],
    ['name', 'Basic HMA 9X21'],
    ['description', 'Long when the HMA 9 crosses above the HMA 21.'],
  ])('refuses a body that carries the %s to publish', (field, value) => {
    const issues = checkMarketplacePublish({ ...PUBLISH, [field]: value });

    expect(issues).toEqual([expect.objectContaining({ code: 'UNKNOWN_FIELD', field })]);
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
});

/** Facultative dans la bibliothèque, obligatoire à la publication. */
describe('hasPublishableDescription', () => {
  it('accepts a document that says what the strategy does', () => {
    expect(hasPublishableDescription({ description: 'Buys a breakout.' })).toBe(true);
  });

  it.each([
    ['no description', {}],
    ['an empty description', { description: '' }],
    ['a description made of spaces and line breaks', { description: ' \n ' }],
  ])('refuses a document with %s', (_label, document) => {
    expect(hasPublishableDescription(document)).toBe(false);
  });

  // La bibliothèque l'accepte, et le compte publie ce qu'il range : rien à refuser ni à réécrire.
  it('accepts a description with spaces around it', () => {
    expect(hasPublishableDescription({ description: ' Buys a breakout.\n' })).toBe(true);
  });
});

/** Ce que le compte accepte comme demande d'import : l'`id` de la copie et la version vue. */
describe('checkMarketplaceImport', () => {
  const IMPORT: MarketplaceImport = { id: 'st_7f3c2a10-5d6e-4b8f-9a01-23456789abcd', version: 2 };
  const importCodes = (raw: unknown): StrategyLibraryIssueCode[] =>
    checkMarketplaceImport(raw).map((issue) => issue.code);

  it('accepts the id of the copy and the published version the app shows', () => {
    expect(checkMarketplaceImport(IMPORT)).toEqual([]);
  });

  it('refuses what is not an object', () => {
    expect(importCodes(null)).toEqual(['NOT_AN_OBJECT']);
    expect(importCodes([IMPORT])).toEqual(['NOT_AN_OBJECT']);
  });

  // Le compte copie ce qu'il publie et pose l'origine : le corps n'apporte ni l'un ni l'autre.
  it.each(['block', 'name', 'forkedFrom'])('refuses a body that carries %s', (field) => {
    expect(checkMarketplaceImport({ ...IMPORT, [field]: {} })).toEqual([
      expect.objectContaining({ code: 'UNKNOWN_FIELD', field }),
    ]);
  });

  it.each([
    ['no id', undefined],
    ['an empty id', ''],
    ['an id with a space', 'st 1'],
    ['an id of 81 characters', 'a'.repeat(81)],
  ])('refuses %s', (_label, id) => {
    expect(checkMarketplaceImport({ ...IMPORT, id })).toEqual([
      expect.objectContaining({ code: 'INVALID_ID', field: 'id' }),
    ]);
  });

  it.each([
    ['version 0', 0],
    ['a fractional version', 1.5],
    ['a version as text', '2'],
    ['no version', undefined],
  ])('refuses %s', (_label, version) => {
    expect(checkMarketplaceImport({ ...IMPORT, version })).toEqual([
      expect.objectContaining({ code: 'INVALID_VERSION', field: 'version' }),
    ]);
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
