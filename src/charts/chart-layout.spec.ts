import { describe, expect, it } from '@jest/globals';
import {
  CHART_COIN_PATTERN,
  checkChartLayoutCoin,
  checkChartLayoutDocument,
  checkChartLayoutExpectedVersion,
  checkChartLayoutWrite,
  MAX_CHART_LAYOUT_DOCUMENT_CHARS,
  type ChartLayoutDocument,
  type ChartLayoutIssueCode,
} from './chart-layout.js';

/**
 * Ce que le compte accepte de ranger pour un chart de la watchlist. Il ne connaît ni les marchés ni
 * les intervalles, et ne lit pas la configuration : il contrôle l'enveloppe et la taille. L'app
 * applique le même contrôle avant d'envoyer.
 */

/** Un chart tel que l'app l'écrira : une paire HIP-3, sa configuration dans `layout`. */
const DOCUMENT: ChartLayoutDocument = {
  coin: 'xyz:BRENTOIL',
  interval: '4h',
  addedAt: 1_795_000_000_000,
  updatedAt: 1_795_000_100_000,
  schemaVersion: 1,
  layout: {
    activeIndicators: [
      {
        id: 'ema-6f1c2b9e-1d4a-4c55-9a51-2f7f3c0b8e11',
        request: { name: 'ema', period: 21 },
        visible: true,
        color: '#2962FF',
      },
    ],
    strategyRefs: [{ strategyId: 'st_c0db1eb1-ee7a-4a02-9bdd-a3dbada738f0', visible: true }],
    expressionRefs: [],
  },
};

const codesOf = (raw: unknown): ChartLayoutIssueCode[] =>
  checkChartLayoutDocument(raw).map((issue) => issue.code);

