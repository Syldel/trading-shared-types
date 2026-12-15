import {
  isExpectedVersion,
  isMillisecondsTime,
  isPlainObject,
} from '../strategies/contract-checks.js';

/**
 * ============================================================================
 * 📈 CHART LAYOUTS — le contrat du compte
 *
 * La watchlist quitte le téléphone pour le compte (étape 3 de
 * `hyperliquid-mobile/docs/watchlist/account-sync.md`) : une collection
 * `chart_layouts` de `nest-mongo-user`, que l'app synchronise comme sa
 * bibliothèque de stratégies (`strategy-library.ts`), par le même mécanisme de
 * chaque côté. Ce fichier est le contrat entre les deux — ce que l'app envoie,
 * ce que le compte range et renvoie, et ce qu'il refuse.
 *
 * **Un chart par paire, et la paire est l'identité** (décidé le 2026-12-15) :
 * deux appareils qui ajoutent BTC avant de s'être synchronisés écrivent le même
 * document, et le second reçoit `409 STALE_VERSION`. Un doublon est impossible
 * par construction.
 *
 * **Le compte contrôle l'enveloppe, pas le contenu.** La paire, l'intervalle,
 * les dates, `schemaVersion` et la taille se contrôlent ici ; la configuration
 * du chart (`layout` : indicateurs, stratégies attachées, expressions) est
 * rangée sans être lue, comme le `block` d'une stratégie. Son type reste dans
 * l'app, la seule à la lire — le bot ne la lit jamais —, et elle évolue sans
 * redéployer le compte.
 *
 * **Un build ne réécrit jamais une forme plus récente que la sienne.** Le
 * compte range tout `schemaVersion` d'au moins 1 sans l'interpréter ; c'est
 * l'app qui, devant une version supérieure à la sienne, ouvre le chart sans le
 * réécrire. Sans cette règle, un téléphone pas encore mis à jour perdrait en
 * réécrivant les champs qu'il ignore : arrivé à `forkedFrom` le 2026-12-02.
 *
 * Routes (toutes sous jeton utilisateur, le propriétaire étant pris dans le
 * jeton ; aucune ne voit les documents d'un autre compte) :
 *
 * | route                                           | corps / réponse                           |
 * | ----------------------------------------------- | ----------------------------------------- |
 * | `GET /charts`                                   | → `ChartLayoutRecord[]`, traces comprises |
 * | `PUT /charts?coin=<paire>`                      | `ChartLayoutWrite` → `ChartLayoutRecord`  |
 * | `DELETE /charts?coin=<paire>&expectedVersion=n` | → `ChartLayoutRecord`, la trace           |
 *
 * **La paire voyage dans la requête, jamais dans le chemin.** Mesuré le
 * 2026-12-15 sur l'API publique : les 361 paires spot qu'on peut ajouter à la
 * watchlist ont toutes un `/` dans leur nom (`HYPE/USDC`, et `PURR/USDC` même
 * sous son nom de protocole). Dans un chemin, il devrait voyager en `%2F`, que
 * des proxys décodent ou refusent : le chart aurait échoué en production
 * seulement. C'est l'usage de Freqtrade — aucune de ses routes ne porte une
 * paire dans son chemin, elles la prennent en paramètre (`docs/rest-api.md`,
 * lu en brut) — et la règle d'AIP-122 : un identifiant d'URL n'emploie pas de
 * caractère à échapper, et son dernier segment ne contient pas de `/`.
 *
 * Le reste est la mécanique de la bibliothèque, à l'identique : un seul
 * document par paire, jamais d'historique ; `expectedVersion` 0 pour une
 * création, la version lue sinon, et toute autre valeur donne `409
 * STALE_VERSION` avec ce que le compte range ; une suppression laisse une trace
 * (`deletedAt`, contenu gardé, version suivante), qui fait revivre le document
 * quand on la réécrit à sa version, et qui s'efface d'elle-même après
 * `CHART_LAYOUT_TRACE_RETENTION_DAYS`.
 * ============================================================================
 */

/**
 * La configuration d'un chart telle que le compte la voit : un objet JSON qu'il ne lit pas. L'app
 * l'instancie avec son propre type (`ChartLayoutDocument<ChartLayout>`).
 */
export type ChartLayoutContent = Record<string, unknown>;

