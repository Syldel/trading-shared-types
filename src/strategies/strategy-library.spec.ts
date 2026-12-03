import { describe, expect, it } from '@jest/globals';
import {
  checkForkedFromChange,
  checkStrategyLibraryDocument,
  checkStrategyLibraryExpectedVersion,
  checkStrategyLibraryWrite,
  MAX_STRATEGY_DESCRIPTION_LENGTH,
  MAX_STRATEGY_DOCUMENT_CHARS,
  MAX_STRATEGY_NAME_LENGTH,
  type StrategyLibraryDocument,
  type StrategyLibraryIssueCode,
} from './strategy-library.js';
import type { LogicalGroup } from './strategy-engine.type.js';

/**
 * Ce que le compte accepte de ranger dans la bibliothèque. Il ne connaît pas le catalogue : il
 * contrôle la forme et la taille, jamais le sens. L'app applique le même contrôle avant d'envoyer.
 */
const ABOVE_100: LogicalGroup = {
  type: 'logical',
  operator: 'AND',
  conditions: [
    {
      type: 'comparison',
      left: { type: 'price', field: 'close' },
      operator: 'GT',
      right: { type: 'number', value: 100 },
    },
  ],
};

/** Un document tel que l'app l'écrit aujourd'hui : `st_` et un UUID, la forme 2. */
const DOCUMENT: StrategyLibraryDocument = {
  id: 'st_c0db1eb1-ee7a-4a02-9bdd-a3dbada738f0',
  name: 'Basic HMA 9X21',
  block: {
    exitBehavior: 'STRATEGY_SIGNAL',
    long: { signals: { enabled: true, entry: ABOVE_100 } },
  },
  createdAt: 1_795_000_000_000,
  updatedAt: 1_795_000_100_000,
  schemaVersion: 2,
};

const codesOf = (raw: unknown): StrategyLibraryIssueCode[] =>
  checkStrategyLibraryDocument(raw).map((issue) => issue.code);

