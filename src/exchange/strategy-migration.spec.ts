import { collectPairIssues } from '../strategies/strategy-validation.js';
import type { LogicalGroup } from '../strategies/strategy-engine.type.js';
import type { IExchangePair, ProtectiveOrderEntry } from './exchange-config.interface.js';
import { signalRulesOf, sideSignalsEnabled } from './exchange-config.interface.js';
import {
  isLegacyPair,
  legacyShapeMarks,
  migrateLegacyPair,
  type LegacyExchangePair,
} from './strategy-migration.js';

const groupOf = (operator: 'GT' | 'LT'): LogicalGroup => ({
  type: 'logical',
  operator: 'AND',
  conditions: [
    {
      type: 'comparison',
      operator,
      left: { type: 'price', field: 'close' },
      right: { type: 'number', value: 0 },
    },
  ],
});

const ENTRY_RULE = groupOf('GT');
const EXIT_RULE = groupOf('LT');

const STOP: ProtectiveOrderEntry = {
  tpsl: 'sl',
  anchor: { source: 'ENTRY' },
  distance: { unit: 'ATR', value: 1.5 },
  sizePercent: 100,
};

const LATENT = {
  orderType: 'limit' as const,
  anchor: { source: 'MARKET' as const },
  distance: { unit: 'ATR' as const, value: 1 },
  sizePercent: 100,
};

/** Une paire telle que le mobile l'écrivait avant 0.36.0. */
const legacyPair = (overrides: Partial<LegacyExchangePair> = {}): LegacyExchangePair => ({
  name: 'BTC',
  ratio: 1,
  enabled: true,
  interval: '60',
  exitBehavior: 'EXIT_ON_PROFIT_ONLY',
  strategy: {
    name: 'HMA 9X21',
    shortname: 'advanced-rules',
    description: 'cross',
    settings: { minConfidence: 75 },
    rules: { long: { entry: ENTRY_RULE, exit: EXIT_RULE }, short: { entry: ENTRY_RULE } },
    protective: { entries: [STOP] },
  },
  ...overrides,
});

describe('legacyShapeMarks / isLegacyPair', () => {
  it('names every mark of the retired shape, the way validation reports them', () => {
    const pair = legacyPair({
      strategy: { name: 'x', shortname: 'advanced-rules', rules: {}, latent: { entries: [] } },
    });

    expect(legacyShapeMarks(pair)).toEqual([
      'strategy.rules',
      'strategy.latent',
      'pair.exitBehavior',
    ]);
    expect(isLegacyPair(pair)).toBe(true);
  });

  it('finds nothing on a pair already arranged by side', () => {
    const { pair } = migrateLegacyPair(legacyPair());
    expect(legacyShapeMarks(pair)).toEqual([]);
    expect(isLegacyPair(pair)).toBe(false);
  });

  it('finds nothing on something that is not a pair', () => {
    expect(legacyShapeMarks(null)).toEqual([]);
    expect(legacyShapeMarks('BTC')).toEqual([]);
  });
});

