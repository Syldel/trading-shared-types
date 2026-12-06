import { isPlainObject } from './contract-checks.js';
import {
  PUBLISHED_STRATEGY_ID_PATTERN,
  STRATEGY_ID_PATTERN,
  type StrategyBlock,
  type StrategyLibraryDocument,
  type StrategyLibraryIssue,
} from './strategy-library.js';

/**
 * ============================================================================
 * 🏪 STRATEGY MARKETPLACE — le contrat du compte (étape 5e, depuis 0.45.0)
 *
 * Décidé le 2026-11-23 et le 2026-12-02
 * (`hyperliquid-mobile/docs/strategies/strategy-model.md`) :
 *
 * - **publier fige une copie** de la version qu'un document de la
 *   bibliothèque a sur le compte. L'auteur continue d'éditer son document sans
 *   toucher à ce qui est publié ;
 * - **le compte publie ce qu'il range, pas ce que l'app envoie** : la requête
 *   nomme un document et sa version, et le compte copie le contenu qu'il tient
 *   à cette version — ou refuse si ce n'est plus la sienne. **La description
 *   comprise** (depuis 0.48.0) : jusque-là la requête portait la sienne, deux
 *   sources pour un même texte, et une publication rejouée avec une autre
 *   description rendait l'ancienne sans le dire ;
 * - **une fiche par document source**, sous un identifiant global `pub_…`,
 *   avec ses versions publiées numérotées 1, 2, 3. La marketplace montre la
 *   dernière ;
 * - **dépublier retire la fiche** de la marketplace sans rien effacer ;
 *   publier de nouveau la réactive avec une nouvelle version. Les copies déjà
 *   importées ne changent jamais ;
 * - **pas de résultat de backtest**, et rien qui dise « validée » ou « testée ».
 *   Le verdict du bot est demandé par l'app avant de publier : le compte ne
 *   connaît pas le catalogue ;
 * - **lue par les comptes connectés seulement**, sans route publique : le
 *   service qui garde les clés d'agent n'ouvre rien d'anonyme.
 *
 * Routes (toutes sous jeton utilisateur) :
 *
 * | route                              | droit                | corps → réponse                                      |
 * | ---------------------------------- | -------------------- | ---------------------------------------------------- |
 * | `GET /marketplace`                 | —                    | → `PublishedStrategy[]`, la dernière version de chaque fiche publiée |
 * | `POST /marketplace`                | `strategy:publish`   | `MarketplacePublish` → `PublishedStrategy`            |
 * | `DELETE /marketplace/:publishedId` | `strategy:unpublish` | → `PublishedStrategy`, la dernière version, dépubliée |
 * | `POST /marketplace/:publishedId/import` | —               | `MarketplaceImport` → `StrategyLibraryRecord`, la copie |
 *
 * **Importer, c'est le compte qui copie** (depuis 0.47.0) : la requête nomme
 * la fiche et la version que l'app montre, et le compte range dans la
 * bibliothèque de l'importateur une copie du contenu publié, avec l'origine
 * (`forkedFrom`) qu'il pose lui-même. Il publie ce qu'il range ; il importe ce
 * qu'il publie. Décidé le 2026-12-03, en revenant sur 5e1, où l'app créait la
 * copie et déclarait son origine : le compte l'acceptait sans la vérifier, et
 * une origine fausse fausserait la base dont une copie part
 * (`StrategyLibraryWrite`).
 * ============================================================================
 */

/** Une version publiée, figée, telle que le compte la rend. */
export interface PublishedStrategy {
  /** L'identifiant de la fiche (`PUBLISHED_STRATEGY_ID_PATTERN`), le même pour toutes ses versions. */
  publishedId: string;
  /** Le rang de cette version dans sa fiche, 1 à la première publication. */
  version: number;
  /** Le nom du document au moment de publier. */
  name: string;
  /** Celle du document au moment de publier, jamais vide (`hasPublishableDescription`). */
  description: string;
  block: StrategyBlock;
  schemaVersion: number;
  /**
   * Le nom du compte qui a publié, relu en base au moment de publier — jamais celui du jeton,
   * qu'un autre détenteur du secret peut écrire. Recopié : la marketplace se lit sans consulter
   * les comptes.
   */
  author: string;
  /** ISO 8601 en UTC. */
  publishedAt: string;
  /** ISO 8601 en UTC si la fiche est dépubliée, `null` sinon. `GET /marketplace` ne rend que `null`. */
  unpublishedAt: string | null;
  /**
   * Le document de la bibliothèque et sa version du compte dont cette version est la copie.
   * **Rendu à l'auteur seulement** : l'identifiant d'un document privé ne regarde que son
   * propriétaire. L'app de l'auteur s'en sert pour dire qu'un document est publié, et à quelle
   * version.
   */
  source?: { strategyId: string; version: number };
}

