import { chartIntervalMap } from '../chart.type.js';
import { MAX_STRATEGY_NAME_LENGTH, STRATEGY_ID_PATTERN } from '../strategies/strategy-library.js';
import type { IExchangePair } from './exchange-config.interface.js';

/**
 * ============================================================================
 * 🔗 LES PAIRES SUR LE COMPTE — le contrat de `nest-mongo-user`
 *
 * Étape 5a (`hyperliquid-mobile/docs/strategies/strategy-model.md`, « Les
 * paires dans leur propre collection ») : les paires quittent
 * `tradingSettings`, qu'une seule route réécrivait d'un bloc. Le PC qui
 * modifiait ETH renvoyait la copie de BTC qu'il avait lue dix minutes plus
 * tôt, et effaçait sans un mot le réglage fait entre-temps sur le téléphone —
 * que le bot exécutait ensuite.
 *
 * Elles vivent désormais dans une collection, **une écriture par paire**, avec
 * la version attendue : le compte refuse une écriture périmée
 * (`STALE_VERSION`) en rendant ce qu'il range, et l'app montre le conflit au
 * lieu d'écraser. Le même mécanisme que la bibliothèque
 * (`strategy-library.ts`), sans file locale : une paire pilote de l'argent
 * réel, le compte fait autorité.
 *
 * **Ce que lit le bot** : `/internal/users` et `/auth/me` assemblent
 * `tradingSettings.<exchange>.pairs` depuis la collection, dans la forme
 * `IExchangePair`, plus l'`id` et la `version` de chaque paire depuis 0.49.0
 * (`BotPair`, `botPairOf`) : le bot dira avec quelle version de quelle paire
 * il a agi. Ces deux champs étaient retirés jusque-là.
 *
 * **Une paire dit d'où vient sa stratégie** (étape 5c2, 2026-12-01) : la
 * `provenance` nomme le document de la bibliothèque appliqué et sa version.
 * Elle reste au compte et à l'app ; le bot ne la reçoit pas.
 *
 * **Le compte ne contrôle que la forme et la taille** (`checkPairDocument`).
 * Le sens de la stratégie appartient au bot, qui la revalide à chaque passage.
 * Partagé pour que l'app sache avant d'envoyer qu'une paire serait refusée.
 *
 * Routes (toutes sous jeton utilisateur, le propriétaire étant pris dans le
 * jeton) :
 *
 * | route                                       | corps / réponse                         |
 * | ------------------------------------------- | --------------------------------------- |
 * | `GET /pairs`                                | → `PairRecord[]`, dans l'ordre de création |
 * | `POST /pairs`                               | `PairCreate` → `201 PairRecord`, version 1 |
 * | `PUT /pairs/:id`                            | `PairWrite` → `PairRecord`              |
 * | `DELETE /pairs/:id?expectedVersion=n`       | → `204`                                 |
 * | `PATCH /exchanges/:exchange`                | `ExchangeSwitch` → `ExchangeSwitchState` |
 *
 * `PATCH /auth/strategy`, qui écrivait tout le bloc, répond `410 Gone`.
 * ============================================================================
 */

/**
 * D'où vient la stratégie d'une paire : le document de la bibliothèque qu'on lui a appliqué
 * (étape 5c2, 2026-12-01, `hyperliquid-mobile/docs/strategies/strategy-model.md`, « Une paire
 * garde une copie, et sa provenance »).
 *
 * La paire garde toujours sa **copie** : la provenance ne la remplace pas, elle dit de quelle
 * version de quel document elle a été tirée. C'est ce qui permet à l'app de dire qu'une version
 * plus récente existe, et de l'appliquer par un geste explicite, avec le verdict du bot — jamais
 * en silence, puisque la bibliothèque accepte les brouillons.
 */
export interface PairProvenance {
  /** L'`id` du document de la bibliothèque (`StrategyLibraryRecord.id`, `st_…`). */
  strategyId: string;
  /**
   * La version **du compte** du document appliqué (`StrategyLibraryRecord.version`), et non une
   * version locale : deux appareils lisent ainsi la même chose. Un document jamais rangé sur le
   * compte n'en a pas, et ne peut donc pas être la provenance d'une paire.
   */
  version: number;
  /**
   * Son nom au moment de l'appliquer : la paire peut encore dire d'où elle vient quand le document
   * a quitté la bibliothèque. Le nom courant, s'il existe, est celui de la bibliothèque.
   */
  name: string;
}

