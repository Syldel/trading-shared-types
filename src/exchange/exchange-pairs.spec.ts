import { describe, expect, it } from '@jest/globals';
import {
  checkExchangeSwitch,
  checkExpectedVersion,
  checkPairCreate,
  checkPairDocument,
  checkPairWrite,
  MAX_PAIR_DOCUMENT_CHARS,
  MAX_PAIR_NAME_LENGTH,
  PAIR_ID_PATTERN,
  pairDocumentOf,
  type PairDocument,
  type PairIssue,
  type PairIssueCode,
  type PairRecord,
} from './exchange-pairs.js';

/**
 * Ce que le compte accepte de ranger comme paire. Il contrôle la forme et la taille, jamais le
 * sens de la stratégie, qui appartient au bot. L'app applique le même contrôle avant d'envoyer.
 */
const PAIR: PairDocument = {
  name: 'xyz:BRENTOIL',
  ratio: 5,
  enabled: true,
  interval: '240',
  strategy: {
    name: 'Basic HMA 9X21',
    shortname: 'advanced-rules',
    exitBehavior: 'STRATEGY_SIGNAL',
    long: {
      signals: {
        enabled: true,
        entry: {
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
        },
      },
    },
  },
};

const RECORD: PairRecord = {
  ...PAIR,
  id: 'pr_0123456789abcdef01234567',
  exchange: 'hyperliquid',
  version: 3,
  createdAt: '2026-12-01T10:00:00.000Z',
  storedAt: '2026-12-01T11:00:00.000Z',
};

const codesOf = (issues: PairIssue[]): PairIssueCode[] => issues.map((issue) => issue.code);

describe('checkPairDocument', () => {
  it('accepts a pair as the app writes it, HIP-3 name included', () => {
    expect(checkPairDocument(PAIR)).toEqual([]);
  });

  it('accepts a pair with neither strategy nor enabled flag, both optional in IExchangePair', () => {
    expect(checkPairDocument({ name: 'BTC', ratio: 10, interval: '15' })).toEqual([]);
  });

  it.each([null, [], 'BTC', 3])('refuses %p as a pair', (raw) => {
    expect(codesOf(checkPairDocument(raw))).toEqual(['NOT_AN_OBJECT']);
  });

  it('names an unknown field instead of storing or dropping it', () => {
    const issues = checkPairDocument({ ...PAIR, exitBehavior: 'NEVER' });
    expect(issues).toEqual([
      expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'exitBehavior' }),
    ]);
  });

  it.each(['BTC', 'xyz:BRENTOIL', '@107', 'PURR/USDC'])('accepts the market name %p', (name) => {
    expect(checkPairDocument({ ...PAIR, name })).toEqual([]);
  });

  it.each(['', ' BTC', 'BT C', 'BTC\n', 'X'.repeat(MAX_PAIR_NAME_LENGTH + 1), 42])(
    'refuses the name %p',
    (name) => {
      expect(codesOf(checkPairDocument({ ...PAIR, name }))).toEqual(['INVALID_NAME']);
    },
  );

  it('accepts a name at the length limit', () => {
    expect(checkPairDocument({ ...PAIR, name: 'X'.repeat(MAX_PAIR_NAME_LENGTH) })).toEqual([]);
  });

  // Les bornes du formulaire de l'app (`Validators.min(0)`, `Validators.max(100)`) : le compte n'en
  // accepte ni plus ni moins.
  it.each([0, 0.5, 100])('accepts the ratio %p, inside the form bounds', (ratio) => {
    expect(checkPairDocument({ ...PAIR, ratio })).toEqual([]);
  });

  it.each([-1, 100.01, Number.NaN, Number.POSITIVE_INFINITY, '5', undefined])(
    'refuses the ratio %p',
    (ratio) => {
      expect(codesOf(checkPairDocument({ ...PAIR, ratio }))).toEqual(['INVALID_RATIO']);
    },
  );

  it.each(['true', 1, null])('refuses %p as the enabled flag', (enabled) => {
    expect(codesOf(checkPairDocument({ ...PAIR, enabled }))).toEqual(['INVALID_ENABLED']);
  });

  // Le compte range le code d'intervalle (`ChartInterval`), pas son libellé : `4h` est ce que
  // l'écran affiche, `240` ce que le bot lit.
  it.each(['4h', '', '7', undefined])('refuses the interval %p', (interval) => {
    expect(codesOf(checkPairDocument({ ...PAIR, interval }))).toEqual(['INVALID_INTERVAL']);
  });

  it.each(['1', '60', '1D', '3M'])('accepts the interval code %p', (interval) => {
    expect(checkPairDocument({ ...PAIR, interval })).toEqual([]);
  });

  it.each([null, [], 'advanced-rules'])('refuses %p as the strategy', (strategy) => {
    expect(codesOf(checkPairDocument({ ...PAIR, strategy }))).toEqual(['INVALID_STRATEGY']);
  });

  it('accepts a strategy the bot would refuse: its meaning is not the account to judge', () => {
    expect(checkPairDocument({ ...PAIR, strategy: { shortname: 'unknown' } })).toEqual([]);
  });

  it('refuses a pair above the size limit, and says how large it is', () => {
    const pair = {
      ...PAIR,
      strategy: { ...PAIR.strategy, description: 'x'.repeat(MAX_PAIR_DOCUMENT_CHARS) },
    };
    const issues = checkPairDocument(pair);
    expect(codesOf(issues)).toEqual(['DOCUMENT_TOO_LARGE']);
    expect(issues[0]?.message).toContain(String(JSON.stringify(pair).length));
  });

  it('reports every issue at once, so one answer names all that must change', () => {
    expect(codesOf(checkPairDocument({ name: '', ratio: 200, interval: '4h' }))).toEqual([
      'INVALID_NAME',
      'INVALID_RATIO',
      'INVALID_INTERVAL',
    ]);
  });

  it('names each field as sent, under the given prefix', () => {
    expect(checkPairDocument({ ...PAIR, ratio: -1 }, 'pair.')).toEqual([
      expect.objectContaining({ code: 'INVALID_RATIO', field: 'pair.ratio' }),
    ]);
    expect(checkPairDocument(null, 'pair.')).toEqual([
      expect.objectContaining({ code: 'NOT_AN_OBJECT', field: 'pair' }),
    ]);
  });
});