describe('migrateLegacyPair', () => {
  it('turns each side of the rules into its signals, enabled, exits included', () => {
    const { pair } = migrateLegacyPair(legacyPair());

    expect(pair.strategy?.long?.signals).toEqual({
      enabled: true,
      entry: ENTRY_RULE,
      exit: EXIT_RULE,
    });
    expect(pair.strategy?.short?.signals).toEqual({ enabled: true, entry: ENTRY_RULE });
  });

  it('moves exitBehavior from the pair to the strategy, and says so', () => {
    const { pair, changes } = migrateLegacyPair(legacyPair());

    expect(pair.strategy?.exitBehavior).toBe('EXIT_ON_PROFIT_ONLY');
    expect('exitBehavior' in pair).toBe(false);
    expect(changes).toContain(
      'exitBehavior "EXIT_ON_PROFIT_ONLY" moved from the pair to the strategy.',
    );
  });

  it("writes the bot's default exitBehavior explicitly when the pair had none", () => {
    // Le bot lisait `pair.exitBehavior || 'STRATEGY_SIGNAL'` : la valeur est la
    // même, mais elle n'est plus implicite, et c'est dit.
    const { pair, changes } = migrateLegacyPair(legacyPair({ exitBehavior: undefined }));
    // `exitBehavior: undefined` reste une clé : on la retire pour décrire une
    // paire qui n'en portait vraiment aucune.
    const withoutKey = legacyPair();
    delete withoutKey.exitBehavior;
    const fromAbsent = migrateLegacyPair(withoutKey);

    expect(fromAbsent.pair.strategy?.exitBehavior).toBe('STRATEGY_SIGNAL');
    expect(fromAbsent.changes.some((change) => change.includes('was not set'))).toBe(true);
    expect(pair.strategy?.exitBehavior).toBe('STRATEGY_SIGNAL');
    expect(changes.length).toBeGreaterThan(0);
  });

  it('copies the protections into both sides, as they applied to any position', () => {
    const { pair, changes } = migrateLegacyPair(legacyPair());

    expect(pair.strategy?.long?.protective).toEqual([STOP]);
    expect(pair.strategy?.short?.protective).toEqual([STOP]);
    expect(changes.some((change) => change.includes('copied to both sides'))).toBe(true);
  });

  it('gives each side its own copy: editing one never edits the other', () => {
    const { pair } = migrateLegacyPair(legacyPair());
    pair.strategy!.long!.protective![0]!.distance.value = 3;

    expect(pair.strategy?.short?.protective?.[0]?.distance.value).toBe(1.5);
    expect(STOP.distance.value).toBe(1.5);
  });

  it('moves each latent entry to the side it named, and drops the side field', () => {
    const { pair } = migrateLegacyPair(
      legacyPair({
        strategy: {
          name: 'Latents',
          shortname: 'advanced-rules',
          latent: {
            enabled: true,
            entries: [
              { ...LATENT, enabled: true, side: 'SHORT', sizePercent: 40 },
              { ...LATENT, enabled: true, side: 'LONG', sizePercent: 60 },
            ],
          },
        },
      }),
    );

    expect(pair.strategy?.long?.latent).toEqual([{ ...LATENT, enabled: true, sizePercent: 60 }]);
    expect(pair.strategy?.short?.latent).toEqual([{ ...LATENT, enabled: true, sizePercent: 40 }]);
  });

  it.each([
    ['the group says nothing', undefined, true],
    ['the entry says nothing', true, undefined],
    ['neither says anything', undefined, undefined],
  ])('disables a latent entry the bot never placed: %s', (_label, groupEnabled, entryEnabled) => {
    // Le bot exigeait `enabled: true` sur le groupe et sur l'entrée ; un
    // drapeau absent vaut désormais actif. Recopier tel quel réveillerait un
    // ordre qui ne partait pas.
    const { pair, changes } = migrateLegacyPair(
      legacyPair({
        strategy: {
          name: 'Latents',
          shortname: 'advanced-rules',
          latent: {
            ...(groupEnabled === undefined ? {} : { enabled: groupEnabled }),
            entries: [
              {
                ...LATENT,
                ...(entryEnabled === undefined ? {} : { enabled: entryEnabled }),
                side: 'LONG',
              },
            ],
          },
        },
      }),
    );

    expect(pair.strategy?.long?.latent?.[0]?.enabled).toBe(false);
    expect(changes.some((change) => change.includes('explicitly disabled'))).toBe(true);
  });

  it('refuses to guess the side of a latent entry that names none, and says it was left out', () => {
    const { pair, changes } = migrateLegacyPair(
      legacyPair({
        strategy: {
          name: 'Latents',
          shortname: 'advanced-rules',
          latent: {
            entries: [
              { ...LATENT, side: 'BOTH' as 'LONG' },
              { ...LATENT, side: 'LONG' },
            ],
          },
        },
      }),
    );

    expect(pair.strategy?.long?.latent).toHaveLength(1);
    expect(pair.strategy?.short).toBeUndefined();
    expect(changes.some((change) => change.includes('#1') && change.includes('NOT migrated'))).toBe(
      true,
    );
  });

  it('disables each entry of a disabled group, rather than dropping the flag', () => {
    const { pair, changes } = migrateLegacyPair(
      legacyPair({
        strategy: {
          name: 'Off',
          shortname: 'advanced-rules',
          rules: { long: { entry: ENTRY_RULE } },
          latent: { enabled: false, entries: [{ ...LATENT, side: 'LONG' }] },
          protective: { enabled: false, entries: [STOP] },
        },
      }),
    );

    expect(pair.strategy?.long?.latent?.[0]?.enabled).toBe(false);
    expect(pair.strategy?.long?.protective?.[0]?.enabled).toBe(false);
    expect(pair.strategy?.short?.protective?.[0]?.enabled).toBe(false);
    // Le bot ignorait ce drapeau : le changement de comportement à venir doit
    // se lire au moment de la migration, pas se découvrir.
    expect(changes.some((change) => change.includes('ignored that flag'))).toBe(true);
  });

  it('keeps everything the shape change does not touch', () => {
    const { pair } = migrateLegacyPair(legacyPair());

    expect(pair).toMatchObject({ name: 'BTC', ratio: 1, enabled: true, interval: '60' });
    expect(pair.strategy).toMatchObject({
      name: 'HMA 9X21',
      shortname: 'advanced-rules',
      description: 'cross',
      settings: { minConfidence: 75 },
    });
    expect(pair.strategy).not.toHaveProperty('rules');
    expect(pair.strategy).not.toHaveProperty('protective');
  });

  it('leaves out a side that ends up carrying nothing', () => {
    const { pair } = migrateLegacyPair(
      legacyPair({
        strategy: {
          name: 'Long',
          shortname: 'advanced-rules',
          rules: { long: { entry: ENTRY_RULE } },
        },
      }),
    );

    expect(pair.strategy?.long).toBeDefined();
    expect(pair.strategy).not.toHaveProperty('short');
  });

  // Avant 0.36.0, un côté sans règles faisait sortir sa position au passage
  // suivant ; il ne décide plus. La configuration est la même, le
  // comportement change : la migration doit le dire.
  it('says a side without rules no longer closes its position', () => {
    const { changes } = migrateLegacyPair(
      legacyPair({
        strategy: {
          name: 'Long',
          shortname: 'advanced-rules',
          rules: { long: { entry: ENTRY_RULE } },
        },
      }),
    );

    expect(changes.filter((c) => c.includes('has no rules'))).toEqual([
      expect.stringContaining('a short position (opened by hand or by a latent order)'),
    ]);
  });

  it('says nothing of the kind when both sides have rules', () => {
    const { changes } = migrateLegacyPair(legacyPair());

    expect(changes.join('\n')).not.toContain('has no rules');
  });

  // Une stratégie codée décide par son code : elle n'a jamais eu de règles,
  // et ce qu'elle fait d'une position ne change pas.
  it('says nothing of the kind for a coded strategy', () => {
    const { changes } = migrateLegacyPair(
      legacyPair({
        strategy: {
          name: 'Oracle',
          shortname: 'oracle-flow-reversion',
          protective: { entries: [STOP] },
        },
      }),
    );

    expect(changes.join('\n')).not.toContain('has no rules');
  });

  it('removes the exitBehavior of a pair without strategy, and says it had nowhere to go', () => {
    const { pair, changes } = migrateLegacyPair(legacyPair({ strategy: undefined }));
    const withoutStrategy = legacyPair();
    delete withoutStrategy.strategy;
    const result = migrateLegacyPair(withoutStrategy);

    expect('exitBehavior' in result.pair).toBe(false);
    expect(result.changes[0]).toContain('has none');
    expect(pair).not.toHaveProperty('exitBehavior');
    expect(changes).toHaveLength(1);
  });

  it('returns a pair already arranged by side untouched, with no change to report', () => {
    const first = migrateLegacyPair(legacyPair());
    const second = migrateLegacyPair(first.pair);

    expect(second.pair).toBe(first.pair);
    expect(second.changes).toEqual([]);
  });

  it('produces a pair that validation accepts', () => {
    const { pair } = migrateLegacyPair(legacyPair());
    expect(collectPairIssues(pair)).toEqual([]);
  });

  it('produces a pair that validation refuses only for what was already wrong', () => {
    // Un latent à déclencheur ne pouvait déjà rien ouvrir : la migration le
    // déplace tel quel, et la validation le dit maintenant.
    const { pair } = migrateLegacyPair(
      legacyPair({
        strategy: {
          name: 'Trigger',
          shortname: 'advanced-rules',
          latent: {
            enabled: true,
            entries: [{ ...LATENT, enabled: true, orderType: 'trigger_market', side: 'LONG' }],
          },
        },
      }),
    );

    expect(collectPairIssues(pair).map((issue) => issue.code)).toEqual([
      'UNSUPPORTED_LATENT_ORDER_TYPE',
    ]);
  });
});