/**
 * Une paire telle que l'app l'écrit : `IExchangePair`, plus sa provenance. La provenance est au
 * compte et à l'app ; le bot lit `botPairOf`, qui ne la porte pas.
 */
export type PairDocument = IExchangePair & { provenance?: PairProvenance };

/**
 * ============================================================================
 * LA PAIRE TELLE QUE LE BOT LA LIT (depuis 0.49.0)
 *
 * `IExchangePair`, plus l'`id` et la `version` de la paire sur le compte —
 * **ni** la provenance, **ni** les dates. Le chantier de l'historique des trades
 * (`hyperliquid-mobile/docs/roadmap.md`, « l'historique et l'explication des
 * trades du bot ») en a besoin : une décision du bot devra dire avec quelle
 * version de quelle paire elle a été prise, et l'archive des versions de
 * `nest-mongo-user` dira ce que cette version contenait.
 *
 * L'`id` et non le nom : une paire supprimée puis recréée sous le même nom
 * n'est pas la même.
 *
 * ⚠️ Requis, et c'est voulu : une paire servie au bot sans eux ne viendrait que
 * de l'ancien emplacement (`tradingSettings.<exchange>.pairs`), que
 * `/internal/users` refuse désormais de servir plutôt que de l'assembler sans
 * identité.
 * ============================================================================
 */
export type BotPair = IExchangePair & {
  /** `PairRecord.id` : `pr_` suivi de 24 chiffres hexadécimaux. */
  id: string;
  /** `PairRecord.version` : la version rangée sur le compte quand le bot a lu la liste. */
  version: number;
};

/** Un exchange du compte, tel que le bot le lit : l'interrupteur, et ses paires. */
export type BotExchange = {
  enabled?: boolean;
  pairs: BotPair[];
};

/**
 * Une paire telle que le compte la renvoie : le document, plus ce que le
 * serveur seul écrit.
 */
export interface PairRecord extends PairDocument {
  /**
   * `pr_` suivi de 24 chiffres hexadécimaux, donné par le serveur à la
   * création et **jamais réutilisé** : une paire supprimée puis recréée sous
   * le même nom n'est pas la même. C'est à lui que s'accrochera l'historique
   * des paires (`hyperliquid-mobile/docs/roadmap.md`).
   */
  id: string;
  /** La clé de l'exchange dans `tradingSettings` (`hyperliquid`). Fixée à la création. */
  exchange: string;
  /**
   * Entier, incrémenté par le serveur à chaque écriture acceptée ; **1** à la
   * création. C'est lui que `expectedVersion` désigne.
   */
  version: number;
  /** ISO 8601 en UTC : la création de la paire sur le compte. */
  createdAt: string;
  /** ISO 8601 en UTC : la dernière écriture acceptée. */
  storedAt: string;
}

/** Le corps de `POST /pairs`. Le nom est unique par exchange, sur le compte. */
export interface PairCreate {
  exchange: string;
  pair: PairDocument;
}

/**
 * Le corps de `PUT /pairs/:id` : la paire entière, qui remplace la
 * précédente, et la version que l'app croit courante. L'exchange ne change
 * pas : une paire déplacée est une autre paire.
 */
export interface PairWrite {
  pair: PairDocument;
  expectedVersion: number;
}

/**
 * Le corps de `PATCH /exchanges/:exchange` : l'interrupteur de l'exchange, le
 * seul réglage qui reste sur le compte. Un seul champ, écrit seul — jamais
 * tout `tradingSettings`.
 */
export interface ExchangeSwitch {
  enabled: boolean;
}

/** La réponse de `PATCH /exchanges/:exchange`. */
export interface ExchangeSwitchState {
  exchange: string;
  enabled: boolean;
}

/**
 * Réponse `409` : le compte a une autre version que celle attendue.
 *
 * `current` vaut `null` quand la paire n'existe plus — supprimée depuis un
 * autre appareil. Une suppression est un changement comme un autre : l'app le
 * montre au lieu de recréer la paire en douce.
 */
