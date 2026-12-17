/**
 * Les contrôles élémentaires partagés par les contrats du compte : bibliothèque, marketplace,
 * décisions du bot et, depuis le 2026-12-15, charts de la watchlist. Interne : ce fichier n'est pas
 * exporté par `index.ts`, et ne fait donc pas partie de l'API du paquet.
 */

/** L'`_id` d'un compte (`nest-mongo-user`), en chaîne : 24 chiffres hexadécimaux. */
export const ACCOUNT_ID_PATTERN = /^[0-9a-f]{24}$/;

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Un texte non vide, sans espace autour, d'au plus `max` caractères. */
export function isTrimmedText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value === value.trim() && value.length <= max
  );
}

/** Un instant en millisecondes depuis 1970, tel qu'une app l'écrit : entier sûr, jamais négatif. */
export function isMillisecondsTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/**
 * La version qu'une écriture versionnée croit courante : un entier d'au moins `min` — **0** pour
 * une écriture (un document jamais rangé), **1** pour une suppression (on ne supprime que ce qui a
 * été rangé). Une seule règle pour toutes les collections que le compte versionne : l'app les
 * synchronise par un même moteur, et le compte les range par un même magasin.
 */
export function isExpectedVersion(value: unknown, min: 0 | 1): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}