describe('checkPairCreate', () => {
  it('accepts an exchange key and a pair', () => {
    expect(checkPairCreate({ exchange: 'hyperliquid', pair: PAIR })).toEqual([]);
  });

  // Le compte écrit `tradingSettings.<exchange>.enabled` : un point ou un dollar y serait lu par
  // Mongo comme un chemin ou un opérateur.
  it.each(['Hyperliquid', 'hyper.liquid', '$set', '', 'x'.repeat(41), 7])(
    'refuses the exchange key %p',
    (exchange) => {
      expect(codesOf(checkPairCreate({ exchange, pair: PAIR }))).toEqual(['INVALID_EXCHANGE']);
    },
  );

  it('refuses an unknown field of the request, such as an id the server alone gives', () => {
    expect(checkPairCreate({ exchange: 'hyperliquid', pair: PAIR, id: RECORD.id })).toEqual([
      expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'id' }),
    ]);
  });

  it('refuses a pair that carries the fields of a record', () => {
    const issues = checkPairCreate({ exchange: 'hyperliquid', pair: RECORD });
    expect(issues.map((issue) => issue.field)).toEqual([
      'pair.id',
      'pair.exchange',
      'pair.version',
      'pair.createdAt',
      'pair.storedAt',
    ]);
  });

  it('refuses a missing pair', () => {
    expect(checkPairCreate({ exchange: 'hyperliquid' })).toEqual([
      expect.objectContaining({ code: 'NOT_AN_OBJECT', field: 'pair' }),
    ]);
  });
});

describe('checkPairWrite', () => {
  it('accepts a pair and the version the app believes current', () => {
    expect(checkPairWrite({ pair: PAIR, expectedVersion: 3 })).toEqual([]);
  });

  it('refuses a write without an expected version: it would overwrite blindly', () => {
    expect(codesOf(checkPairWrite({ pair: PAIR }))).toEqual(['INVALID_EXPECTED_VERSION']);
  });

  it('refuses to move a pair to another exchange: that is another pair', () => {
    expect(checkPairWrite({ pair: PAIR, expectedVersion: 1, exchange: 'other' })).toEqual([
      expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'exchange' }),
    ]);
  });
});

describe('checkExpectedVersion', () => {
  it.each([1, 2, 9_007_199_254_740_991])('accepts %p', (version) => {
    expect(checkExpectedVersion(version)).toEqual([]);
  });

  // 0 désigne dans la bibliothèque un document jamais rangé ; une paire, elle, est créée par
  // `POST`, en version 1. Une chaîne est refusée : le serveur convertit le paramètre de requête.
  it.each([0, -1, 1.5, '3', null, undefined, Number.NaN])('refuses %p', (version) => {
    expect(codesOf(checkExpectedVersion(version))).toEqual(['INVALID_EXPECTED_VERSION']);
  });
});

describe('checkExchangeSwitch', () => {
  it.each([true, false])('accepts enabled: %p', (enabled) => {
    expect(checkExchangeSwitch({ enabled })).toEqual([]);
  });

  it('refuses anything but the switch: the exchange no longer carries its pairs', () => {
    expect(checkExchangeSwitch({ enabled: true, pairs: [] })).toEqual([
      expect.objectContaining({ code: 'UNKNOWN_FIELD', field: 'pairs' }),
    ]);
  });

  it.each(['true', 1, undefined])('refuses enabled: %p', (enabled) => {
    expect(codesOf(checkExchangeSwitch({ enabled }))).toEqual(['INVALID_ENABLED']);
  });
});

describe('pairDocumentOf', () => {
  it('gives the bot the pair it has always read, without what the account alone writes', () => {
    expect(pairDocumentOf(RECORD)).toEqual(PAIR);
  });

  it('keeps a disabled flag, and leaves an absent one absent', () => {
    expect(pairDocumentOf({ ...RECORD, enabled: false }).enabled).toBe(false);
    const withoutFlag: PairRecord = { ...RECORD };
    delete withoutFlag.enabled;
    expect('enabled' in pairDocumentOf(withoutFlag)).toBe(false);
  });

  it('does not let a field added to the record reach the bot unannounced', () => {
    const record = { ...RECORD, provenance: { strategyId: 'st_1', version: 2 } } as PairRecord;
    expect(Object.keys(pairDocumentOf(record))).toEqual([
      'name',
      'ratio',
      'enabled',
      'interval',
      'strategy',
    ]);
  });
});

describe('PAIR_ID_PATTERN', () => {
  it('matches an id the account gives, and nothing an app could make up', () => {
    expect(PAIR_ID_PATTERN.test(RECORD.id)).toBe(true);
    expect(PAIR_ID_PATTERN.test('pr_0123456789ABCDEF01234567')).toBe(false);
    expect(PAIR_ID_PATTERN.test('st_0123456789abcdef01234567')).toBe(false);
    expect(PAIR_ID_PATTERN.test('pr_0123')).toBe(false);
  });
});