export interface PairConflict {
  code: 'STALE_VERSION';
  message: string;
  current: PairRecord | null;
}

/** Réponse `409` : l'exchange a déjà une paire de ce nom. */
export interface PairNameTaken {
  code: 'PAIR_NAME_TAKEN';
  message: string;
  current: PairRecord;
}

/**
 * Réponse `400` : la requête ne passe pas `checkPairCreate`, `checkPairWrite`
 * ou `checkExpectedVersion`.
 */
export interface PairRejection {
  code: 'INVALID_PAIR';
  message: string;
  issues: PairIssue[];
}

/** Réponse `404` : le compte n'a pas cet exchange dans `tradingSettings`. */
export interface UnknownExchange {
  code: 'UNKNOWN_EXCHANGE';
  message: string;
  exchange: string;
}

/** Réponse `409` : le compte a atteint `MAX_PAIRS_PER_ACCOUNT`. */
export interface PairsFull {
  code: 'PAIRS_FULL';
  message: string;
  limit: number;
}

/**
 * Réponse `409` : le compte range encore des paires dans `tradingSettings`,
 * l'ancien emplacement. Toute écriture de paire est refusée tant que la
 * migration (`npm run migrate:pairs` dans `nest-mongo-user`) ne les a pas
 * déplacées : écrire dans la collection pendant que l'ancien emplacement est
 * encore lu ferait deux sources pour la même paire.
 *
 * ⚠️ Transitoire : disparaît avec le repli de lecture, une fois la migration
 * passée en production.
 */
export interface PairsNotMigrated {
  code: 'PAIRS_NOT_MIGRATED';
  message: string;
}

export type PairsErrorBody =
  | PairConflict
  | PairNameTaken
  | PairRejection
  | UnknownExchange
  | PairsFull
  | PairsNotMigrated;

/**
 * Taille maximale d'une paire, en caractères de son JSON, stratégie comprise.
 *
 * La même que celle d'un document de la bibliothèque, puisqu'une paire en
 * porte une copie. Mesuré le 2026-11-27 : une paire HMA 9/21 des deux côtés,
 * avec un latent et deux protections par côté, fait 1 879 caractères.
 */
export const MAX_PAIR_DOCUMENT_CHARS = 32_768;

/**
 * Une borne contre l'emballement, pas une limite du produit : le compte n'en
 * tient aujourd'hui que quelques-unes, et `/internal/users` les rend toutes au
 * bot à chaque synchronisation.
 */
export const MAX_PAIRS_PER_ACCOUNT = 100;

/**
 * Le nom d'une paire est celui du marché chez l'exchange : `BTC`,
 * `xyz:BRENTOIL` (un perp HIP-3), `@107` (un spot). Aucun ne contient
 * d'espace ; le compte n'en vérifie pas l'existence, qui appartient au bot.
 */
export const MAX_PAIR_NAME_LENGTH = 60;

export const PAIR_ID_PATTERN = /^pr_[0-9a-f]{24}$/;

/**
 * La clé d'un exchange dans `tradingSettings` (`hyperliquid`). Le motif
 * interdit aussi `.` et `$`, que Mongo lirait comme un chemin ou un
 * opérateur : le compte écrit `tradingSettings.<exchange>.enabled`.
 */
export const EXCHANGE_KEY_PATTERN = /^[a-z][a-z0-9-]{0,39}$/;

export type PairIssueCode =
  | 'NOT_AN_OBJECT'
  | 'UNKNOWN_FIELD'
  | 'INVALID_EXCHANGE'
  | 'INVALID_EXPECTED_VERSION'
  | 'INVALID_NAME'
  | 'INVALID_RATIO'
  | 'INVALID_ENABLED'
  | 'INVALID_INTERVAL'
  | 'INVALID_STRATEGY'
  | 'INVALID_PROVENANCE'
  | 'DOCUMENT_TOO_LARGE';

export interface PairIssue {
  code: PairIssueCode;
  /** Le champ concerné, chemin compris (`pair.ratio`) ; absent pour la requête entière. */
  field?: string;
  message: string;
}

/**
 * Les champs que le bot lit d'une paire, dans l'ordre où il les a toujours lus.
 *
 * ⚠️ La liste doit couvrir `IExchangePair` entier : un champ ajouté un jour à
 * `IExchangePair` sans l'être ici n'arriverait jamais au bot.
 * `ExchangePairFieldsCoverIExchangePair` fait échouer la compilation dans ce
 * cas, plutôt qu'en production.
 */