/**
 * Un chart de la watchlist, tel que l'app l'écrit.
 *
 * `addedAt` et `updatedAt` sont ceux de l'**utilisateur** (millisecondes, horloge de l'appareil),
 * pas de l'envoi : un chart modifié hors ligne lundi et synchronisé mardi a été modifié lundi.
 * L'instant où le compte l'a rangé est `storedAt`. Aucun ordre n'est exigé entre les deux dates :
 * elles peuvent venir de deux appareils dont les horloges ne s'accordent pas.
 */
export interface ChartLayoutDocument<L extends object = ChartLayoutContent> {
  /** La paire, et l'identité du document : `BTC`, `xyz:BRENTOIL`, `HYPE/USDC`. */
  coin: string;
  /** L'intervalle des bougies choisi dans le chart : `1m`, `4h`, `1d`… */
  interval: string;
  /** L'ajout à la watchlist, en millisecondes. */
  addedAt: number;
  /** La dernière modification faite par l'utilisateur, en millisecondes. */
  updatedAt: number;
  /**
   * Version de **forme** du contenu, que l'app fait monter à chaque changement ; à ne pas
   * confondre avec `version`, celle du document sur le compte.
   */
  schemaVersion: number;
  /** La configuration du chart, rangée sans être lue. */
  layout: L;
}

/** Un chart tel que le compte le renvoie : le document, plus ce que le serveur seul écrit. */
export interface ChartLayoutRecord<
  L extends object = ChartLayoutContent,
> extends ChartLayoutDocument<L> {
  /**
   * Entier, incrémenté par le serveur à chaque écriture acceptée, suppression comprise ; **1** à
   * la première. C'est lui que `expectedVersion` désigne.
   */
  version: number;
  /** ISO 8601 en UTC : la dernière écriture acceptée par le compte. */
  storedAt: string;
  /**
   * ISO 8601 en UTC si la paire a été retirée de la watchlist, `null` sinon.
   *
   * La trace garde le contenu, pour que l'autre appareil apprenne le retrait au lieu de renvoyer le
   * chart comme neuf. Rajouter la paire écrit sur la trace, à sa version, et la fait revivre :
   * c'est l'app qui décide de ce qu'elle y écrit (un chart vierge, comme aujourd'hui).
   */
  deletedAt: string | null;
}

/**
 * Le corps de `PUT /charts?coin=<paire>`.
 *
 * `expectedVersion` est la version que l'app croit courante : **0** pour une paire que le compte
 * n'a jamais rangée. Toute autre valeur que la version réelle fait refuser l'écriture
 * (`STALE_VERSION`), création comprise : c'est ce qui garantit un seul chart par paire.
 *
 * `document.coin` doit être la paire de l'adresse (`COIN_MISMATCH` sinon) : un corps envoyé à la
 * mauvaise adresse rangerait un chart sous une autre paire. Le document entier remplace le
 * précédent.
 */
export interface ChartLayoutWrite<L extends object = ChartLayoutContent> {
  document: ChartLayoutDocument<L>;
  expectedVersion: number;
}

/** Réponse `409` : le compte a une autre version que celle attendue. */
export interface ChartLayoutConflict<L extends object = ChartLayoutContent> {
  code: 'STALE_VERSION';
  message: string;
  /** Ce que le compte range pour cette paire, trace comprise ; `null` s'il n'a rien. */
  current: ChartLayoutRecord<L> | null;
}

/** Réponse `400` : l'adresse, le corps ou le document ne passent pas les contrôles. */
export interface ChartLayoutRejection {
  code: 'INVALID_CHART_LAYOUT';
  message: string;
  issues: ChartLayoutIssue[];
}

/** Réponse `409` : le compte range déjà `MAX_CHART_LAYOUTS` charts, traces comprises. */
export interface ChartLayoutsFull {
  code: 'CHART_LAYOUTS_FULL';
  message: string;
  limit: number;
}

export type ChartLayoutErrorBody<L extends object = ChartLayoutContent> =
  | ChartLayoutConflict<L>
  | ChartLayoutRejection
  | ChartLayoutsFull;

/** La collection des charts, `GET`, `PUT` et `DELETE`. */
export const CHART_LAYOUTS_ROUTE = '/charts';