describe('checkChartLayoutDocument', () => {
  it('accepts a chart as the app writes it', () => {
    expect(checkChartLayoutDocument(DOCUMENT)).toEqual([]);
  });

  describe('the pair, which is the identity of the chart', () => {
    // Relevés sur l'API publique le 2026-12-15 : un perp standard, un perp à préfixe `k`, deux
    // perps HIP-3 dont le plus long, et trois paires spot sous le nom que la watchlist range.
    it.each([
      'BTC',
      'kPEPE',
      'xyz:BRENTOIL',
      'vntl:ANTHROPIC',
      'HYPE/USDC',
      'PURR/USDC',
      'BTC/USDC',
    ])('accepts the market name %s', (coin) => {
      expect(codesOf({ ...DOCUMENT, coin })).toEqual([]);
    });

    it('accepts two parts of 20 characters, more than twice the longest measured', () => {
      expect(codesOf({ ...DOCUMENT, coin: `${'a'.repeat(20)}:${'A'.repeat(20)}` })).toEqual([]);
      expect(codesOf({ ...DOCUMENT, coin: 'A'.repeat(20) })).toEqual([]);
    });

    it.each([
      ['empty', ''],
      ['with a part too long', 'A'.repeat(21)],
      ['with a quote too long', `HYPE/${'A'.repeat(21)}`],
      ['with a space', 'BRENT OIL'],
      ['untrimmed', ' BTC'],
      ['starting with the dex separator', ':BTC'],
      ['starting with a slash', '/USDC'],
      ['ending with a separator', 'xyz:'],
      ['with two separators', 'xyz:HYPE/USDC'],
      ['under its spot protocol name, which the watchlist never stores', '@107'],
      ['written as another place writes it', 'BTC-USD'],
      ['breaking a query string', 'BTC&expectedVersion=1'],
      ['carrying a fragment', 'BTC#1'],
      ['carrying an escape', 'HYPE%2FUSDC'],
      ['outside ASCII', 'BTÇ'],
      ['with a control character', 'BTC\n'],
      ['not a text', 42],
      ['missing', undefined],
    ])('refuses a pair %s', (_label, coin) => {
      expect(codesOf({ ...DOCUMENT, coin })).toEqual(['INVALID_COIN']);
    });

    // Exporté pour que l'app ne le recopie pas : il doit dire ce que dit le contrôle.
    it('exports the pattern the check applies', () => {
      expect(CHART_COIN_PATTERN.test('xyz:BRENTOIL')).toBe(true);
      expect(CHART_COIN_PATTERN.test('BRENT OIL')).toBe(false);
    });
  });

  describe('the candle interval', () => {
    // `CANDLE_INTERVALS` de @syldel/hl-shared-types au 2026-12-15, recopiés ici pour l'épreuve
    // seulement : le contrat ne dépend pas d'un exchange, et ne contrôle qu'une forme.
    it.each([
      '1m',
      '3m',
      '5m',
      '15m',
      '30m',
      '1h',
      '2h',
      '4h',
      '8h',
      '12h',
      '1d',
      '3d',
      '1w',
      '1M',
    ])('accepts the Hyperliquid interval %s', (interval) => {
      expect(codesOf({ ...DOCUMENT, interval })).toEqual([]);
    });

    it.each([
      ['an app label', '4H'],
      ['a ChartInterval code in minutes', '240'],
      ['a ChartInterval code for a day', '1D'],
      ['without a number', 'h'],
      ['starting with zero', '0m'],
      ['with an unknown unit', '5s'],
      ['empty', ''],
      ['not a text', 60],
      ['missing', undefined],
    ])('refuses an interval that is %s', (_label, interval) => {
      expect(codesOf({ ...DOCUMENT, interval })).toEqual(['INVALID_INTERVAL']);
    });
  });

  describe('the layout, stored without being read', () => {
    it('accepts an empty layout', () => {
      expect(codesOf({ ...DOCUMENT, layout: {} })).toEqual([]);
    });

    // Ce que la personnalisation des indicateurs ajoutera ne demande pas de redéployer le compte.
    it('accepts fields of the layout this package does not know', () => {
      expect(
        codesOf({ ...DOCUMENT, layout: { ...DOCUMENT.layout, drawings: [{ x: 1 }] } }),
      ).toEqual([]);
    });

    it.each([
      ['missing', undefined],
      ['an array', []],
      ['null', null],
      ['a text', '{}'],
    ])('refuses a layout %s', (_label, layout) => {
      expect(codesOf({ ...DOCUMENT, layout })).toEqual(['INVALID_LAYOUT']);
    });
  });

  it('refuses what is not an object', () => {
    expect(codesOf(null)).toEqual(['NOT_AN_OBJECT']);
    expect(codesOf([DOCUMENT])).toEqual(['NOT_AN_OBJECT']);
    expect(codesOf('{}')).toEqual(['NOT_AN_OBJECT']);
  });

  // Le document de la watchlist au 2026-12-15 porte ses trois listes à plat : sur le compte, elles
  // voyagent dans `layout`, et l'enveloppe le dit au lieu de les ranger sans les lire.
  it('names the configuration fields sent outside the layout', () => {
    const { layout, ...envelope } = DOCUMENT;
    const issues = checkChartLayoutDocument({ ...envelope, ...layout });

    expect(issues.map((issue) => [issue.code, issue.field])).toEqual([
      ['UNKNOWN_FIELD', 'activeIndicators'],
      ['UNKNOWN_FIELD', 'strategyRefs'],
      ['UNKNOWN_FIELD', 'expressionRefs'],
      ['INVALID_LAYOUT', 'layout'],
    ]);
    expect(issues[0]?.message).toContain('goes in layout');
  });

  // Un build plus récent peut écrire une forme 2 : le compte la range sans l'interpréter, et c'est
  // l'app qui refuse de la réécrire.
  it('accepts a schema version newer than this package knows', () => {
    expect(codesOf({ ...DOCUMENT, schemaVersion: 7 })).toEqual([]);
  });

  it.each([
    ['below 1', 0],
    ['not whole', 1.5],
    ['a text', '1'],
    ['missing', undefined],
  ])('refuses a schema version %s', (_label, schemaVersion) => {
    expect(codesOf({ ...DOCUMENT, schemaVersion })).toEqual(['INVALID_SCHEMA_VERSION']);
  });

  it.each([
    ['an ISO text', '2026-12-15T10:00:00Z'],
    ['negative', -1],
    ['fractional', 1.5],
    ['missing', undefined],
  ])('refuses an addition time that is %s', (_label, addedAt) => {
    expect(checkChartLayoutDocument({ ...DOCUMENT, addedAt })).toEqual([
      expect.objectContaining({ code: 'INVALID_TIMESTAMP', field: 'addedAt' }),
    ]);
  });

  it.each([
    ['an ISO text', '2026-12-15T10:00:00Z'],
    ['negative', -1],
    ['fractional', 1.5],
    ['missing', undefined],
  ])('refuses an edit time that is %s', (_label, updatedAt) => {
    expect(checkChartLayoutDocument({ ...DOCUMENT, updatedAt })).toEqual([
      expect.objectContaining({ code: 'INVALID_TIMESTAMP', field: 'updatedAt' }),
    ]);
  });

  // Ajouté sur un appareil, modifié sur un autre dont l'horloge retarde : les deux sont vraies.
  it('accepts an edit time before the addition time', () => {
    expect(codesOf({ ...DOCUMENT, updatedAt: DOCUMENT.addedAt - 60_000 })).toEqual([]);
  });

  describe('the size of a chart', () => {
    /** Un chart dont le JSON fait exactement `size` caractères, rempli par sa configuration. */
    function documentOfSize(size: number): unknown {
      const padded = (length: number) => ({
        ...DOCUMENT,
        layout: { ...DOCUMENT.layout, note: 'x'.repeat(length) },
      });
      return padded(size - JSON.stringify(padded(0)).length);
    }

    it('accepts a chart at the limit', () => {
      const document = documentOfSize(MAX_CHART_LAYOUT_DOCUMENT_CHARS);

      expect(JSON.stringify(document).length).toBe(MAX_CHART_LAYOUT_DOCUMENT_CHARS);
      expect(codesOf(document)).toEqual([]);
    });

    it('refuses a chart one character above the limit, saying how long it is', () => {
      const issues = checkChartLayoutDocument(documentOfSize(MAX_CHART_LAYOUT_DOCUMENT_CHARS + 1));

      expect(issues.map((issue) => issue.code)).toEqual(['DOCUMENT_TOO_LARGE']);
      expect(issues[0]?.message).toContain(String(MAX_CHART_LAYOUT_DOCUMENT_CHARS + 1));
    });
  });

  // Chaque anomalie est nommée : corriger l'une ne doit pas en révéler une autre au tour suivant.
  it('reports every issue at once', () => {
    expect(codesOf({ coin: '', interval: '4H', schemaVersion: 0, layout: [] })).toEqual([
      'INVALID_COIN',
      'INVALID_INTERVAL',
      'INVALID_TIMESTAMP',
      'INVALID_TIMESTAMP',
      'INVALID_SCHEMA_VERSION',
      'INVALID_LAYOUT',
    ]);
  });
});