const EXCHANGE_PAIR_FIELD_LIST = [
  'name',
  'ratio',
  'enabled',
  'interval',
  'strategy',
] as const satisfies readonly (keyof IExchangePair)[];

type ExchangePairFieldsCoverIExchangePair =
  Exclude<keyof IExchangePair, (typeof EXCHANGE_PAIR_FIELD_LIST)[number]> extends never
    ? true
    : never;
const EXCHANGE_PAIR_FIELDS_COVER: ExchangePairFieldsCoverIExchangePair = true;
void EXCHANGE_PAIR_FIELDS_COVER;

/**
 * Les champs que le bot lit d'une paire : ceux d'`IExchangePair`, et son
 * identité sur le compte. `BotPairFieldsCoverBotPair` fait échouer la
 * compilation si un champ ajouté à `BotPair` manquait ici.
 */
const BOT_PAIR_FIELD_LIST = [
  ...EXCHANGE_PAIR_FIELD_LIST,
  'id',
  'version',
] as const satisfies readonly (keyof BotPair)[];

type BotPairFieldsCoverBotPair =
  Exclude<keyof BotPair, (typeof BOT_PAIR_FIELD_LIST)[number]> extends never ? true : never;
const BOT_PAIR_FIELDS_COVER: BotPairFieldsCoverBotPair = true;
void BOT_PAIR_FIELDS_COVER;

/**
 * Les champs qu'une paire range : ceux du bot, et la provenance.
 *
 * ⚠️ La liste doit couvrir `PairDocument` entier : un champ absent d'ici serait
 * refusé (`UNKNOWN_FIELD`) à chaque écriture. `PairFieldsCoverPairDocument`
 * fait échouer la compilation dans ce cas, plutôt qu'à la première écriture.
 */
const PAIR_FIELD_LIST = [
  ...EXCHANGE_PAIR_FIELD_LIST,
  'provenance',
] as const satisfies readonly (keyof PairDocument)[];

type PairFieldsCoverPairDocument =
  Exclude<keyof PairDocument, (typeof PAIR_FIELD_LIST)[number]> extends never ? true : never;
const PAIR_FIELDS_COVER_PAIR_DOCUMENT: PairFieldsCoverPairDocument = true;
void PAIR_FIELDS_COVER_PAIR_DOCUMENT;

const PROVENANCE_FIELD_LIST = [
  'strategyId',
  'version',
  'name',
] as const satisfies readonly (keyof PairProvenance)[];

const PAIR_FIELDS: ReadonlySet<string> = new Set<string>(PAIR_FIELD_LIST);

const CHART_INTERVALS: ReadonlySet<string> = new Set(Object.keys(chartIntervalMap));

/**
 * Contrôle la **forme** et la **taille** d'une paire, rien de plus. Rend la
 * liste des anomalies, vide si la paire peut être rangée.
 *
 * Un champ inconnu est refusé plutôt qu'ignoré, comme dans la bibliothèque :
 * rangé sans être lu, il vieillirait en silence ; écarté, il disparaîtrait
 * sans que personne l'ait vu.
 *
 * La `strategy` n'est contrôlée que comme objet : son contenu appartient au
 * bot (`validateStrategy`), qui la juge avant qu'on l'attache et à chaque
 * passage.
 *
 * `field` est préfixé par `prefix` (`pair.` dans une requête), pour que
 * l'anomalie nomme le champ tel qu'il a été envoyé.
 */
