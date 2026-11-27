import type { IExchangeStrategy, StrategySideKey } from '../exchange/exchange-config.interface.js';

/**
 * ============================================================================
 * 📚 STRATEGY LIBRARY — le contrat du compte
 *
 * La bibliothèque des stratégies quitte le téléphone pour le compte (étape 5,
 * `hyperliquid-mobile/docs/strategies/strategy-model.md`, « Propriété,
 * stockage et marketplace ») : un module `strategies` de `nest-mongo-user`,
 * que l'app synchronise. Ce fichier est le contrat entre les deux — ce que
 * l'app envoie, ce que le compte range et renvoie, et ce qu'il refuse.
 *
 * **Le compte ne connaît pas le catalogue**, qui appartient au bot : il
 * accepte les brouillons, et ne contrôle que la forme et la taille
 * (`checkStrategyLibraryDocument`). Le verdict du bot reste exigé pour
 * attacher une stratégie à une paire et pour la publier.
 *
 * **Local d'abord** (décidé le 2026-11-27) : le jeton ne vit qu'une heure, et
 * l'on construit et backteste sans lui. L'app écrit localement, puis envoie
 * ses écritures en attente à la connexion suivante, chacune avec la version
 * qu'elle croit courante (`expectedVersion`). Le compte refuse une écriture
 * périmée (`STALE_VERSION`) en rendant sa version : l'app montre le conflit,
 * elle n'écrase jamais.
 *
 * Partagé pour que le contrôle soit le même des deux côtés : l'app sait
 * avant d'envoyer qu'un document serait refusé, et le dit.
 * ============================================================================
 */

/** Ce qu'une stratégie exécute : `IExchangeStrategy` sans son identité ni ses réglages codés. */
export type StrategyBlock = Pick<IExchangeStrategy, 'exitBehavior' | StrategySideKey>;

/**
 * Un document de la bibliothèque, tel que l'app l'écrit. Les champs sont ceux
 * de `StrategyDocument` dans l'app, à l'identique : le compte ne réécrit rien
 * de ce que l'utilisateur a saisi.
 *
 * `createdAt` et `updatedAt` sont ceux de l'**édition** (millisecondes,
 * horloge de l'appareil), pas de l'envoi : une stratégie modifiée hors ligne
 * lundi et synchronisée mardi a été modifiée lundi. L'instant où le compte l'a
 * rangée est `storedAt`.
 */
export interface StrategyLibraryDocument {
  id: string;
  name: string;
  description?: string;
  block: StrategyBlock;
  createdAt: number;
  updatedAt: number;
  /** Version de **forme** du document ; à ne pas confondre avec `version`, celle du contenu. */
  schemaVersion: number;
}

/**
 * Un document tel que le compte le renvoie : le document, plus ce que le
 * serveur seul écrit.
 */
export interface StrategyLibraryRecord extends StrategyLibraryDocument {
  /**
   * Entier, incrémenté par le serveur à chaque écriture acceptée, suppression
   * comprise ; **1** à la première. C'est lui que `expectedVersion` désigne.
   */
  version: number;
  /** ISO 8601 en UTC : la dernière écriture acceptée par le compte. */
  storedAt: string;
  /**
   * ISO 8601 en UTC si le document est supprimé, `null` sinon.
   *
   * Une suppression laisse une trace, contenu compris, pour que l'autre
   * appareil l'apprenne au lieu de renvoyer le document comme neuf — et pour
   * qu'une donnée de l'utilisateur ne disparaisse pas sans retour possible.
   * Réécrire l'`id` avec la version de la trace le fait revivre.
   */
  deletedAt: string | null;
}

/**
 * Le corps de `PUT /strategies/:id`.
 *
 * `expectedVersion` est la version que l'app croit courante : **0** pour un
 * document que le compte n'a jamais rangé. Toute autre valeur que la version
 * réelle fait refuser l'écriture (`STALE_VERSION`), création comprise — deux
 * appareils qui créent le même `id` ne s'écrasent pas.
 */
export interface StrategyLibraryWrite {
  document: StrategyLibraryDocument;
  expectedVersion: number;
}

/** Réponse `409` : le compte a une autre version que celle attendue. */
export interface StrategyLibraryConflict {
  code: 'STALE_VERSION';
  message: string;
  /** Ce que le compte range pour cet `id`, trace de suppression comprise ; `null` s'il n'a rien. */
  current: StrategyLibraryRecord | null;
}

/** Réponse `400` : le document ne passe pas `checkStrategyLibraryDocument`, ou ne va pas à cette route. */
export interface StrategyLibraryRejection {
  code: 'INVALID_STRATEGY_DOCUMENT';
  message: string;
  issues: StrategyLibraryIssue[];
}

/** Réponse `409` : la bibliothèque a atteint `MAX_STRATEGY_LIBRARY_DOCUMENTS`. */
export interface StrategyLibraryFull {
  code: 'STRATEGY_LIBRARY_FULL';
  message: string;
  limit: number;
}

export type StrategyLibraryErrorBody =
  | StrategyLibraryConflict
  | StrategyLibraryRejection
  | StrategyLibraryFull;

/**
 * Forme courante d'un document. Un document 1 (des règles seules, avant
 * l'étape 4a) se migre dans l'app avant d'être envoyé : le compte ne range
 * que la forme 2 et au-delà, et refuse le reste en le nommant.
 */
export const MIN_STRATEGY_LIBRARY_SCHEMA_VERSION = 2;

