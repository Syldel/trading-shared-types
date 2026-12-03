import type { IExchangeStrategy, StrategySideKey } from '../exchange/exchange-config.interface.js';
import { isPlainObject, isTrimmedText } from './contract-checks.js';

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
 *
 * Routes (toutes sous jeton utilisateur, le propriétaire étant pris dans le
 * jeton ; aucune ne voit les documents d'un autre compte) :
 *
 * | route                                      | corps / réponse                                   |
 * | ------------------------------------------ | ------------------------------------------------- |
 * | `GET /strategies`                          | → `StrategyLibraryRecord[]`, traces comprises     |
 * | `PUT /strategies/:id`                      | `StrategyLibraryWrite` → `StrategyLibraryRecord`  |
 * | `DELETE /strategies/:id?expectedVersion=n` | → `StrategyLibraryRecord`, la trace               |
 *
 * **Un seul document par `id`**, jamais d'historique : une écriture remplace
 * le contenu, `version` ne fait que compter. Une suppression **marque** le
 * document (`deletedAt`) au lieu de l'effacer, pour que l'autre appareil
 * l'apprenne, et la trace s'efface d'elle-même après
 * `STRATEGY_TRACE_RETENTION_DAYS` (décidé le 2026-12-01).
 *
 * **Une copie de la marketplace ne naît jamais d'un `PUT`** (depuis 0.47.0) :
 * le compte la fait lui-même, `POST /marketplace/:publishedId/import`
 * (`strategy-marketplace.ts`), et pose son origine (`forkedFrom`).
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
  /**
   * Présent sur une copie importée de la marketplace (étape 5e, depuis 0.45.0) : la version
   * publiée sur laquelle elle repose, sa **base**. Absent sur un document écrit ici. Une nouvelle
   * version publiée ne modifie jamais la copie d'elle-même.
   *
   * **Seul le compte l'écrit** (depuis 0.47.0) : il le pose en faisant la copie
   * (`POST /marketplace/:publishedId/import`), et lui seul le fera avancer le jour où une copie se
   * mettra à jour sur une version publiée plus récente. Un client le relit, le renvoie tel quel
   * ou l'omet ; il ne le pose ni ne le change jamais (voir `StrategyLibraryWrite`).
   */
  forkedFrom?: StrategyForkOrigin;
}

/**
 * La version publiée sur laquelle repose une copie de la bibliothèque
 * (`strategy-marketplace.ts`).
 *
 * `name` et `author` sont ceux de la version importée, gardés pour que la copie dise d'où elle
 * vient même après que la fiche a été dépubliée, ou republiée sous un autre nom — comme
 * `PairProvenance.name` pour une paire.
 */