/**
 * La suppression, `DELETE /charts?coin=<paire>&expectedVersion=n` (n ≥ 1), suit la règle de la
 * bibliothèque :
 *
 * - le chart vivant à la version `n` devient une trace : `deletedAt` daté, **contenu gardé**,
 *   version `n + 1` ; la réponse est cette trace ;
 * - une trace à la version `n` est rendue telle quelle : un appareil qui rejoue son retrait après
 *   une coupure ne fait pas monter la version ;
 * - toute autre version, ou une paire que le compte n'a pas, donne `409 STALE_VERSION` avec
 *   `current`.
 *
 * La trace est purgée `CHART_LAYOUT_TRACE_RETENTION_DAYS` jours après `deletedAt`, la durée de la
 * bibliothèque : un appareil resté hors ligne plus longtemps reçoit alors `current: null`, et l'app
 * le dit au lieu de recréer le chart.
 */
export const CHART_LAYOUT_TRACE_RETENTION_DAYS = 90;

/** La première forme du contenu, celle de l'app au 2026-12-15 (`WATCHLIST_ITEM_SCHEMA_VERSION`). */
export const MIN_CHART_LAYOUT_SCHEMA_VERSION = 1;

/**
 * Taille maximale d'un document, en caractères de son JSON — celle d'une stratégie.
 *
 * ⚠️ Estimée, pas mesurée sur des données réelles, le 2026-12-15, avec le modèle des indicateurs de
 * l'app : 2 172 caractères pour un chart courant (six indicateurs, deux stratégies, deux
 * expressions), 5 955 pour un chart lourd (douze indicateurs dont trois à niveaux et zones et six à
 * sous-champs, six stratégies, quinze expressions). La limite en laisse plus de cinq fois autant :
 * elle sert à refuser bruyamment ce qui n'est pas un chart.
 */
export const MAX_CHART_LAYOUT_DOCUMENT_CHARS = 32_768;

/**
 * Traces comprises : le compte ne grossit pas sans borne.
 *
 * Un garde-fou contre un défaut qui écrirait en boucle, pas un choix d'architecture. Ce qu'il
 * borne, c'est la configuration des charts, jamais leurs bougies, qui ne quittent pas Hyperliquid :
 *
 * - **sur l'appareil**, la watchlist entière est une seule valeur rangée, réécrite à chaque geste ;
 * - **sur le compte**, `GET /charts` rend toutes les configurations à chaque synchronisation, à
 *   des moments clés et non en changeant de page : l'appareil garde une copie complète, pour
 *   travailler sans session, et c'est elle que l'écran lit.
 *
 * À la taille d'un chart lourd, 200 charts font environ 1,2 Mo ; une watchlist de vingt charts
 * courants, environ 45 ko. Une paire n'a qu'un document, trace comprise : les traces ne dépassent
 * jamais le nombre de paires retirées depuis `CHART_LAYOUT_TRACE_RETENTION_DAYS`.
 */
export const MAX_CHART_LAYOUTS = 200;

/**
 * La forme d'une paire, pas son existence : le compte ne connaît pas les marchés, c'est
 * Hyperliquid. Le motif dit les deux seules formes que la watchlist range, et rien de plus.
 *
 * Mesuré le 2026-12-15 sur l'API publique (`allPerpMetas`, `spotMeta`) :
 *
 * - 583 perps sur 11 dex, délistés compris : lettres et chiffres, plus le `:` du préfixe de dex
 *   (`xyz:BRENTOIL`, `vntl:ANTHROPIC`) ; 14 caractères au plus ;
 * - 361 paires spot, sous le nom d'affichage que la watchlist range : majuscules, chiffres et
 *   un `/` (`HYPE/USDC`) ; 11 caractères au plus ;
 * - aucun doublon, et aucun autre caractère.
 *
 * D'où le motif : des lettres et des chiffres, puis au plus un `:` (le dex d'un perp HIP-3) ou un
 * `/` (la devise de cotation d'une paire spot), suivi d'autant de lettres et de chiffres. Chaque
 * partie a 20 caractères au plus, plus du double de la plus longue mesurée (`ANTHROPIC`). Un nom de
 * protocole du spot (`@107`) n'y entre pas : le sélecteur de la watchlist range le nom d'affichage.
 * Un nom qu'Hyperliquid écrirait autrement serait refusé en le nommant, et le motif s'élargirait
 * alors sur une mesure, pas avant. La casse compte : `kPEPE` est un nom d'Hyperliquid.
 */