/** Le corps de `POST /marketplace`. */
export interface MarketplacePublish {
  /** Un document de la bibliothèque du compte qui publie. */
  strategyId: string;
  /**
   * La version **du compte** que l'app a lue (`StrategyLibraryRecord.version`) : le compte publie
   * ce contenu-là, ou refuse en `409 STALE_VERSION` s'il en tient un autre.
   */
  version: number;
}

/**
 * `POST /marketplace` publie une nouvelle version, sauf si la dernière version de la fiche copie
 * déjà cette version du document **et** que la fiche est publiée : la réponse est alors cette
 * version, sans en créer une seconde — une publication rejouée après une coupure ne fait pas
 * monter le compteur. Une fiche dépubliée reçoit toujours une nouvelle version, qui la réactive.
 *
 * Refus :
 *
 * - `400 INVALID_PUBLISH_REQUEST` (`MarketplaceRejection`) : le corps ne passe pas
 *   `checkMarketplacePublish` ;
 * - `403 PERMISSION_REQUIRED` (`PermissionRequiredBody`) : le compte n'a pas `strategy:publish` ;
 * - `409 STALE_VERSION` (`StrategyLibraryConflict`) : le compte n'a pas ce document à cette
 *   version — absent, supprimé, ou modifié depuis ; `current` dit ce qu'il tient ;
 * - `409 DESCRIPTION_REQUIRED` (`MarketplaceDescriptionRequired`) : le document n'a pas de
 *   description. La requête est juste, c'est le document qui ne peut pas être publié ainsi :
 *   l'utilisateur en écrit une, ce qui fait une nouvelle version, et publie celle-là ;
 * - `409 PUBLISH_CONFLICT` (`MarketplacePublishConflict`) : une autre publication du même
 *   document est passée au même instant. Rien n'est publié par cette requête ; la rejouer suffit.
 *
 * `DELETE /marketplace/:publishedId` est idempotent : une fiche déjà dépubliée est rendue telle
 * quelle. Refus : `403 PERMISSION_REQUIRED`, `404 UNKNOWN_PUBLISHED_STRATEGY`.
 */
export interface MarketplaceRejection {
  code: 'INVALID_PUBLISH_REQUEST';
  message: string;
  issues: StrategyLibraryIssue[];
}

export interface MarketplaceDescriptionRequired {
  code: 'DESCRIPTION_REQUIRED';
  message: string;
  strategyId: string;
}

export interface MarketplacePublishConflict {
  code: 'PUBLISH_CONFLICT';
  message: string;
}

export interface UnknownPublishedStrategy {
  code: 'UNKNOWN_PUBLISHED_STRATEGY';
  message: string;
  publishedId: string;
}

export type MarketplaceErrorBody =
  | MarketplaceRejection
  | MarketplaceDescriptionRequired
  | MarketplacePublishConflict
  | UnknownPublishedStrategy
  | MarketplaceImportRejection
  | StalePublishedVersion;

/** Le corps de `POST /marketplace/:publishedId/import`. */
export interface MarketplaceImport {
  /**
   * L'`id` que prend la copie dans la bibliothèque, tiré par l'app (`STRATEGY_ID_PATTERN`). C'est
   * aussi la clé d'idempotence : la même requête renvoyée après une coupure rend la copie déjà
   * faite au lieu d'en ranger une seconde.
   */
  id: string;
  /**
   * La version publiée que l'app montre. Le compte la copie si c'est toujours la dernière de la
   * fiche, et refuse sinon (`409 STALE_PUBLISHED_VERSION`) : l'utilisateur importe ce qu'il a vu,
   * ou apprend que la fiche a changé.
   */
  version: number;
}

/**
 * `POST /marketplace/:publishedId/import` range une copie de la **dernière version** d'une fiche
 * publiée dans la bibliothèque du compte qui importe, et rend `201` avec cette copie, version 1 :
 * le nom, la description, le bloc et la forme de la version publiée, `createdAt` et `updatedAt` à
 * l'heure du compte, et `forkedFrom` posé par lui. Aucun droit n'est exigé : tout compte connecté
 * lit la marketplace, et peut en importer.
 *
 * Rejouée — le compte range déjà sous cet `id` une copie vivante de cette version de cette
 * fiche —, la requête rend `200` et la copie telle qu'il la range, modifiée depuis comprise. Ce
 * cas est jugé en premier : une requête rejouée reçoit la même réponse même si la fiche a bougé
 * entre-temps.
 *
 * Refus, sans rien ranger :
 *
 * - `400 INVALID_IMPORT_REQUEST` (`MarketplaceImportRejection`) : le corps ne passe pas
 *   `checkMarketplaceImport` ;
 * - `404 UNKNOWN_PUBLISHED_STRATEGY` : aucune fiche sous cet identifiant, ou une fiche dépubliée ;
 * - `409 STALE_PUBLISHED_VERSION` (`StalePublishedVersion`) : la dernière version de la fiche
 *   n'est pas celle demandée ; `current` est celle que la marketplace montre ;
 * - `409 STALE_VERSION` (`StrategyLibraryConflict`) : le compte range déjà autre chose sous cet
 *   `id` — un autre document, une copie d'une autre version, une trace de suppression ; `current`
 *   dit quoi ;
 * - `409 STRATEGY_LIBRARY_FULL` (`StrategyLibraryFull`).
 */