describe('checkStrategyLibraryDocument', () => {
  it('accepts a document as the app writes it', () => {
    expect(checkStrategyLibraryDocument(DOCUMENT)).toEqual([]);
  });

  // Le compte range les brouillons : le sens d'un bloc appartient au bot.
  it('accepts a draft with no rule at all', () => {
    expect(codesOf({ ...DOCUMENT, block: { exitBehavior: 'STRATEGY_SIGNAL' } })).toEqual([]);
  });

  it('accepts the fallback id the app produces without crypto.randomUUID', () => {
    expect(codesOf({ ...DOCUMENT, id: 'st_mfz3k2a1_4' })).toEqual([]);
  });

  // Un build plus récent peut écrire une forme 3 : le compte la range sans l'interpréter.
  it('accepts a schema version newer than this package knows', () => {
    expect(codesOf({ ...DOCUMENT, schemaVersion: 3 })).toEqual([]);
  });

  it('refuses what is not an object', () => {
    expect(codesOf(null)).toEqual(['NOT_AN_OBJECT']);
    expect(codesOf([DOCUMENT])).toEqual(['NOT_AN_OBJECT']);
    expect(codesOf('{}')).toEqual(['NOT_AN_OBJECT']);
  });

  // Rangé sans être lu, il vieillirait en silence ; écarté, il disparaîtrait sans être vu.
  it('names an unknown field instead of storing or dropping it', () => {
    const issues = checkStrategyLibraryDocument({ ...DOCUMENT, rules: {} });

    expect(issues).toEqual([expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'rules' })]);
  });

  // Un document 1 porte `rules` et non `block` : l'app le migre avant de l'envoyer.
  it('refuses a document of schema 1, which the app migrates first', () => {
    const schema1 = { ...DOCUMENT, block: undefined, rules: {}, schemaVersion: 1 };

    expect(codesOf(schema1)).toEqual(['UNKNOWN_FIELD', 'INVALID_BLOCK', 'INVALID_SCHEMA_VERSION']);
  });

  it.each([
    ['empty', ''],
    ['with a space', 'st 1'],
    ['with a slash', 'st/1'],
    ['too long', `st_${'a'.repeat(78)}`],
    ['not a text', 42],
  ])('refuses an id %s', (_label, id) => {
    expect(codesOf({ ...DOCUMENT, id })).toEqual(['INVALID_ID']);
  });

  it.each([
    ['empty', ''],
    ['blank', '   '],
    // L'app enregistre un nom rogné : un espace en bord dit un document écrit ailleurs.
    ['untrimmed', ' Breakout'],
    ['too long', 'a'.repeat(MAX_STRATEGY_NAME_LENGTH + 1)],
    ['missing', undefined],
  ])('refuses a name %s', (_label, name) => {
    expect(codesOf({ ...DOCUMENT, name })).toEqual(['INVALID_NAME']);
  });

  it('accepts a name at its maximum length', () => {
    expect(codesOf({ ...DOCUMENT, name: 'a'.repeat(MAX_STRATEGY_NAME_LENGTH) })).toEqual([]);
  });

  it('accepts no description, and refuses one too long or not a text', () => {
    expect(codesOf({ ...DOCUMENT, description: 'Crosses' })).toEqual([]);
    expect(
      codesOf({ ...DOCUMENT, description: 'a'.repeat(MAX_STRATEGY_DESCRIPTION_LENGTH + 1) }),
    ).toEqual(['INVALID_DESCRIPTION']);
    expect(codesOf({ ...DOCUMENT, description: 3 })).toEqual(['INVALID_DESCRIPTION']);
  });

  it.each([
    ['missing', undefined],
    ['an array', []],
    ['null', null],
  ])('refuses a block %s', (_label, block) => {
    expect(codesOf({ ...DOCUMENT, block })).toEqual(['INVALID_BLOCK']);
  });

  it.each([
    ['below 2', 1],
    ['not whole', 2.5],
    ['a text', '2'],
  ])('refuses a schema version %s', (_label, schemaVersion) => {
    expect(codesOf({ ...DOCUMENT, schemaVersion })).toEqual(['INVALID_SCHEMA_VERSION']);
  });

  it.each([
    ['an ISO text', '2026-11-27T10:00:00Z'],
    ['negative', -1],
    ['fractional', 1.5],
  ])('refuses an edit time that is %s', (_label, updatedAt) => {
    expect(checkStrategyLibraryDocument({ ...DOCUMENT, updatedAt })).toEqual([
      expect.objectContaining({ code: 'INVALID_TIMESTAMP', field: 'updatedAt' }),
    ]);
  });

  describe('the published version a copy comes from (forkedFrom)', () => {
    const FORKED_FROM = {
      publishedId: 'pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c',
      version: 2,
      name: 'Basic HMA 9X21',
      author: 'rabby_01',
    };

    it('accepts a copy imported from the marketplace', () => {
      expect(codesOf({ ...DOCUMENT, forkedFrom: FORKED_FROM })).toEqual([]);
    });

    it.each([
      ['not an object', 'pub_x'],
      ['without its name', { ...FORKED_FROM, name: undefined }],
      ['with an untrimmed author', { ...FORKED_FROM, author: ' rabby_01' }],
      ['at version 0', { ...FORKED_FROM, version: 0 }],
      ['at a fractional version', { ...FORKED_FROM, version: 1.5 }],
      // L'id d'un document de la bibliothèque n'est pas celui d'une fiche publiée.
      [
        'naming a library id',
        { ...FORKED_FROM, publishedId: 'st_c0db1eb1-ee7a-4a02-9bdd-a3dbada738f0' },
      ],
      [
        'with an uppercase UUID',
        { ...FORKED_FROM, publishedId: 'pub_5B0E7C1A-2F3D-4E8B-9A6C-1D2E3F4A5B6C' },
      ],
      ['with an unknown field', { ...FORKED_FROM, url: 'https://example.com' }],
    ])('refuses a forkedFrom %s, as one issue', (_label, forkedFrom) => {
      expect(checkStrategyLibraryDocument({ ...DOCUMENT, forkedFrom })).toEqual([
        expect.objectContaining({ code: 'INVALID_FORKED_FROM', field: 'forkedFrom' }),
      ]);
    });

    it('names every problem of a forkedFrom in its message', () => {
      const [issue] = checkStrategyLibraryDocument({
        ...DOCUMENT,
        forkedFrom: { ...FORKED_FROM, version: 0, url: 'x' },
      });

      expect(issue?.message).toContain('unknown fields url');
      expect(issue?.message).toContain('version must be an integer of at least 1');
    });
  });

  describe('the size of a document', () => {
    /** Un document dont le JSON fait exactement `size` caractères, rempli par son bloc. */
    function documentOfSize(size: number): unknown {
      const padded = (length: number) => ({
        ...DOCUMENT,
        block: { ...DOCUMENT.block, short: { note: 'x'.repeat(length) } },
      });
      return padded(size - JSON.stringify(padded(0)).length);
    }

    it('accepts a document at the limit', () => {
      const document = documentOfSize(MAX_STRATEGY_DOCUMENT_CHARS);

      expect(JSON.stringify(document).length).toBe(MAX_STRATEGY_DOCUMENT_CHARS);
      expect(codesOf(document)).toEqual([]);
    });

    it('refuses a document one character above the limit, saying how long it is', () => {
      const issues = checkStrategyLibraryDocument(documentOfSize(MAX_STRATEGY_DOCUMENT_CHARS + 1));

      expect(issues.map((issue) => issue.code)).toEqual(['DOCUMENT_TOO_LARGE']);
      expect(issues[0]?.message).toContain(String(MAX_STRATEGY_DOCUMENT_CHARS + 1));
    });
  });

  // Chaque anomalie est nommée : corriger l'une ne doit pas en révéler une autre au tour suivant.
  it('reports every issue at once', () => {
    expect(codesOf({ id: '', name: '', block: null, schemaVersion: 1 })).toEqual([
      'INVALID_ID',
      'INVALID_NAME',
      'INVALID_BLOCK',
      'INVALID_SCHEMA_VERSION',
      'INVALID_TIMESTAMP',
      'INVALID_TIMESTAMP',
    ]);
  });
});