export function checkPairDocument(raw: unknown, prefix = ''): PairIssue[] {
  if (!isPlainObject(raw)) {
    return [
      {
        code: 'NOT_AN_OBJECT',
        ...fieldOf(prefix),
        message: 'A pair must be a JSON object.',
      },
    ];
  }

  const issues: PairIssue[] = [];

  for (const field of Object.keys(raw)) {
    if (!PAIR_FIELDS.has(field)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field: `${prefix}${field}`,
        message: `Unknown field "${field}": a pair stores only ${[...PAIR_FIELDS].join(', ')}.`,
      });
    }
  }

  const { name, ratio, enabled, interval, strategy, provenance } = raw;

  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    /\s/.test(name) ||
    name.length > MAX_PAIR_NAME_LENGTH
  ) {
    issues.push({
      code: 'INVALID_NAME',
      field: `${prefix}name`,
      message: `The name must be a market name of 1 to ${MAX_PAIR_NAME_LENGTH} characters, without spaces.`,
    });
  }

  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0 || ratio > 100) {
    issues.push({
      code: 'INVALID_RATIO',
      field: `${prefix}ratio`,
      message: 'The ratio must be a number from 0 to 100, a percentage of the capital.',
    });
  }

  if (enabled !== undefined && typeof enabled !== 'boolean') {
    issues.push({
      code: 'INVALID_ENABLED',
      field: `${prefix}enabled`,
      message: 'enabled must be true or false.',
    });
  }

  if (typeof interval !== 'string' || !CHART_INTERVALS.has(interval)) {
    issues.push({
      code: 'INVALID_INTERVAL',
      field: `${prefix}interval`,
      message: `The interval must be one of ${[...CHART_INTERVALS].join(', ')}.`,
    });
  }

  if (strategy !== undefined && !isPlainObject(strategy)) {
    issues.push({
      code: 'INVALID_STRATEGY',
      field: `${prefix}strategy`,
      message: 'The strategy must be a JSON object.',
    });
  }

  if (provenance !== undefined) {
    issues.push(...checkProvenance(provenance, `${prefix}provenance`));
  }

  const size = JSON.stringify(raw).length;
  if (size > MAX_PAIR_DOCUMENT_CHARS) {
    issues.push({
      code: 'DOCUMENT_TOO_LARGE',
      ...fieldOf(prefix),
      message: `The pair is ${size} characters long, above the limit of ${MAX_PAIR_DOCUMENT_CHARS}.`,
    });
  }

  return issues;
}

/** Contrôle le corps de `POST /pairs`. */
export function checkPairCreate(raw: unknown): PairIssue[] {
  if (!isPlainObject(raw)) {
    return [{ code: 'NOT_AN_OBJECT', message: 'The request body must be a JSON object.' }];
  }
  return [
    ...unknownFields(raw, ['exchange', 'pair']),
    ...checkExchangeKey(raw.exchange, 'exchange'),
    ...checkPairDocument(raw.pair, 'pair.'),
  ];
}

/** Contrôle le corps de `PUT /pairs/:id`. */
export function checkPairWrite(raw: unknown): PairIssue[] {
  if (!isPlainObject(raw)) {
    return [{ code: 'NOT_AN_OBJECT', message: 'The request body must be a JSON object.' }];
  }
  return [
    ...unknownFields(raw, ['pair', 'expectedVersion']),
    ...checkExpectedVersion(raw.expectedVersion),
    ...checkPairDocument(raw.pair, 'pair.'),
  ];
}

/**
 * Une version attendue : un entier d'au moins 1, puisqu'une paire rangée a
 * été créée en version 1. Un nombre seulement : la chaîne d'un paramètre de
 * requête (`DELETE /pairs/:id?expectedVersion=3`) se convertit avant, par le
 * serveur, en chiffres seulement.
 */
export function checkExpectedVersion(raw: unknown): PairIssue[] {
  if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 1) return [];
  return [
    {
      code: 'INVALID_EXPECTED_VERSION',
      field: 'expectedVersion',
      message: 'expectedVersion must be the integer version of the pair, 1 or more.',
    },
  ];
}

/** Contrôle une clé d'exchange, venue d'un corps ou d'un chemin. */
export function checkExchangeKey(raw: unknown, field = 'exchange'): PairIssue[] {
  if (typeof raw === 'string' && EXCHANGE_KEY_PATTERN.test(raw)) return [];
  return [
    {
      code: 'INVALID_EXCHANGE',
      field,
      message: 'The exchange must be the key of an exchange of the account, such as "hyperliquid".',
    },
  ];
}

/** Contrôle le corps de `PATCH /exchanges/:exchange`. */
export function checkExchangeSwitch(raw: unknown): PairIssue[] {
  if (!isPlainObject(raw)) {
    return [{ code: 'NOT_AN_OBJECT', message: 'The request body must be a JSON object.' }];
  }
  const issues = unknownFields(raw, ['enabled']);
  if (typeof raw.enabled !== 'boolean') {
    issues.push({
      code: 'INVALID_ENABLED',
      field: 'enabled',
      message: 'enabled must be true or false.',
    });
  }
  return issues;
}