describe('signalRulesOf', () => {
  const strategyWith = (
    longEnabled: boolean,
    shortEnabled: boolean,
  ): IExchangePair['strategy'] => ({
    name: 's',
    shortname: 'advanced-rules',
    exitBehavior: 'STRATEGY_SIGNAL',
    long: { signals: { enabled: longEnabled, entry: ENTRY_RULE, exit: EXIT_RULE } },
    short: { signals: { enabled: shortEnabled, entry: ENTRY_RULE } },
  });

  it('keeps the rules of every enabled side, in the shape the engine evaluates', () => {
    expect(signalRulesOf(strategyWith(true, true))).toEqual({
      long: { entry: ENTRY_RULE, exit: EXIT_RULE },
      short: { entry: ENTRY_RULE },
    });
  });

  it('leaves a disabled side out entirely', () => {
    // Le moteur ne lui produira aucun signal ; c'est au décideur de sortie de
    // ne pas lire cette absence comme « plus de signal ».
    expect(signalRulesOf(strategyWith(true, false))).toEqual({
      long: { entry: ENTRY_RULE, exit: EXIT_RULE },
    });
    expect(signalRulesOf(strategyWith(false, false))).toEqual({});
  });

  it('returns no rules for a missing strategy', () => {
    expect(signalRulesOf(undefined)).toEqual({});
  });

  it('does not let the enabled flag leak into the rules', () => {
    expect(signalRulesOf(strategyWith(true, false)).long).not.toHaveProperty('enabled');
  });
});

describe('sideSignalsEnabled', () => {
  it('is true only for signals explicitly enabled', () => {
    const strategy = {
      long: { signals: { enabled: true, entry: ENTRY_RULE } },
      short: { protective: [STOP] },
    };

    expect(sideSignalsEnabled(strategy, 'long')).toBe(true);
    expect(sideSignalsEnabled(strategy, 'short')).toBe(false);
    expect(sideSignalsEnabled(undefined, 'long')).toBe(false);
  });
});
