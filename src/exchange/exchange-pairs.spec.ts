import { describe, expect, it } from '@jest/globals';
import {
  checkExchangeSwitch,
  checkExpectedVersion,
  checkPairCreate,
  checkPairDocument,
  checkPairWrite,
  botPairOf,
  MAX_PAIR_DOCUMENT_CHARS,
  MAX_PAIR_NAME_LENGTH,
  PAIR_ID_PATTERN,
  storablePairOf,
  type PairDocument,
  type PairIssue,
  type PairIssueCode,
  type PairProvenance,
  type PairRecord,
} from './exchange-pairs.js';
import { MAX_STRATEGY_NAME_LENGTH } from '../strategies/strategy-library.js';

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

/** Le document de la bibliothèque appliqué à la paire, à la version 4 du compte. */
const PROVENANCE: PairProvenance = {
  strategyId: 'st_3f6c2a9e-8b1d-4c7e-9a2f-5d8e1b0c4a7f',
  version: 4,
  name: 'Basic HMA 9X21',
};

const codesOf = (issues: PairIssue[]): PairIssueCode[] => issues.map((issue) => issue.code);
const fieldsOf = (issues: PairIssue[]): (string | undefined)[] =>
  issues.map((issue) => issue.field);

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

describe('checkPairDocument, the provenance', () => {
  const withProvenance = (provenance: unknown): unknown => ({ ...PAIR, provenance });

  it('accepts a pair that names the library document it was taken from', () => {
    expect(checkPairDocument({ ...PAIR, provenance: PROVENANCE })).toEqual([]);
  });

  it('accepts a provenance at the limits the library itself accepts', () => {
    const provenance = { strategyId: 'a', version: 1, name: 'x'.repeat(MAX_STRATEGY_NAME_LENGTH) };
    expect(checkPairDocument(withProvenance(provenance))).toEqual([]);
  });

  it.each([null, 'st_1', [PROVENANCE], 4])(
    'refuses a provenance that is not an object: %p',
    (raw) => {
      const issues = checkPairDocument(withProvenance(raw));
      expect(codesOf(issues)).toEqual(['INVALID_PROVENANCE']);
      expect(fieldsOf(issues)).toEqual(['provenance']);
    },
  );

  // Chaque valeur désigne un document qui ne peut pas exister dans la bibliothèque : un id hors
  // de son motif, une version que le compte ne donne jamais (il commence à 1), un nom qu'il
  // refuserait. Une telle provenance ferait dire à l'app « une version plus récente existe » d'un
  // document fantôme, ou « n'est plus dans votre bibliothèque » d'un document jamais rangé.
  it.each<[keyof PairProvenance, unknown]>([
    ['strategyId', ''],
    ['strategyId', 'st 1'],
    ['strategyId', 'x'.repeat(81)],
    ['strategyId', 42],
    ['strategyId', undefined],
    ['version', 0],
    ['version', -1],
    ['version', 1.5],
    ['version', '4'],
    ['version', Number.MAX_SAFE_INTEGER + 1],
    ['version', undefined],
    ['name', ''],
    ['name', '   '],
    ['name', ' Basic HMA 9X21'],
    ['name', 'x'.repeat(MAX_STRATEGY_NAME_LENGTH + 1)],
    ['name', 7],
    ['name', undefined],
  ])('refuses a provenance whose %s is %p', (field, value) => {
    const issues = checkPairDocument(withProvenance({ ...PROVENANCE, [field]: value }));
    expect(codesOf(issues)).toEqual(['INVALID_PROVENANCE']);
    expect(fieldsOf(issues)).toEqual([`provenance.${field}`]);
  });

  it('names an unknown key of the provenance instead of storing it unread', () => {
    const issues = checkPairDocument(withProvenance({ ...PROVENANCE, fingerprint: 'abc' }));
    expect(codesOf(issues)).toEqual(['UNKNOWN_FIELD']);
    expect(fieldsOf(issues)).toEqual(['provenance.fingerprint']);
    expect(issues[0]?.message).toContain('strategyId, version, name');
  });

  it('names the provenance fields as sent, under the given prefix', () => {
    const issues = checkPairDocument(withProvenance({ ...PROVENANCE, version: 0 }), 'pair.');
    expect(fieldsOf(issues)).toEqual(['pair.provenance.version']);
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

describe('botPairOf', () => {
  it('gives the bot the pair it has always read, with its id and version on the account', () => {
    expect(botPairOf(RECORD)).toEqual({
      ...PAIR,
      id: 'pr_0123456789abcdef01234567',
      version: 3,
    });
  });

  // Une décision du bot devra dire avec quelle version de quelle paire elle a été prise : c'est
  // ce qui la relie à l'archive des versions du compte (0.49.0).
  it('keeps the id and the version, which tie a decision of the bot to what the pair held', () => {
    const pair = botPairOf({ ...RECORD, version: 12 });
    expect(pair.id).toBe(RECORD.id);
    expect(pair.version).toBe(12);
  });

  it('keeps a disabled flag, and leaves an absent one absent', () => {
    expect(botPairOf({ ...RECORD, enabled: false }).enabled).toBe(false);
    const withoutFlag: PairRecord = { ...RECORD };
    delete withoutFlag.enabled;
    expect('enabled' in botPairOf(withoutFlag)).toBe(false);
  });

  // La provenance sert l'app à dire d'où vient la stratégie ; le bot exécute la copie, et ne doit
  // pas recevoir de quoi la confondre avec le document de la bibliothèque.
  it('never gives the bot the provenance, which belongs to the account and the app', () => {
    expect('provenance' in botPairOf({ ...RECORD, provenance: PROVENANCE })).toBe(false);
  });

  it('gives the bot neither the dates nor the exchange, which it reads elsewhere', () => {
    const pair = botPairOf(RECORD) as Record<string, unknown>;
    expect(pair).not.toHaveProperty('createdAt');
    expect(pair).not.toHaveProperty('storedAt');
    expect(pair).not.toHaveProperty('exchange');
  });

  it('does not let a field added to the pair reach the bot unannounced', () => {
    const record = { ...RECORD, provenance: PROVENANCE, history: [] } as PairRecord;
    expect(Object.keys(botPairOf(record))).toEqual([
      'name',
      'ratio',
      'enabled',
      'interval',
      'strategy',
      'id',
      'version',
    ]);
  });
});

describe('storablePairOf', () => {
  it('keeps the provenance, which the app writes back with the pair', () => {
    expect(storablePairOf({ ...RECORD, provenance: PROVENANCE })).toEqual({
      ...PAIR,
      provenance: PROVENANCE,
    });
  });

  it('leaves an absent provenance absent rather than writing an empty one', () => {
    expect('provenance' in storablePairOf(RECORD)).toBe(false);
  });

  // L'app réécrit une paire lue : ce qu'elle renvoie doit passer le contrôle du compte, qui
  // refuse `id`, `exchange`, `version` et les dates (`UNKNOWN_FIELD`).
  it('leaves out what the server alone writes, so the pair it gives passes the account check', () => {
    const stored = storablePairOf({ ...RECORD, provenance: PROVENANCE });
    expect(checkPairDocument(stored)).toEqual([]);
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
