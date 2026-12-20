import type { BotPair } from '../exchange/exchange-pairs.js';
import { PAIR_ID_PATTERN } from '../exchange/exchange-pairs.js';
import type { BotDecision } from './bot-decision.js';
import { ACCOUNT_ID_PATTERN, isMillisecondsTime, isPlainObject } from './contract-checks.js';

/**
 * ============================================================================
 * 📜 L'HISTORIQUE D'UNE PAIRE SUR UNE FENÊTRE : CE QUE NOUS SEULS SAVONS
 *
 * Étape 5a de l'historique des trades (`hyperliquid-mobile/docs/roadmap.md`), depuis 0.57.0. Le bot le lit
 * à `nest-mongo-user` (`GET /internal/pair-history`) pour la revue d'une paire (étape 5b) : rejouer le
 * backtest de la stratégie qui tournait, sur les mêmes bougies, et l'aligner sur les décisions réelles.
 * La doctrine : `nest-trading-bot/CLAUDE.md`, « Le réel vérifie le bot et le backtest ».
 *
 * Trois morceaux, qui n'ont de sens qu'ensemble, et rien de ce qu'Hyperliquid garde (bougies, exécutions,
 * funding), que la revue lit chez lui :
 *
 * - **`versions`** : chaque version de la paire dont la période **croise** la fenêtre, dans l'ordre des
 *   numéros. Une période se lit `[validFrom, validTo)` ; la version courante a `validTo: null`. C'est
 *   elle qui dit quelle stratégie tournait à une bougie où le bot **n'a rien décidé** : une décision
 *   manquée n'a pas de `pairVersion` ;
 * - **`exchangeSwitches`** : l'interrupteur de l'exchange de la paire, qui n'est tradée que si les deux
 *   sont activés. Les changements de la fenêtre, **plus le dernier d'avant `from`**, qui dit l'état au
 *   début de la fenêtre. Sans lui, un exchange coupé se lirait « décisions manquées » ;
 * - **`decisions`** : les décisions dont la bougie de décision tombe dans `[from, to)`, triées par bougie
 *   puis par `sentAt` — la sortie d'un retournement avant son entrée.
 *
 * **Le service n'interprète rien.** Ce qu'il ne sait pas se voit dans les données, et c'est la revue qui
 * le nomme :
 *
 * - l'archive des versions commence au 2026-12-10 (étape 2) : une première version au numéro > 1 dont
 *   `validFrom` dépasse `from` laisse le début de la fenêtre sans stratégie connue ;
 * - une version perdue (son archive a échoué) se voit à un numéro manquant ;
 * - une ligne d'interrupteur perdue se voit quand le `from` d'une ligne n'est pas le `to` de la
 *   précédente ; et aucune ligne du tout ne dit pas depuis quand l'état courant tient ;
 * - que le bot tournait n'est écrit nulle part : une nuit où il était arrêté se lit comme des décisions
 *   absentes.
 *
 * **Des refus, jamais une troncature** : une fenêtre de plus de `MAX_PAIR_HISTORY_WINDOW_MS`, ou de plus de
 * `MAX_PAIR_HISTORY_DECISIONS` décisions, est refusée — une réponse coupée se lirait « le bot n'a rien fait
 * ensuite ». Une paire inconnue du compte, ni courante ni archivée, l'est aussi (`PAIR_NOT_FOUND`), plutôt
 * que de rendre trois listes vides.
 *
 * Tous les instants sont en **millisecondes**, comme les bougies et les décisions.
 * ============================================================================
 */

/** La route interne de `nest-mongo-user` qui rend l'historique d'une paire. */
export const PAIR_HISTORY_ROUTE = '/internal/pair-history';

/** Le scope du jeton de service qui permet de lire cet historique, et rien d'autre. */
export const PAIR_HISTORY_SCOPE = 'history:read';

/**
 * La fenêtre la plus longue : 31 jours, un mois d'activation. La revue ne pourrait guère aller plus
 * loin : Hyperliquid ne rend que 5 000 bougies, soit 52 jours en 15 minutes.
 */
export const MAX_PAIR_HISTORY_WINDOW_MS = 31 * 24 * 3_600_000;

/**
 * Au plus autant de décisions par lecture. Le croisement HMA en 15 minutes en prend une dizaine par jour ;
 * au-delà, la lecture est refusée et demande une fenêtre plus courte. Une décision pèse au plus
 * `MAX_BOT_DECISION_CHARS`.
 */
export const MAX_PAIR_HISTORY_DECISIONS = 1000;

/** La requête : `GET /internal/pair-history?ownerId=…&pairId=…&from=…&to=…`. */
export interface PairHistoryQuery {
  /** Le compte (`_id` de `nest-mongo-user`). */
  ownerId: string;
  /** `PairRecord.id` : `pr_` suivi de 24 chiffres hexadécimaux. */
  pairId: string;
  /** Début de la fenêtre, inclus. */
  from: number;
  /** Fin de la fenêtre, exclue. */
  to: number;
}

/** Ce qui a mis fin à une version : une écriture qui l'a remplacée, ou la suppression de la paire. */
export type PairVersionEnd = 'replaced' | 'deleted';

/**
 * Une version de la paire, telle que le bot la lit (`BotPair`), avec sa période. `validFrom` est le
 * `storedAt` de la version ; `validTo` celui de la suivante, ou l'instant de la suppression.
 */
export type PairHistoryVersion = BotPair & { validFrom: number } & (
    | { validTo: number; endedBy: PairVersionEnd }
    | { validTo: null; endedBy: null }
  );

/** Un changement de l'interrupteur de l'exchange : `from` vaut `null` s'il n'avait jamais été écrit. */
export interface ExchangeSwitchRecord {
  from: boolean | null;
  to: boolean;
  at: number;
}