/**
 * Taille maximale d'un document, en caractères de son JSON.
 *
 * Mesuré le 2026-11-27 : une stratégie HMA 9/21 des deux côtés, avec un latent
 * et deux protections par côté, en fait environ 1 800. La limite laisse donc
 * de la place à une stratégie dense, et sert surtout à refuser bruyamment ce
 * qui n'en est pas une.
 */
export const MAX_STRATEGY_DOCUMENT_CHARS = 32_768;

/** Traces de suppression comprises : une bibliothèque ne grossit pas sans borne. */
export const MAX_STRATEGY_LIBRARY_DOCUMENTS = 500;

export const MAX_STRATEGY_NAME_LENGTH = 120;
export const MAX_STRATEGY_DESCRIPTION_LENGTH = 2_000;

/**
 * Ce que l'app produit (`st_` suivi d'un UUID, ou d'un horodatage et d'un
 * compteur) tient dans ce motif. ⚠️ L'import JSON de l'app accepte aujourd'hui
 * n'importe quel `id` non vide : un document importé hors motif sera refusé
 * à la synchronisation (`INVALID_ID`), et l'app devra lui donner un `id`
 * neuf — références de la watchlist comprises.
 */
export const STRATEGY_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

export type StrategyLibraryIssueCode =
  | 'NOT_AN_OBJECT'
  | 'UNKNOWN_FIELD'
  | 'INVALID_ID'
  | 'INVALID_NAME'
  | 'INVALID_DESCRIPTION'
  | 'INVALID_BLOCK'
  | 'INVALID_SCHEMA_VERSION'
  | 'INVALID_TIMESTAMP'
  | 'DOCUMENT_TOO_LARGE';

export interface StrategyLibraryIssue {
  code: StrategyLibraryIssueCode;
  /** Le champ concerné (`name`, `block`…), absent pour le document entier. */
  field?: string;
  message: string;
}

const DOCUMENT_FIELDS: ReadonlySet<string> = new Set<keyof StrategyLibraryDocument>([
  'id',
  'name',
  'description',
  'block',
  'createdAt',
  'updatedAt',
  'schemaVersion',
]);

/**
 * Contrôle la **forme** et la **taille** d'un document, rien de plus : un
 * brouillon sans règle passe, une règle que le bot refuserait aussi. Rend la
 * liste des anomalies, vide si le document peut être rangé.
 *
 * Un champ inconnu est refusé plutôt qu'ignoré : rangé sans être lu, il
 * vieillirait en silence ; écarté, il disparaîtrait sans que personne l'ait
 * vu. Le jour où le document gagne un champ, ce contrôle le nomme ici.
 *
 * Le `block` n'est contrôlé que comme objet : son contenu appartient au bot
 * (`validateStrategy`), et un brouillon a le droit d'être incomplet.
 */
export function checkStrategyLibraryDocument(raw: unknown): StrategyLibraryIssue[] {
  if (!isPlainObject(raw)) {
    return [{ code: 'NOT_AN_OBJECT', message: 'A strategy document must be a JSON object.' }];
  }

  const issues: StrategyLibraryIssue[] = [];

  for (const field of Object.keys(raw)) {
    if (!DOCUMENT_FIELDS.has(field)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `Unknown field "${field}": the library stores only ${[...DOCUMENT_FIELDS].join(', ')}.`,
      });
    }
  }

  const { id, name, description, block, createdAt, updatedAt, schemaVersion } = raw;

  if (typeof id !== 'string' || !STRATEGY_ID_PATTERN.test(id)) {
    issues.push({
      code: 'INVALID_ID',
      field: 'id',
      message: 'The id must be 1 to 80 letters, digits, "_" or "-".',
    });
  }

  if (
    typeof name !== 'string' ||
    name.trim().length === 0 ||
    name !== name.trim() ||
    name.length > MAX_STRATEGY_NAME_LENGTH
  ) {
    issues.push({
      code: 'INVALID_NAME',
      field: 'name',
      message: `The name must be a trimmed, non-empty text of at most ${MAX_STRATEGY_NAME_LENGTH} characters.`,
    });
  }

  if (
    description !== undefined &&
    (typeof description !== 'string' || description.length > MAX_STRATEGY_DESCRIPTION_LENGTH)
  ) {
    issues.push({
      code: 'INVALID_DESCRIPTION',
      field: 'description',
      message: `The description must be a text of at most ${MAX_STRATEGY_DESCRIPTION_LENGTH} characters.`,
    });
  }

  if (!isPlainObject(block)) {
    issues.push({
      code: 'INVALID_BLOCK',
      field: 'block',
      message: 'The block must be a JSON object.',
    });
  }

  if (
    typeof schemaVersion !== 'number' ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < MIN_STRATEGY_LIBRARY_SCHEMA_VERSION
  ) {
    issues.push({
      code: 'INVALID_SCHEMA_VERSION',
      field: 'schemaVersion',
      message: `The schema version must be an integer of at least ${MIN_STRATEGY_LIBRARY_SCHEMA_VERSION}: migrate an older document before storing it.`,
    });
  }

  for (const [field, value] of [
    ['createdAt', createdAt],
    ['updatedAt', updatedAt],
  ] as const) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      issues.push({
        code: 'INVALID_TIMESTAMP',
        field,
        message: `${field} must be a time in milliseconds since 1970.`,
      });
    }
  }

  const size = JSON.stringify(raw).length;
  if (size > MAX_STRATEGY_DOCUMENT_CHARS) {
    issues.push({
      code: 'DOCUMENT_TOO_LARGE',
      message: `The document is ${size} characters long, above the limit of ${MAX_STRATEGY_DOCUMENT_CHARS}.`,
    });
  }

  return issues;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