export interface StrategyForkOrigin {
  /** L'identifiant global de la fiche, `pub_` suivi d'un UUID (`PUBLISHED_STRATEGY_ID_PATTERN`). */
  publishedId: string;
  /** Le rang de la version publiée dans sa fiche, 1 à la première. */
  version: number;
  name: string;
  author: string;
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
 *
 * Écrire sur une trace, à sa version, fait revivre le document : `deletedAt`
 * repasse à `null`, et la version croît comme pour toute écriture.
 *
 * `document.id` doit être l'`id` du chemin (`ID_MISMATCH` sinon) : un corps
 * envoyé à la mauvaise adresse rangerait un document sous un autre nom.
 *
 * Le document entier remplace le précédent — une `description` absente est
 * retirée —, **sauf `forkedFrom`, que seul le compte écrit** (depuis 0.47.0 ;
 * 0.46.0 le disait immuable) :
 *
 * - une **création** (`expectedVersion` 0) qui le porte est refusée : une
 *   copie de la marketplace naît de `POST /marketplace/:publishedId/import`,
 *   où le compte copie le contenu publié et pose l'origine lui-même ;
 * - absent d'un remplacement, le compte **garde** celui qu'il range ;
 * - identique, l'écriture passe ;
 * - différent, ou ajouté à un document qui n'en a pas : refusé.
 *
 * Chaque refus est un `400 INVALID_STRATEGY_DOCUMENT` avec l'anomalie
 * `FORKED_FROM_SET_BY_ACCOUNT`, et rien n'est écrit.
 *
 * Pourquoi le compte seul : l'origine est la **base** d'une copie, la version
 * publiée dont son contenu part. C'est elle qui permettra de dire qu'une
 * version plus récente existe, et si la copie a été modifiée depuis ; une base
 * fausse ferait conclure « pas modifiée » à tort, et une mise à jour écraserait
 * des modifications. Mesuré le 2026-12-03 : un compte qui prenait l'origine du
 * client rangeait une copie portant l'identifiant d'une fiche dépubliée, sans
 * rien vérifier. C'est le modèle de GitHub — un dépôt ne déclare pas être un
 * fork, il le devient par `POST /repos/{owner}/{repo}/forks`, et `parent`
 * n'existe que dans les réponses — et celui du champ `OUTPUT_ONLY` d'AIP-203,
 * à un écart près : un client qui change l'origine est refusé au lieu d'être
 * ignoré, parce qu'il a un défaut à montrer. Celui qui la renvoie telle quelle
 * ne reçoit jamais d'erreur.
 *
 * Et pourquoi la garder quand elle manque : un remplacement complet efface ce
 * qu'un client ne connaît pas (AIP-134 en fait l'argument contre `PUT`).
 * Mesuré le 2026-12-02 : l'app, dont le modèle n'avait pas `forkedFrom`,
 * renvoyait une copie renommée sans lui, et le compte la rangeait sans
 * origine. Un build ancien de l'app — celui d'un téléphone — ne le portera
 * jamais ; seul le compte peut le protéger.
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
 * La suppression, `DELETE /strategies/:id?expectedVersion=n` (n ≥ 1).
 *
 * - le document vivant à la version `n` devient une trace : `deletedAt` daté,
 *   **contenu gardé**, version `n + 1` ; la réponse est cette trace ;
 * - une trace à la version `n` est rendue telle quelle, sans nouvelle
 *   version : supprimer deux fois ne change rien, et un appareil qui rejoue
 *   sa suppression après une coupure ne fait pas monter la version ;
 * - toute autre version, ou un `id` que le compte n'a pas (jamais rangé, ou
 *   trace déjà purgée), donne `409 STALE_VERSION` avec `current`.
 *
 * Une trace est purgée par le compte `STRATEGY_TRACE_RETENTION_DAYS` jours
 * après `deletedAt`. Ce n'est pas une perte silencieuse : un appareil resté
 * hors ligne plus longtemps, qui renverrait le document à la version qu'il
 * connaît, reçoit `409 STALE_VERSION` avec `current: null`, et l'app le dit
 * au lieu de le recréer. ⚠️ En revanche, l'app ne peut plus distinguer une
 * trace purgée d'un document que le compte n'a jamais vu, ni d'un compte
 * vidé ou remplacé. Ce contrat prévoyait de retirer en local un document
 * absent de `GET /strategies` et sans écriture en attente ; l'étape 5c1
 * (2026-12-01) a fait l'inverse : l'app **demande**, le retirer ici ou le
 * renvoyer au compte (`hyperliquid-mobile/docs/strategies/strategy-model.md`,
 * « La synchronisation telle que 5c1 l'a faite »).
 *
 * Une paire qui en avait tiré sa stratégie garde sa copie et le nom du
 * document (`PairProvenance.name`) : elle dit d'où elle vient même après la
 * purge.
 */
export const STRATEGY_TRACE_RETENTION_DAYS = 90;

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

/**
 * L'identifiant d'une fiche de la marketplace : `pub_` et un UUID en minuscules, donné par le
 * compte à la première publication. Jamais un `_id` Mongo : il doit tenir hors de ce service.
 */
export const PUBLISHED_STRATEGY_ID_PATTERN =
  /^pub_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Le nom d'un compte tel que `nest-mongo-user` l'accepte à l'inscription, en minuscules. */
export const MAX_AUTHOR_NAME_LENGTH = 40;

export type StrategyLibraryIssueCode =
  | 'NOT_AN_OBJECT'
  | 'UNKNOWN_FIELD'
  | 'INVALID_ID'
  | 'INVALID_NAME'
  | 'INVALID_DESCRIPTION'
  | 'INVALID_BLOCK'
  | 'INVALID_SCHEMA_VERSION'
  | 'INVALID_TIMESTAMP'
  | 'DOCUMENT_TOO_LARGE'
  | 'INVALID_EXPECTED_VERSION'
  | 'INVALID_FORKED_FROM'
  | 'FORKED_FROM_SET_BY_ACCOUNT'
  | 'INVALID_VERSION'
  | 'ID_MISMATCH';

export interface StrategyLibraryIssue {
  code: StrategyLibraryIssueCode;
  /** Le champ concerné (`name`, `document.block`…), absent pour le document entier. */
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
  'forkedFrom',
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

  const { id, name, description, block, createdAt, updatedAt, schemaVersion, forkedFrom } = raw;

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

  if (forkedFrom !== undefined) issues.push(...checkStrategyForkOrigin(forkedFrom));

  const size = JSON.stringify(raw).length;
  if (size > MAX_STRATEGY_DOCUMENT_CHARS) {
    issues.push({
      code: 'DOCUMENT_TOO_LARGE',
      message: `The document is ${size} characters long, above the limit of ${MAX_STRATEGY_DOCUMENT_CHARS}.`,
    });
  }

  return issues;
}

/**
 * Contrôle le corps de `PUT /strategies/:id` : ses deux champs, la version
 * attendue (0 pour une création), le document, et que le document va bien à
 * cet `id`. Les champs du document sont préfixés (`document.name`).
 */
export function checkStrategyLibraryWrite(raw: unknown, routeId: string): StrategyLibraryIssue[] {
  if (!isPlainObject(raw)) {
    return [{ code: 'NOT_AN_OBJECT', message: 'The request body must be a JSON object.' }];
  }

  const issues: StrategyLibraryIssue[] = [];
  for (const field of Object.keys(raw)) {
    if (field !== 'document' && field !== 'expectedVersion') {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `Unknown field "${field}": the request body holds only document, expectedVersion.`,
      });
    }
  }

  issues.push(...checkStrategyLibraryExpectedVersion(raw.expectedVersion, 0));

  for (const issue of checkStrategyLibraryDocument(raw.document)) {
    issues.push({
      ...issue,
      field: issue.field === undefined ? 'document' : `document.${issue.field}`,
    });
  }

  // Une origine ne naît que de l'import, où le compte fait la copie : un document neuf n'en
  // apporte pas.
  if (
    raw.expectedVersion === 0 &&
    isPlainObject(raw.document) &&
    raw.document.forkedFrom !== undefined
  ) {
    issues.push({
      code: 'FORKED_FROM_SET_BY_ACCOUNT',
      field: 'document.forkedFrom',
      message:
        'A new document cannot carry an origin: the account sets it when it imports a published strategy (POST /marketplace/:publishedId/import).',
    });
  }

  const documentId = isPlainObject(raw.document) ? raw.document.id : undefined;
  if (typeof documentId === 'string' && documentId !== routeId) {
    issues.push({
      code: 'ID_MISMATCH',
      field: 'document.id',
      message: `The document "${documentId}" was sent to the address of "${routeId}".`,
    });
  }

  return issues;
}