export const CHART_COIN_PATTERN = /^[A-Za-z0-9]{1,20}(?:[:/][A-Za-z0-9]{1,20})?$/;

/**
 * La forme d'un intervalle de bougies : un nombre et une unité (`m`, `h`, `d`, `w`, `M` pour le
 * mois). Les quatorze intervalles d'Hyperliquid (`CANDLE_INTERVALS` de `@syldel/hl-shared-types`, de
 * `1m` à `1M`) y entrent tous ; les libellés d'affichage de l'app (`4H`) et les codes de
 * `ChartInterval` (`240`, `1D`) n'y entrent pas.
 *
 * Une forme, et non la liste : la liste appartient à l'exchange, et le compte ne lit jamais
 * l'intervalle. Un intervalle qu'Hyperliquid ajouterait passerait sans redéployer le compte.
 * ⚠️ Un build qui ne le connaît pas recevra donc un chart qu'il ne sait pas ouvrir dans cet
 * intervalle : à l'app de l'ouvrir sans le réécrire, comme un `schemaVersion` plus récent (étape 5).
 */
export const CHART_INTERVAL_PATTERN = /^[1-9][0-9]{0,2}[mhdwM]$/;

export type ChartLayoutIssueCode =
  | 'NOT_AN_OBJECT'
  | 'UNKNOWN_FIELD'
  | 'INVALID_COIN'
  | 'INVALID_INTERVAL'
  | 'INVALID_TIMESTAMP'
  | 'INVALID_SCHEMA_VERSION'
  | 'INVALID_LAYOUT'
  | 'DOCUMENT_TOO_LARGE'
  | 'INVALID_EXPECTED_VERSION'
  | 'COIN_MISMATCH';

export interface ChartLayoutIssue {
  code: ChartLayoutIssueCode;
  /** Le champ (`interval`, `document.layout`, `coin` pour l'adresse…) ; absent pour le tout. */
  field?: string;
  message: string;
}

const DOCUMENT_FIELDS: ReadonlySet<string> = new Set<keyof ChartLayoutDocument>([
  'coin',
  'interval',
  'addedAt',
  'updatedAt',
  'schemaVersion',
  'layout',
]);

/**
 * La paire d'une adresse (`?coin=`), pour `PUT` comme pour `DELETE`. Un paramètre répété arrive en
 * liste au serveur : il est refusé comme tout ce qui n'est pas un texte.
 */
export function checkChartLayoutCoin(raw: unknown): ChartLayoutIssue[] {
  if (isChartCoin(raw)) return [];
  return [
    {
      code: 'INVALID_COIN',
      field: 'coin',
      message: `The address must name one pair in its coin parameter: ${COIN_RULE}.`,
    },
  ];
}

/**
 * Contrôle l'**enveloppe** d'un chart et sa **taille**, rien de plus : la configuration n'est
 * contrôlée que comme objet. Rend la liste des anomalies, vide si le chart peut être rangé.
 *
 * Un champ inconnu de l'enveloppe est refusé plutôt qu'ignoré : rangé sans être lu, il
 * vieillirait en silence ; écarté, il disparaîtrait sans que personne l'ait vu. Ce qui doit
 * évoluer librement va dans `layout`.
 */