/** Une décision telle que le service l'a rangée : l'écart de `receivedAt` avec `sentAt` dit un envoi retardé. */
export type StoredBotDecision = BotDecision & { receivedAt: number };

/** La réponse de `GET /internal/pair-history`. */
export interface PairHistory {
  ownerId: string;
  pairId: string;
  /** La clé de l'exchange de la paire (`hyperliquid`), fixée à sa création. */
  exchange: string;
  from: number;
  to: number;
  versions: PairHistoryVersion[];
  exchangeSwitches: ExchangeSwitchRecord[];
  decisions: StoredBotDecision[];
}

/** Les codes d'erreur de la route : une requête fautive (400, avec ses anomalies), trop de décisions, une paire inconnue. */
export type PairHistoryErrorCode =
  | 'INVALID_PAIR_HISTORY_QUERY'
  | 'TOO_MANY_DECISIONS'
  | 'PAIR_NOT_FOUND';

export type PairHistoryIssueCode = 'UNKNOWN_FIELD' | 'INVALID_FIELD' | 'WINDOW_TOO_LONG';

export interface PairHistoryIssue {
  code: PairHistoryIssueCode;
  field?: string;
  message: string;
}

/** Le corps d'un refus : le client lit `code`, jamais le texte ; `issues` accompagne une requête fautive. */
export interface PairHistoryRejection {
  code: PairHistoryErrorCode;
  message: string;
  issues?: PairHistoryIssue[];
}

export type PairHistoryQueryReading =
  | { query: PairHistoryQuery; issues: [] }
  | { query: null; issues: PairHistoryIssue[] };

const QUERY_FIELDS: readonly string[] = ['ownerId', 'pairId', 'from', 'to'];

/** Un instant tel qu'une URL le porte : des chiffres seuls, sans signe ni décimale. */
const TIME_TEXT_PATTERN = /^\d{1,16}$/;

function readTime(value: unknown): number | null {
  const time = typeof value === 'string' && TIME_TEXT_PATTERN.test(value) ? Number(value) : value;
  return isMillisecondsTime(time) ? time : null;
}

/** Signale chaque paramètre hors de `fields` : refusé plutôt qu'ignoré. */
export function reportUnknownFields(
  raw: Record<string, unknown>,
  fields: readonly string[],
  issues: PairHistoryIssue[],
): void {
  for (const field of Object.keys(raw)) {
    if (!fields.includes(field)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `Unknown parameter "${field}": the query holds only ${fields.join(', ')}.`,
      });
    }
  }
}

/**
 * Lit `from` et `to` : en nombres, ou en texte de chiffres tel qu'une URL les porte, `to` après `from`, et
 * au plus `MAX_PAIR_HISTORY_WINDOW_MS` entre les deux. Partagée par l'historique et la revue d'une paire,
 * pour que les deux routes refusent les mêmes fenêtres avec les mêmes anomalies.
 */
export function readTimeWindow(
  raw: Record<string, unknown>,
  issues: PairHistoryIssue[],
): { from: number; to: number } | null {
  const invalid = (field: string) =>
    issues.push({
      code: 'INVALID_FIELD',
      field,
      message: `${field} must be a time in milliseconds, got ${JSON.stringify(raw[field]) ?? 'nothing'}.`,
    });
  const from = readTime(raw.from);
  const to = readTime(raw.to);
  if (from === null) invalid('from');
  if (to === null) invalid('to');
  if (from === null || to === null) return null;

  if (from >= to) {
    issues.push({
      code: 'INVALID_FIELD',
      field: 'to',
      message: `to must come after from, got from ${from} and to ${to}.`,
    });
    return null;
  }
  if (to - from > MAX_PAIR_HISTORY_WINDOW_MS) {
    issues.push({
      code: 'WINDOW_TOO_LONG',
      field: 'to',
      message:
        `The window lasts ${to - from} ms, above the limit of ${MAX_PAIR_HISTORY_WINDOW_MS} ms ` +
        '(31 days): read a shorter one.',
    });
    return null;
  }
  return { from, to };
}

/**
 * Lit et contrôle une requête d'historique. `from` et `to` s'acceptent en nombres, ou en texte de chiffres
 * tel qu'une URL les porte ; tout autre champ est refusé plutôt qu'ignoré. Rend la requête lue, ou la
 * liste des anomalies.
 */
export function readPairHistoryQuery(raw: unknown): PairHistoryQueryReading {
  if (!isPlainObject(raw)) {
    return {
      query: null,
      issues: [{ code: 'INVALID_FIELD', message: 'The query must be an object of parameters.' }],
    };
  }

  const issues: PairHistoryIssue[] = [];
  const invalid = (field: string, expected: string) =>
    issues.push({
      code: 'INVALID_FIELD',
      field,
      message: `${field} must be ${expected}, got ${JSON.stringify(raw[field]) ?? 'nothing'}.`,
    });

  reportUnknownFields(raw, QUERY_FIELDS, issues);

  const { ownerId, pairId } = raw;
  if (typeof ownerId !== 'string' || !ACCOUNT_ID_PATTERN.test(ownerId)) {
    invalid('ownerId', 'an account id of 24 hexadecimal digits');
  }
  if (typeof pairId !== 'string' || !PAIR_ID_PATTERN.test(pairId)) {
    invalid('pairId', '"pr_" and 24 hexadecimal digits');
  }
  const window = readTimeWindow(raw, issues);

  if (
    issues.length > 0 ||
    typeof ownerId !== 'string' ||
    typeof pairId !== 'string' ||
    window === null
  ) {
    return { query: null, issues };
  }
  return { query: { ownerId, pairId, ...window }, issues: [] };
}