/**
 * Une version attendue : un entier d'au moins `min` — **0** pour `PUT` (un
 * document jamais rangé), **1** pour `DELETE` (on ne supprime que ce qui a
 * été rangé). Un nombre seulement : le paramètre de requête de `DELETE` se
 * convertit avant, par le serveur, en chiffres seulement.
 */
export function checkStrategyLibraryExpectedVersion(
  raw: unknown,
  min: 0 | 1,
): StrategyLibraryIssue[] {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= min) return [];
  return [
    {
      code: 'INVALID_EXPECTED_VERSION',
      field: 'expectedVersion',
      message: `expectedVersion must be an integer of at least ${min}: the version of the document the app last read${min === 0 ? ', or 0 for a document never stored' : ''}.`,
    },
  ];
}

/**
 * Contrôle `forkedFrom` d'un **remplacement** contre celui que le compte range (`stored`,
 * `undefined` s'il n'en range pas) : la règle de `StrategyLibraryWrite`. Une création n'y passe
 * pas — `checkStrategyLibraryWrite` y refuse déjà toute origine.
 *
 * Absent du corps, il n'est pas comparé : le compte garde le sien. Partagé pour que l'app sache,
 * avant d'envoyer, qu'une écriture serait refusée.
 */
export function checkForkedFromChange(
  stored: StrategyForkOrigin | undefined,
  sent: StrategyForkOrigin | undefined,
): StrategyLibraryIssue[] {
  if (sent === undefined) return [];
  if (stored === undefined) {
    return [
      {
        code: 'FORKED_FROM_SET_BY_ACCOUNT',
        field: 'document.forkedFrom',
        message:
          'The origin of a copy is set by the account when it imports a published strategy: this document was stored without one, and none can be added.',
      },
    ];
  }
  if (sameForkOrigin(stored, sent)) return [];
  return [
    {
      code: 'FORKED_FROM_SET_BY_ACCOUNT',
      field: 'document.forkedFrom',
      message: `The origin of a copy is set by the account only: this document rests on ${stored.publishedId} version ${stored.version} ("${stored.name}" by ${stored.author}).`,
    },
  ];
}