export function checkChartLayoutDocument(raw: unknown): ChartLayoutIssue[] {
  if (!isPlainObject(raw)) {
    return [{ code: 'NOT_AN_OBJECT', message: 'A chart layout must be a JSON object.' }];
  }

  const issues: ChartLayoutIssue[] = [];

  for (const field of Object.keys(raw)) {
    if (!DOCUMENT_FIELDS.has(field)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `Unknown field "${field}": a chart layout holds only ${[...DOCUMENT_FIELDS].join(', ')}, and its configuration goes in layout.`,
      });
    }
  }

  const { coin, interval, addedAt, updatedAt, schemaVersion, layout } = raw;

  if (!isChartCoin(coin)) {
    issues.push({ code: 'INVALID_COIN', field: 'coin', message: `The coin is ${COIN_RULE}.` });
  }

  if (typeof interval !== 'string' || !CHART_INTERVAL_PATTERN.test(interval)) {
    issues.push({
      code: 'INVALID_INTERVAL',
      field: 'interval',
      message:
        'The interval must be a candle interval: a number and a unit, m, h, d, w or M (1m, 4h, 1d, 1M).',
    });
  }

  for (const [field, value] of [
    ['addedAt', addedAt],
    ['updatedAt', updatedAt],
  ] as const) {
    if (!isMillisecondsTime(value)) {
      issues.push({
        code: 'INVALID_TIMESTAMP',
        field,
        message: `${field} must be a time in milliseconds since 1970.`,
      });
    }
  }

  if (
    typeof schemaVersion !== 'number' ||
    !Number.isInteger(schemaVersion) ||
    schemaVersion < MIN_CHART_LAYOUT_SCHEMA_VERSION
  ) {
    issues.push({
      code: 'INVALID_SCHEMA_VERSION',
      field: 'schemaVersion',
      message: `The schema version must be an integer of at least ${MIN_CHART_LAYOUT_SCHEMA_VERSION}.`,
    });
  }

  if (!isPlainObject(layout)) {
    issues.push({
      code: 'INVALID_LAYOUT',
      field: 'layout',
      message: 'The layout must be a JSON object.',
    });
  }

  const size = JSON.stringify(raw).length;
  if (size > MAX_CHART_LAYOUT_DOCUMENT_CHARS) {
    issues.push({
      code: 'DOCUMENT_TOO_LARGE',
      message: `The chart layout is ${size} characters long, above the limit of ${MAX_CHART_LAYOUT_DOCUMENT_CHARS}.`,
    });
  }

  return issues;
}

/**
 * Contrôle `PUT /charts?coin=<paire>` : la paire de l'adresse (`queryCoin`, tel que le serveur la
 * reçoit), les deux champs du corps, la version attendue (0 pour une création), le document, et
 * que le document va bien à cette paire. Les champs du document sont préfixés (`document.layout`).
 */
export function checkChartLayoutWrite(raw: unknown, queryCoin: unknown): ChartLayoutIssue[] {
  const issues = checkChartLayoutCoin(queryCoin);

  if (!isPlainObject(raw)) {
    return [
      ...issues,
      { code: 'NOT_AN_OBJECT', message: 'The request body must be a JSON object.' },
    ];
  }

  for (const field of Object.keys(raw)) {
    if (field !== 'document' && field !== 'expectedVersion') {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `Unknown field "${field}": the request body holds only document, expectedVersion.`,
      });
    }
  }

  issues.push(...checkChartLayoutExpectedVersion(raw.expectedVersion, 0));

  for (const issue of checkChartLayoutDocument(raw.document)) {
    issues.push({
      ...issue,
      field: issue.field === undefined ? 'document' : `document.${issue.field}`,
    });
  }

  const documentCoin = isPlainObject(raw.document) ? raw.document.coin : undefined;
  if (typeof documentCoin === 'string' && isChartCoin(queryCoin) && documentCoin !== queryCoin) {
    issues.push({
      code: 'COIN_MISMATCH',
      field: 'document.coin',
      message: `The ${documentCoin} chart was sent to the address of ${queryCoin}.`,
    });
  }

  return issues;
}

/**
 * Une version attendue : un entier d'au moins `min` — **0** pour `PUT` (une paire jamais rangée),
 * **1** pour `DELETE` (on ne retire que ce qui a été rangé). Un nombre seulement : le paramètre de
 * requête de `DELETE` se convertit avant, par le serveur, en chiffres seulement.
 */
export function checkChartLayoutExpectedVersion(raw: unknown, min: 0 | 1): ChartLayoutIssue[] {
  if (isExpectedVersion(raw, min)) return [];
  return [
    {
      code: 'INVALID_EXPECTED_VERSION',
      field: 'expectedVersion',
      message: `expectedVersion must be an integer of at least ${min}: the version of the chart the app last read${min === 0 ? ', or 0 for a pair never stored' : ''}.`,
    },
  ];
}

const COIN_RULE =
  'a market name: 1 to 20 letters or digits, then at most one ":" or "/" and 1 to 20 more (BTC, xyz:BRENTOIL, HYPE/USDC)';

function isChartCoin(value: unknown): value is string {
  return typeof value === 'string' && CHART_COIN_PATTERN.test(value);
}
