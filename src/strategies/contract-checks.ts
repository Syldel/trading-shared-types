/**
 * Deux contrôles élémentaires partagés par les contrats de la bibliothèque et de la marketplace.
 * Interne : ce fichier n'est pas exporté par `index.ts`, et ne fait donc pas partie de l'API du
 * paquet.
 */

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Un texte non vide, sans espace autour, d'au plus `max` caractères. */
export function isTrimmedText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value === value.trim() && value.length <= max
  );
}