/**
 * Ce que le bot lit d'une paire rangée : `BotPair` — `IExchangePair`, son `id`
 * et sa `version`, rien d'autre. Ni les dates, ni la provenance. Les champs sont
 * recopiés un à un depuis la liste du bot, et non retirés du reste : un champ
 * ajouté un jour à la paire n'arrive pas au bot sans qu'on le décide.
 *
 * Remplace `exchangePairOf` depuis 0.49.0, qui retirait aussi l'`id` et la
 * `version`. L'ancien nom a disparu plutôt que de changer de sens : chaque
 * appel doit choisir ce qu'il sert.
 */
export function botPairOf(record: PairRecord): BotPair {
  return pick(record, BOT_PAIR_FIELD_LIST) as BotPair;
}

/**
 * La paire telle que le compte la range et que l'app la réécrit : `PairDocument`,
 * provenance comprise, sans ce que le serveur seul écrit (`id`, `exchange`,
 * `version`, dates) — que `checkPairDocument` refuserait (`UNKNOWN_FIELD`).
 */
export function storablePairOf(pair: PairDocument): PairDocument {
  return pick(pair, PAIR_FIELD_LIST) as PairDocument;
}

function pick(source: object, fields: readonly string[]): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const field of fields) {
    const value = (source as Record<string, unknown>)[field];
    if (value !== undefined) picked[field] = value;
  }
  return picked;
}

/**
 * Une provenance : ses trois champs, et rien d'autre. Un `id` hors du motif de
 * la bibliothèque, une version qui ne vient pas du compte (0, décimale) ou un
 * nom qu'elle n'accepterait pas désignent un document qui ne peut pas exister.
 */
function checkProvenance(raw: unknown, field: string): PairIssue[] {
  if (!isPlainObject(raw)) {
    return [
      {
        code: 'INVALID_PROVENANCE',
        field,
        message: 'The provenance must be a JSON object: strategyId, version, name.',
      },
    ];
  }

  // Une clé de trop est refusée, comme sur la paire : rangée sans être lue, elle vieillirait en
  // silence sur chaque paire qui la porte.
  const issues: PairIssue[] = Object.keys(raw)
    .filter((key) => !(PROVENANCE_FIELD_LIST as readonly string[]).includes(key))
    .map((key) => ({
      code: 'UNKNOWN_FIELD' as const,
      field: `${field}.${key}`,
      message: `Unknown field "${key}": a provenance holds only ${PROVENANCE_FIELD_LIST.join(', ')}.`,
    }));

  const { strategyId, version, name } = raw;
  if (typeof strategyId !== 'string' || !STRATEGY_ID_PATTERN.test(strategyId)) {
    issues.push({
      code: 'INVALID_PROVENANCE',
      field: `${field}.strategyId`,
      message: 'The provenance strategyId must be the id of a library document.',
    });
  }
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    issues.push({
      code: 'INVALID_PROVENANCE',
      field: `${field}.version`,
      message: 'The provenance version must be the account version of the document, 1 or more.',
    });
  }
  if (
    typeof name !== 'string' ||
    name.trim().length === 0 ||
    name !== name.trim() ||
    name.length > MAX_STRATEGY_NAME_LENGTH
  ) {
    issues.push({
      code: 'INVALID_PROVENANCE',
      field: `${field}.name`,
      message: `The provenance name must be a trimmed, non-empty text of at most ${MAX_STRATEGY_NAME_LENGTH} characters.`,
    });
  }
  return issues;
}

function unknownFields(raw: Record<string, unknown>, known: readonly string[]): PairIssue[] {
  return Object.keys(raw)
    .filter((field) => !known.includes(field))
    .map((field) => ({
      code: 'UNKNOWN_FIELD' as const,
      field,
      message: `Unknown field "${field}": this request takes only ${known.join(', ')}.`,
    }));
}

function fieldOf(prefix: string): { field?: string } {
  const field = prefix.replace(/\.$/, '');
  return field === '' ? {} : { field };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
