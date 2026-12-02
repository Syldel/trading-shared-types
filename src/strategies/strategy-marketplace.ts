import { isPlainObject, isTrimmedText } from './contract-checks.js';
import {
  MAX_STRATEGY_DESCRIPTION_LENGTH,
  PUBLISHED_STRATEGY_ID_PATTERN,
  STRATEGY_ID_PATTERN,
  type StrategyBlock,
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
 *   à cette version — ou refuse si ce n'est plus la sienne ;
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
 *
 * Importer n'est pas une route : l'app crée un document de sa bibliothèque,
 * avec `forkedFrom` (`StrategyForkOrigin`), et le synchronise comme les autres.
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
  /** Écrite au moment de publier, obligatoire. */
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
  description: string;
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
  | MarketplacePublishConflict
  | UnknownPublishedStrategy;

const PUBLISH_FIELDS: ReadonlySet<string> = new Set<keyof MarketplacePublish>([
  'strategyId',
  'version',
  'description',
]);

/**
 * Contrôle le corps de `POST /marketplace`. La description est **obligatoire** à la publication,
 * alors qu'elle est facultative dans la bibliothèque : c'est elle qui dit à un autre ce que fait
 * la stratégie.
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

  const { strategyId, version, description } = raw;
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
  if (!isTrimmedText(description, MAX_STRATEGY_DESCRIPTION_LENGTH)) {
    issues.push({
      code: 'INVALID_DESCRIPTION',
      field: 'description',
      message: `A published strategy needs a description: a trimmed, non-empty text of at most ${MAX_STRATEGY_DESCRIPTION_LENGTH} characters.`,
    });
  }
  return issues;
}

/** Un identifiant de fiche bien formé (`pub_` et un UUID en minuscules). */
export function isPublishedStrategyId(value: unknown): value is string {
  return typeof value === 'string' && PUBLISHED_STRATEGY_ID_PATTERN.test(value);
}