describe('checkStrategyLibraryWrite', () => {
  const write = (body: Record<string, unknown>) => checkStrategyLibraryWrite(body, DOCUMENT.id);

  it('accepts a first write at version 0', () => {
    expect(write({ document: DOCUMENT, expectedVersion: 0 })).toEqual([]);
  });

  it('accepts a write at a stored version', () => {
    expect(write({ document: DOCUMENT, expectedVersion: 7 })).toEqual([]);
  });

  // Un corps envoyé à la mauvaise adresse rangerait le document sous un autre `id`.
  it('refuses a document sent to the address of another id', () => {
    const issues = checkStrategyLibraryWrite(
      { document: DOCUMENT, expectedVersion: 0 },
      'st_other',
    );

    expect(issues).toEqual([
      expect.objectContaining({ code: 'ID_MISMATCH', field: 'document.id' }),
    ]);
    expect(issues[0]?.message).toContain('st_other');
  });

  it('names the fields of the document under document.', () => {
    expect(write({ document: { ...DOCUMENT, name: '' }, expectedVersion: 0 })).toEqual([
      expect.objectContaining({ code: 'INVALID_NAME', field: 'document.name' }),
    ]);
  });

  it('refuses a missing document as a document issue', () => {
    expect(write({ expectedVersion: 0 })).toEqual([
      expect.objectContaining({ code: 'NOT_AN_OBJECT', field: 'document' }),
    ]);
  });

  it.each([
    ['a negative version', -1],
    ['a fractional version', 1.5],
    ['a version as text', '3'],
    ['no version', undefined],
  ])('refuses %s', (_label, expectedVersion) => {
    expect(write({ document: DOCUMENT, expectedVersion }).map((issue) => issue.code)).toEqual([
      'INVALID_EXPECTED_VERSION',
    ]);
  });

  // Rangé sans être lu, un champ de plus vieillirait en silence.
  it('refuses an unknown field of the body', () => {
    expect(write({ document: DOCUMENT, expectedVersion: 0, force: true })).toEqual([
      expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'force' }),
    ]);
  });

  it('refuses a body that is not an object', () => {
    expect(checkStrategyLibraryWrite([], DOCUMENT.id).map((issue) => issue.code)).toEqual([
      'NOT_AN_OBJECT',
    ]);
  });

  describe('the origin of a copy, which only the account sets (0.47.0)', () => {
    const ORIGIN = {
      publishedId: 'pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c',
      version: 2,
      name: 'Basic HMA 9X21',
      author: 'rabby_01',
    };

    // Mesuré le 2026-12-03 : un compte qui prenait l'origine du client rangeait celle d'une fiche
    // dépubliée. Une copie naît de l'import, où le compte la pose lui-même.
    it('refuses an origin in a new document', () => {
      const issues = write({ document: { ...DOCUMENT, forkedFrom: ORIGIN }, expectedVersion: 0 });

      expect(issues).toEqual([
        expect.objectContaining({
          code: 'FORKED_FROM_SET_BY_ACCOUNT',
          field: 'document.forkedFrom',
        }),
      ]);
      expect(issues[0]?.message).toContain('POST /marketplace/:publishedId/import');
    });

    // Un client relit le document et le renvoie tel quel : il ne reçoit jamais d'erreur pour ça.
    // L'égalité avec l'origine rangée, elle, se juge contre le compte (`checkForkedFromChange`).
    it('lets a replace carry the origin it read', () => {
      expect(write({ document: { ...DOCUMENT, forkedFrom: ORIGIN }, expectedVersion: 3 })).toEqual(
        [],
      );
    });

    it('names both problems of a malformed origin in a new document', () => {
      const issues = write({
        document: { ...DOCUMENT, forkedFrom: { ...ORIGIN, version: 0 } },
        expectedVersion: 0,
      });

      expect(issues.map((issue) => issue.code).sort()).toEqual([
        'FORKED_FROM_SET_BY_ACCOUNT',
        'INVALID_FORKED_FROM',
      ]);
    });
  });
});

