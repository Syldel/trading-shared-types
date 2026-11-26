import { describe, expect, it } from '@jest/globals';
import type {
  IExchangeStrategy,
  LatentOrderEntry,
  ProtectiveOrderEntry,
} from '../exchange/exchange-config.interface.js';
import { backtestabilityOf } from './backtestability.js';
import type { LogicalGroup } from './strategy-engine.type.js';

/**
 * Ce qu'un backtest peut rejouer. Le bot refuse le reste et l'app le reconnaît avant l'envoi :
 * ce prédicat est leur seule définition commune.
 */
const TREE: LogicalGroup = { type: 'logical', operator: 'AND', conditions: [] };

const latent = (enabled?: boolean): LatentOrderEntry => ({
  ...(enabled === undefined ? {} : { enabled }),
  orderType: 'limit',
  anchor: { source: 'MARKET' },
  distance: { unit: 'ATR', value: 1 },
  sizePercent: 50,
});

const stop: ProtectiveOrderEntry = {
  tpsl: 'sl',
  anchor: { source: 'ENTRY' },
  distance: { unit: 'ATR', value: 1 },
  sizePercent: 100,
};

const rules = (sides: Pick<IExchangeStrategy, 'long' | 'short'>) => ({
  shortname: 'advanced-rules',
  ...sides,
});

describe('backtestabilityOf', () => {
  it('replays a strategy whose signals can open a position', () => {
    expect(
      backtestabilityOf(rules({ short: { signals: { enabled: true, entry: TREE } } })).state,
    ).toBe('backtestable');
  });

  // Les règles éteintes des deux côtés, mais un latent actif : une stratégie d'entrées latentes.
  it('replays a strategy that only enters by latent orders', () => {
    expect(
      backtestabilityOf(
        rules({ long: { signals: { enabled: false, entry: TREE }, latent: [latent()] } }),
      ).state,
    ).toBe('backtestable');
  });

  it('has nothing to replay for a guard, which only protects', () => {
    const verdict = backtestabilityOf(
      rules({
        long: {
          signals: { enabled: false, entry: TREE },
          latent: [latent(false)],
          protective: [stop],
        },
        short: { protective: [stop] },
      }),
    );

    expect(verdict).toEqual({
      state: 'guard',
      reason: expect.stringContaining('nothing to backtest'),
    });
  });

  // Une stratégie codée en dur décide sur des relevés de marché : la rejouer sur des bougies
  // inventerait ce qu'elle aurait vu.
  it('refuses a coded strategy, whatever its sides carry', () => {
    expect(
      backtestabilityOf({
        shortname: 'oracle-flow-reversion',
        long: { latent: [latent()] },
      }),
    ).toEqual({
      state: 'coded',
      reason: expect.stringContaining('"oracle-flow-reversion" decides in code'),
    });
  });
});
