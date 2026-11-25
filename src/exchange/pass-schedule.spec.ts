import { nextPassAt } from './pass-schedule';

/**
 * Les instants attendus sont écrits à la main en UTC, et non recalculés par la
 * formule testée : c'est la cadence du bot telle que ses expressions cron la
 * déclenchent (`nest-trading-bot`, `pass-schedule.ts`, à la seconde 30).
 */
const at = (iso: string) => Date.parse(iso);
const EVERY_5 = { everyMinutes: 5, atSecond: 30 };

describe('nextPassAt', () => {
  it('gives the next pass of a 15m pair, every 5 minutes at second 30', () => {
    expect(nextPassAt(EVERY_5, at('2026-11-23T21:32:10Z'))).toBe(at('2026-11-23T21:35:30Z'));
  });

  it('gives the pass of the current minute when its second is still ahead', () => {
    expect(nextPassAt(EVERY_5, at('2026-11-23T21:35:12Z'))).toBe(at('2026-11-23T21:35:30Z'));
  });

  // Un passage qui part à l'instant même ne verra peut-être pas l'ordre.
  it('skips a pass that falls exactly now', () => {
    expect(nextPassAt(EVERY_5, at('2026-11-23T21:35:30Z'))).toBe(at('2026-11-23T21:40:30Z'));
  });

  it('aligns an hourly cadence on the hour', () => {
    expect(nextPassAt({ everyMinutes: 60, atSecond: 30 }, at('2026-11-23T21:00:31Z'))).toBe(
      at('2026-11-23T22:00:30Z'),
    );
  });

  // 1D : toutes les 6 h depuis minuit **UTC**, pas depuis minuit local.
  it('aligns a 6-hour cadence on midnight UTC, across a day boundary', () => {
    expect(nextPassAt({ everyMinutes: 360, atSecond: 30 }, at('2026-11-23T19:00:00Z'))).toBe(
      at('2026-11-24T00:00:30Z'),
    );
    expect(nextPassAt({ everyMinutes: 360, atSecond: 30 }, at('2026-11-24T00:00:29Z'))).toBe(
      at('2026-11-24T00:00:30Z'),
    );
  });

  it('refuses a cadence that does not divide the UTC day', () => {
    expect(() => nextPassAt({ everyMinutes: 7, atSecond: 0 }, 0)).toThrow(
      'everyMinutes must be a positive integer dividing 1440, got 7',
    );
    expect(() => nextPassAt({ everyMinutes: 0, atSecond: 0 }, 0)).toThrow();
    expect(() => nextPassAt({ everyMinutes: 2.5, atSecond: 0 }, 0)).toThrow();
  });

  it('refuses a second outside the minute, and an unusable time', () => {
    expect(() => nextPassAt({ everyMinutes: 5, atSecond: 60 }, 0)).toThrow(
      'atSecond must be an integer from 0 to 59, got 60',
    );
    expect(() => nextPassAt(EVERY_5, Number.NaN)).toThrow('Invalid time');
  });
});