export interface MarketplaceImportRejection {
  code: 'INVALID_IMPORT_REQUEST';
  message: string;
  issues: StrategyLibraryIssue[];
}

export interface StalePublishedVersion {
  code: 'STALE_PUBLISHED_VERSION';
  message: string;
  /** La dernière version de la fiche, celle que `GET /marketplace` montre maintenant. */
  current: PublishedStrategy;
}

const PUBLISH_FIELDS: ReadonlySet<string> = new Set<keyof MarketplacePublish>([
  'strategyId',
  'version',
]);

/**
 * Un document peut-il être publié tel que décrit ? La description est **obligatoire** à la
 * publication, alors qu'elle est facultative dans la bibliothèque : c'est elle qui dit à un autre
 * ce que fait la stratégie.
 *
 * Un texte fait d'espaces ne dit rien, et compte comme absent. Un texte entouré d'espaces passe et
 * se publie à l'identique : le compte ne réécrit rien de ce que l'utilisateur a saisi. Sa longueur
 * est déjà bornée par la bibliothèque (`checkStrategyLibraryDocument`).
 *
 * L'app l'applique avant de proposer de publier, le compte avant de publier.
 */
export function hasPublishableDescription<T extends Pick<StrategyLibraryDocument, 'description'>>(
  document: T,
): document is T & { description: string } {
  return document.description !== undefined && document.description.trim() !== '';
}

/**
 * Contrôle le corps de `POST /marketplace`. Le contenu publié n'en fait pas partie, description
 * comprise : le compte copie ce qu'il range à la version nommée.
 */
export function checkMarketplacePublish(raw: unknown): StrategyLibraryIssue[] {
  if (!isPlainObject(raw)) {
    return [{ code: 'NOT_AN_OBJECT', message: 'The request body must be a JSON object.' }];
  }

  const issues: StrategyLibraryIssue[] = [];
  for (const field of Object.keys(raw)) {
    if (!PUBLISH_FIELDS.has(field)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `Unknown field "${field}": the request body holds only ${[...PUBLISH_FIELDS].join(', ')}.`,
      });
    }
  }

  const { strategyId, version } = raw;
  if (typeof strategyId !== 'string' || !STRATEGY_ID_PATTERN.test(strategyId)) {
    issues.push({
      code: 'INVALID_ID',
      field: 'strategyId',
      message: 'strategyId must be the id of a document of the library.',
    });
  }
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    issues.push({
      code: 'INVALID_VERSION',
      field: 'version',
      message:
        'version must be an integer of at least 1: the version of the document the account holds.',
    });
  }
  return issues;
}

const IMPORT_FIELDS: ReadonlySet<string> = new Set<keyof MarketplaceImport>(['id', 'version']);

/**
 * Contrôle le corps de `POST /marketplace/:publishedId/import`. Le contenu de la copie n'en fait
 * pas partie : le compte copie ce qu'il publie.
 */
export function checkMarketplaceImport(raw: unknown): StrategyLibraryIssue[] {
  if (!isPlainObject(raw)) {
    return [{ code: 'NOT_AN_OBJECT', message: 'The request body must be a JSON object.' }];
  }

  const issues: StrategyLibraryIssue[] = [];
  for (const field of Object.keys(raw)) {
    if (!IMPORT_FIELDS.has(field)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `Unknown field "${field}": the request body holds only ${[...IMPORT_FIELDS].join(', ')}.`,
      });
    }
  }

  const { id, version } = raw;
  if (typeof id !== 'string' || !STRATEGY_ID_PATTERN.test(id)) {
    issues.push({
      code: 'INVALID_ID',
      field: 'id',
      message:
        'id must be the id the copy takes in the library: 1 to 80 letters, digits, "_" or "-".',
    });
  }
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    issues.push({
      code: 'INVALID_VERSION',
      field: 'version',
      message: 'version must be an integer of at least 1: the published version the app shows.',
    });
  }
  return issues;
}

/** Un identifiant de fiche bien formé (`pub_` et un UUID en minuscules). */
export function isPublishedStrategyId(value: unknown): value is string {
  return typeof value === 'string' && PUBLISHED_STRATEGY_ID_PATTERN.test(value);
}
