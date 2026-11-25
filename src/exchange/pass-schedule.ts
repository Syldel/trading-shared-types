import type { PassScheduleMeta } from './exchange-meta.type.js';

/**
 * ============================================================================
 * L'INSTANT DU PROCHAIN PASSAGE DU BOT
 *
 * Partagé parce que deux dépôts en ont besoin, et qu'ils doivent tomber
 * d'accord à la seconde : le bot, qui en dérive ses expressions cron, et l'app,
 * qui annonce à l'utilisateur quand un ordre posé à la main sur une paire du
 * bot peut être annulé. La **cadence** elle-même est servie par le bot
 * (`ExchangesMetaResponse.passSchedules`) ; seul le calcul est ici.
 * ============================================================================
 */

const MINUTES_PER_DAY = 1440;

/**
 * Le premier passage **strictement après** `now` (millisecondes Unix).
 *
 * Un passage qui tombe exactement à `now` est considéré comme parti : un ordre
 * posé à cet instant ne sera vu qu'au suivant, ou pendant celui-ci, et annoncer
 * « maintenant » ne dirait rien d'utile.
 *
 * Refuse bruyamment une cadence qui ne s'aligne pas sur le jour UTC : le calcul
 * sur l'époque Unix ne vaut que si `everyMinutes` divise 1440.
 */
export function nextPassAt(
  schedule: Pick<PassScheduleMeta, 'everyMinutes' | 'atSecond'>,
  now: number,
): number {
  const { everyMinutes, atSecond } = schedule;

  if (
    !Number.isInteger(everyMinutes) ||
    everyMinutes <= 0 ||
    MINUTES_PER_DAY % everyMinutes !== 0
  ) {
    throw new Error(
      `Invalid pass schedule: everyMinutes must be a positive integer dividing 1440, got ${everyMinutes}.`,
    );
  }
  if (!Number.isInteger(atSecond) || atSecond < 0 || atSecond > 59) {
    throw new Error(
      `Invalid pass schedule: atSecond must be an integer from 0 to 59, got ${atSecond}.`,
    );
  }
  if (!Number.isFinite(now)) {
    throw new Error(`Invalid time: ${now}.`);
  }

  const period = everyMinutes * 60_000;
  const offset = atSecond * 1000;
  return (Math.floor((now - offset) / period) + 1) * period + offset;
}