describe('checkStrategyLibraryExpectedVersion', () => {
  // On ne supprime que ce qui a été rangé : une suppression à 0 ne désigne rien.
  it('refuses version 0 for a deletion', () => {
    expect(checkStrategyLibraryExpectedVersion(0, 1).map((issue) => issue.code)).toEqual([
      'INVALID_EXPECTED_VERSION',
    ]);
  });

  it('accepts version 1 for a deletion', () => {
    expect(checkStrategyLibraryExpectedVersion(1, 1)).toEqual([]);
  });
});

/**
 * `forkedFrom` à un remplacement : gardé quand il manque (0.46.0), écrit par le compte seul
 * (0.47.0). Mesuré le 2026-12-02 : une app qui ne connaissait pas le champ renvoyait la copie sans
 * lui, et elle perdait son origine.
 */
describe('checkForkedFromChange', () => {
  const ORIGIN = {
    publishedId: 'pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c',
    version: 2,
    name: 'Basic HMA 9X21',
    author: 'rabby_01',
  };
  const codes = (stored: typeof ORIGIN | undefined, sent: typeof ORIGIN | undefined) =>
    checkForkedFromChange(stored, sent).map((issue) => `${issue.code}:${issue.field}`);

  // Une app plus ancienne ne le connaît pas : le compte garde le sien.
  it('lets a write without it through, whatever the account holds', () => {
    expect(codes(ORIGIN, undefined)).toEqual([]);
    expect(codes(undefined, undefined)).toEqual([]);
  });

  it('lets the same origin through, whatever the order of its keys', () => {
    const reordered = {
      author: ORIGIN.author,
      name: ORIGIN.name,
      version: ORIGIN.version,
      publishedId: ORIGIN.publishedId,
    };

    expect(codes(ORIGIN, reordered)).toEqual([]);
  });

  it.each([
    ['another listing', { publishedId: 'pub_00000000-0000-4000-8000-000000000000' }],
    ['another version', { version: 3 }],
    ['another name', { name: 'Renamed' }],
    ['another author', { author: 'someone' }],
  ])('refuses %s', (_label, change) => {
    expect(codes(ORIGIN, { ...ORIGIN, ...change })).toEqual([
      'FORKED_FROM_SET_BY_ACCOUNT:document.forkedFrom',
    ]);
  });

  it('refuses an origin added to a document stored without one', () => {
    expect(codes(undefined, ORIGIN)).toEqual(['FORKED_FROM_SET_BY_ACCOUNT:document.forkedFrom']);
  });

  it('names the origin the account holds when a change is refused', () => {
    const [issue] = checkForkedFromChange(ORIGIN, { ...ORIGIN, version: 3 });

    expect(issue?.message).toBe(
      'The origin of a copy is set by the account only: this document rests on pub_5b0e7c1a-2f3d-4e8b-9a6c-1d2e3f4a5b6c version 2 ("Basic HMA 9X21" by rabby_01).',
    );
  });
});