describe('checkChartLayoutWrite', () => {
  // La paire de l'adresse se passe toujours, `undefined` compris : c'est un cas à éprouver.
  const write = (body: unknown, queryCoin: unknown) => checkChartLayoutWrite(body, queryCoin);
  const codes = (body: unknown, queryCoin: unknown) =>
    write(body, queryCoin).map((issue) => issue.code);
  const COIN = DOCUMENT.coin;

  it('accepts a first write at version 0', () => {
    expect(write({ document: DOCUMENT, expectedVersion: 0 }, COIN)).toEqual([]);
  });

  it('accepts a write at a stored version', () => {
    expect(write({ document: DOCUMENT, expectedVersion: 4 }, COIN)).toEqual([]);
  });

  // Un corps envoyé à la mauvaise adresse rangerait un chart sous une autre paire.
  it('refuses a chart sent to the address of another pair, naming both', () => {
    const issues = write({ document: DOCUMENT, expectedVersion: 1 }, 'BTC');

    expect(issues).toEqual([
      expect.objectContaining({ code: 'COIN_MISMATCH', field: 'document.coin' }),
    ]);
    expect(issues[0]?.message).toContain('xyz:BRENTOIL');
    expect(issues[0]?.message).toContain('BTC');
  });

  // La paire de l'adresse est celle que le serveur reçoit, décodée de la requête.
  it.each([
    ['missing', undefined],
    ['repeated, which a server reads as a list', ['BTC', 'ETH']],
    ['malformed', 'BTC ETH'],
  ])('refuses an address whose pair is %s, without comparing it', (_label, queryCoin) => {
    const issues = write({ document: DOCUMENT, expectedVersion: 1 }, queryCoin);

    expect(issues).toEqual([expect.objectContaining({ code: 'INVALID_COIN', field: 'coin' })]);
  });

  it('names the fields of the chart under document.', () => {
    const issues = write({ document: { ...DOCUMENT, interval: '4H' }, expectedVersion: 0 }, COIN);

    expect(issues.map((issue) => issue.field)).toEqual(['document.interval']);
  });

  it('refuses a missing document as a document issue', () => {
    expect(write({ expectedVersion: 0 }, COIN)).toEqual([
      expect.objectContaining({ code: 'NOT_AN_OBJECT', field: 'document' }),
    ]);
  });

  it.each([
    ['missing', undefined],
    ['negative', -1],
    ['fractional', 1.5],
    ['a text', '1'],
  ])('refuses an expected version %s', (_label, expectedVersion) => {
    expect(codes({ document: DOCUMENT, expectedVersion }, COIN)).toEqual([
      'INVALID_EXPECTED_VERSION',
    ]);
  });

  it('refuses an unknown field of the body', () => {
    expect(write({ document: DOCUMENT, expectedVersion: 0, force: true }, COIN)).toEqual([
      expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'force' }),
    ]);
  });

  it('refuses a body that is not an object, and still names a bad address', () => {
    expect(codes([DOCUMENT], COIN)).toEqual(['NOT_AN_OBJECT']);
    expect(codes(null, undefined)).toEqual(['INVALID_COIN', 'NOT_AN_OBJECT']);
  });
});

describe('checkChartLayoutCoin', () => {
  it('accepts a pair with a slash, which travels in the query', () => {
    expect(checkChartLayoutCoin('HYPE/USDC')).toEqual([]);
  });

  it('refuses anything else than one market name', () => {
    expect(checkChartLayoutCoin(['BTC'])).toEqual([
      expect.objectContaining({ code: 'INVALID_COIN', field: 'coin' }),
    ]);
  });
});

describe('checkChartLayoutExpectedVersion', () => {
  // On ne retire que ce qui a été rangé : un retrait à 0 ne désigne rien.
  it('refuses version 0 for a deletion', () => {
    expect(checkChartLayoutExpectedVersion(0, 1).map((issue) => issue.code)).toEqual([
      'INVALID_EXPECTED_VERSION',
    ]);
  });

  it('accepts version 1 for a deletion', () => {
    expect(checkChartLayoutExpectedVersion(1, 1)).toEqual([]);
  });

  it('accepts version 0 for a first write', () => {
    expect(checkChartLayoutExpectedVersion(0, 0)).toEqual([]);
  });
});
