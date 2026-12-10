import type { IExchange } from './exchange/exchange-config.interface';
import type { BotExchange } from './exchange/exchange-pairs';

/**
 * L'agent (API wallet Hyperliquid) qui signe les ordres de l'utilisateur, tel
 * que `set-agent-key` (nest-mongo-user) l'a enregistré. Rien de secret : la clé
 * privée reste à part, scellée, et ne sort jamais vers le mobile.
 *
 * Ces valeurs sont **déclarées** à la saisie, pas lues chez Hyperliquid :
 * `address` est dérivée de la clé saisie, `name` et `validUntil` sont recopiés
 * de la page API de Hyperliquid. Le gateway refuse de signer quand `validUntil`
 * est passée, ou quand l'adresse de la clé ne correspond pas à `address`.
 */
export interface ExternalUserAgent {
  /** Adresse EIP-55 (casse mixte) ; à comparer en minuscules. */
  address: string;
  /** Le nom donné sur la page API de Hyperliquid, 1 à 16 caractères. */
  name: string;
  /** ISO 8601 en UTC : l'instant où Hyperliquid cesse d'accepter l'agent. */
  validUntil: string;
  /** ISO 8601 en UTC : l'enregistrement de cette clé par `set-agent-key`. */
  keyUpdatedAt: string;
}

/** Ce que `/internal/users` et `/auth/me` rendent tous deux d'un compte. */
export interface AccountBase {
  _id: string;
  walletAddress: string;
  username: string;
  createdAt: string;
  updatedAt: string;
  /**
   * Absent : aucune clé d'agent, ou une clé enregistrée avant que son
   * expiration soit demandée. Dans les deux cas le gateway refuse de signer.
   */
  agent?: ExternalUserAgent;
}

/**
 * Le compte tel que `/internal/users` le rend au bot. Ses paires sont des
 * `BotPair` depuis 0.49.0 : elles portent leur `id` et leur `version` sur le
 * compte, et un compte encore à l'ancien emplacement n'est plus servi au bot.
 */
export interface ExternalUser extends AccountBase {
  tradingSettings: Record<string, BotExchange>;
}

/**
 * ============================================================================
 * 🔑 LES DROITS DU COMPTE (étape 5d, depuis 0.44.0)
 *
 * Décidé le 2026-11-23 (`hyperliquid-mobile/docs/strategies/strategy-model.md`,
 * « Publier : un rôle et des droits ») : `nest-mongo-user` range des **rôles**
 * sur l'utilisateur, écrits par un script et jamais par une route, et la table
 * rôle → droits est écrite dans son code. Une route se protège par **droit**.
 *
 * Les rôles ne quittent pas le serveur : l'app ne reçoit que les droits
 * qu'ils donnent, pour n'afficher un geste qu'à bon escient. Le verdict du
 * serveur fait foi, toujours — il relit les rôles en base à chaque requête
 * protégée, jamais dans le jeton, que d'autres services savent signer.
 * ============================================================================
 */

/**
 * Les droits que ce contrat nomme. Un type seulement, sans liste en valeur :
 * l'app demande un droit précis, elle n'énumère pas ce que le serveur sait
 * accorder.
 */
export type AccountPermission = 'strategy:publish' | 'strategy:unpublish';

/**
 * Le compte tel que `GET /auth/me` le rend à son propriétaire. `/internal/users`
 * (le bot) rend `ExternalUser`, sans droits : le bot n'en exerce aucun.
 */
export interface AccountProfile extends AccountBase {
  /**
   * Les paires du compte, dans la forme d'avant l'étape 5a. Les paires de la
   * collection y portent aussi leur `id` et leur `version` depuis 0.49.0, mais
   * `/auth/me` sert encore celles d'un compte qui n'a pas été migré, qui n'en
   * ont pas : le type ne promet donc que `IExchangePair`. L'app lit
   * `GET /pairs` pour les paires elles-mêmes.
   */
  tradingSettings: Record<string, IExchange>;
  /**
   * Les droits que les rôles du compte lui donnent, calculés par le serveur.
   * `string[]` et non `AccountPermission[]` : un serveur plus récent peut
   * nommer un droit que ce build ne connaît pas, et le type ne doit pas
   * promettre le contraire. Un droit inconnu ne s'exerce pas.
   */
  permissions: string[];
}

/**
 * Le corps du `403` d'une route protégée par un droit que le compte n'a pas.
 * Il nomme le droit, pour que l'écran dise ce qui manque au lieu d'un refus
 * anonyme.
 */
export interface PermissionRequiredBody {
  code: 'PERMISSION_REQUIRED';
  permission: AccountPermission;
  message: string;
}