/** Champ par champ : l'ordre des clés d'un objet relu de la base n'est pas celui de l'app. */
function sameForkOrigin(a: StrategyForkOrigin, b: StrategyForkOrigin): boolean {
  return (
    a.publishedId === b.publishedId &&
    a.version === b.version &&
    a.name === b.name &&
    a.author === b.author
  );
}

const FORK_ORIGIN_FIELDS: ReadonlySet<string> = new Set<keyof StrategyForkOrigin>([
  'publishedId',
  'version',
  'name',
  'author',
]);

/**
 * Contrôle la forme de `forkedFrom`, dans un document relu ou renvoyé tel quel : c'est le compte
 * qui l'écrit, jamais l'utilisateur. Une seule anomalie pour tout le champ, qui nomme ce qui ne
 * va pas. Un sous-champ inconnu est refusé, comme un champ inconnu du document.
 */
function checkStrategyForkOrigin(raw: unknown): StrategyLibraryIssue[] {
  const problems: string[] = [];
  if (!isPlainObject(raw)) {
    problems.push('it must be a JSON object');
  } else {
    const unknown = Object.keys(raw).filter((field) => !FORK_ORIGIN_FIELDS.has(field));
    if (unknown.length > 0) problems.push(`unknown fields ${unknown.join(', ')}`);
    if (
      typeof raw.publishedId !== 'string' ||
      !PUBLISHED_STRATEGY_ID_PATTERN.test(raw.publishedId)
    ) {
      problems.push('publishedId must be "pub_" followed by a lowercase UUID');
    }
    if (typeof raw.version !== 'number' || !Number.isSafeInteger(raw.version) || raw.version < 1) {
      problems.push('version must be an integer of at least 1');
    }
    if (!isTrimmedText(raw.name, MAX_STRATEGY_NAME_LENGTH)) {
      problems.push(
        `name must be a trimmed, non-empty text of at most ${MAX_STRATEGY_NAME_LENGTH} characters`,
      );
    }
    if (!isTrimmedText(raw.author, MAX_AUTHOR_NAME_LENGTH)) {
      problems.push(
        `author must be a trimmed, non-empty text of at most ${MAX_AUTHOR_NAME_LENGTH} characters`,
      );
    }
  }
  if (problems.length === 0) return [];
  return [
    {
      code: 'INVALID_FORKED_FROM',
      field: 'forkedFrom',
      message: `forkedFrom names the published version a copy comes from: ${problems.join('; ')}.`,
    },
  ];
}
