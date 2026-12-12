import type { BacktestExitCause } from './backtest-report.js';
import { isPlainObject, isTrimmedText } from './contract-checks.js';
import type { RuleTrace } from './rule-trace.js';
import type { PositionSide } from './strategy-engine.type.js';
import type { TradeExplanationExit } from './trade-explanation.js';

/**
 * ============================================================================
 * 📝 UNE DÉCISION RÉELLE DU BOT, ENREGISTRÉE AU MOMENT OÙ IL AGIT
 *
 * Étape 4a de l'historique des trades (`hyperliquid-mobile/docs/roadmap.md`), depuis 0.54.0.
 * Le bot l'envoie à `nest-mongo-user` (`POST /internal/bot-decisions`), qui la range.
 *
 * **En réel, les raisons se stockent ; en backtest, elles se recalculent.** Hyperliquid ne garde que
 * 5 000 bougies, et un recalcul peut différer (fenêtre de bougies, version du moteur) : la trace d'une
 * décision réelle ne se retrouve plus après coup. D'où une décision par **ordre au marché** que le bot
 * envoie sur un signal — une entrée, une sortie —, avec sa cause et sa trace, telles que le moteur les
 * a lues sur la bougie de la décision. Jamais à chaque passage : seulement quand le bot agit.
 *
 * **Les `oid` relient la décision à ses exécutions** (étape 5). Un ordre « au marché » du bot part en
 * deux tentatives (ALO puis IOC) : il a jusqu'à deux `oid`. Un ordre refusé ou rempli en partie
 * s'enregistre aussi, avec ce qui a été rempli : c'est ce qui mesurera les entrées manquées.
 *
 * **Un ordre au résultat inconnu s'enregistre aussi** (depuis 0.55.0) : le bot l'a envoyé et n'a pas eu de
 * réponse claire. `filledBase` et `fullyFilled` valent alors `null`, ensemble, jamais `0` ni `false` — qui
 * affirmeraient que rien n'a été rempli. Le premier trade réel en a été un, le 2026-12-12 : la machine du bot
 * s'est mise en veille pendant que l'ordre attendait au carnet, il s'est exécuté, et sa raison n'était nulle part.
 * L'étape 5 le rattachera à ses exécutions sans `oid` : même marché, même sens, après `sentAt`, et qu'aucune
 * autre décision ne réclame. S'il reste un doute, elle le dira au lieu de choisir.
 *
 * **Ce qui n'y est pas, par décision du 2026-12-11** : les ordres que le bot pose sans les exécuter —
 * protections et latents —, que l'étape 5 lira chez Hyperliquid (le type de l'ordre exécuté), et les
 * fermetures de secours du service de protection. Voir la roadmap, « 4b ».
 *
 * C'est l'équivalent de ce que Freqtrade range pour chaque ordre et chaque trade (`docs/trade-object.md`,
 * lu en brut le 2026-12-11 : `order_id`, `enter_tag`, `exit_reason`, `strategy`, `timeframe`) — avec
 * les valeurs comparées en plus, que Freqtrade ne garde pas.
 * ============================================================================
 */

/** La route interne de `nest-mongo-user` qui range les décisions. */
export const BOT_DECISIONS_ROUTE = '/internal/bot-decisions';

/** Le scope du jeton de service qui permet d'écrire des décisions, et rien d'autre. */
export const BOT_DECISIONS_SCOPE = 'decisions:write';

/**
 * `bd_` suivi de 24 chiffres hexadécimaux, tiré par le bot quand il crée la décision. C'est la clé qui
 * rend un renvoi sans danger : le bot renvoie ce qui n'a pas été acquitté, et le service ignore un
 * `id` déjà rangé au lieu d'en faire un doublon.
 */
export const BOT_DECISION_ID_PATTERN = /^bd_[0-9a-f]{24}$/;

/** Au plus autant de décisions par envoi : un passage en produit rarement plus d'une par paire. */
export const MAX_BOT_DECISIONS_PER_BATCH = 100;

/**
 * Taille maximale d'une décision, en caractères de son JSON. Une trace pèse de 0,6 à 2,5 Kio (mesuré
 * le 2026-12-10 sur les rapports de backtest) ; une sortie « entrée qui a cessé » en porte deux.
 */
export const MAX_BOT_DECISION_CHARS = 32_768;

/** Une tentative de l'ordre qui a atteint l'exchange, telle qu'il l'a rendue. */
export interface BotDecisionOrder {
  oid: number;
  tif: 'Alo' | 'Ioc' | 'Gtc';
  /** Ce que cette tentative a rempli, en base, décimal exact. */
  filledBase: string;
}

/** Pourquoi le bot est entré : les branches vraies du `OR` de tête, ou une stratégie codée. */
export type BotEntryCause = { kind: 'signal'; branches: number[] | null } | { kind: 'coded' };

/** Les sorties sur signal du backtest (`BacktestExitCause`) : une protection n'est pas une décision ici. */
export type BotSignalExitCause = Exclude<BacktestExitCause, { kind: 'protection' }>;

/** Pourquoi le bot est sorti : sa règle de sortie, son entrée qui a cessé, un retournement, ou du code. */
export type BotExitCause = BotSignalExitCause | { kind: 'coded' };

/** Les traces d'une sortie sur signal, sous la forme de « Why this trade » (`TradeExplanationExit`). */
export type BotSignalExitTrace = Exclude<TradeExplanationExit, { kind: 'protection' }>;

interface BotDecisionBase {
  id: string;
  /** Le compte (`_id` de `nest-mongo-user`). */
  ownerId: string;
  /** La paire et sa version quand le bot a lu la liste (`BotPair`, 0.49.0). */
  pairId: string;
  pairVersion: number;
  coin: string;
  interval: string;
  /** Le côté entré, ou le côté de la position refermée. */
  side: PositionSide;
  /** Ouverture de la bougie close sur laquelle le passage a décidé. */
  decisionCandleTime: number;
  /** L'instant où l'ordre est parti. */
  sentAt: number;
  /**
   * Les tentatives dont l'exchange a rendu l'état, dans l'ordre. Vide si aucune ne l'a atteint — ou si la
   * première est restée sans réponse : c'est `filledBase` qui distingue les deux.
   */
  orders: BotDecisionOrder[];
  /**
   * La version des types partagés du bot (`PACKAGE_VERSION`) : le moteur qui a lu la règle. Le bot n'a
   * pas de version propre à lui, et c'est par ce paquet que la forme d'une trace évolue.
   */
  sharedTypesVersion: string;
}

/** Ce que l'ordre a rempli, lu chez l'exchange — ou **inconnu**, les deux champs à `null`. */
export type BotDecisionResult =
  | {
      /** Le total rempli, en base, décimal exact : `0` pour un ordre refusé. */
      filledBase: string;
      fullyFilled: boolean;
    }
  | { filledBase: null; fullyFilled: null };

/** Une entrée : `trace` est la règle d'entrée à la bougie de la décision, `null` pour du code. */
export type BotEntryDecision = BotDecisionBase &
  BotDecisionResult & {
    action: 'enter';
    cause: BotEntryCause;
    trace: RuleTrace | null;
  };

/** Une sortie : `trace` suit la cause (`exit-rule` ↔ `exit-rule`…), `null` pour du code. */
export type BotExitDecision = BotDecisionBase &
  BotDecisionResult & {
    action: 'exit';
    cause: BotExitCause;
    trace: BotSignalExitTrace | null;
  };

export type BotDecision = BotEntryDecision | BotExitDecision;

/** Le corps de `POST /internal/bot-decisions`. */
export interface BotDecisionBatch {
  decisions: BotDecision[];
}

/** La réponse : combien ont été rangées, et combien l'étaient déjà (un renvoi). */
export interface BotDecisionBatchResult {
  stored: number;
  duplicates: number;
}

export type BotDecisionIssueCode =
  | 'NOT_AN_OBJECT'
  | 'UNKNOWN_FIELD'
  | 'INVALID_FIELD'
  | 'CAUSE_TRACE_MISMATCH'
  | 'TOO_LARGE'
  | 'INVALID_BATCH';

export interface BotDecisionIssue {
  code: BotDecisionIssueCode;
  /** La place de la décision dans l'envoi, pour un lot. */
  index?: number;
  field?: string;
  message: string;
}

const DECISION_FIELDS: ReadonlySet<string> = new Set([
  'id',
  'ownerId',
  'pairId',
  'pairVersion',
  'coin',
  'interval',
  'action',
  'side',
  'decisionCandleTime',
  'sentAt',
  'cause',
  'trace',
  'orders',
  'filledBase',
  'fullyFilled',
  'sharedTypesVersion',
]);

const OWNER_ID_PATTERN = /^[0-9a-f]{24}$/;
const PAIR_ID_PATTERN = /^pr_[0-9a-f]{24}$/;
const DECIMAL_PATTERN = /^\d+(\.\d+)?$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const TIFS: readonly string[] = ['Alo', 'Ioc', 'Gtc'];
const SIGNAL_EXIT_KINDS: readonly string[] = ['exit-rule', 'entry-no-longer-true', 'reversal'];

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

/** Une trace de règle, contrôlée dans sa forme seulement : son contenu vient du moteur du bot. */
const isTrace = (value: unknown): value is RuleTrace =>
  isPlainObject(value) &&
  typeof value.rule === 'string' &&
  value.rule.length > 0 &&
  isTime(value.time) &&
  isPlainObject(value.root);

/**
 * Contrôle la **forme** et la **taille** d'une décision avant de la ranger, et la concordance de sa
 * cause avec sa trace. Rend la liste des anomalies, vide si elle peut l'être.
 *
 * Un champ inconnu est refusé plutôt qu'ignoré, comme dans la bibliothèque : rangé sans être lu, il
 * vieillirait en silence. La trace n'est contrôlée que dans sa forme : son contenu appartient au moteur
 * du bot, qui l'a produite.
 */
export function checkBotDecision(raw: unknown): BotDecisionIssue[] {
  if (!isPlainObject(raw)) {
    return [{ code: 'NOT_AN_OBJECT', message: 'A bot decision must be a JSON object.' }];
  }

  const issues: BotDecisionIssue[] = [];
  const invalid = (field: string, expected: string) =>
    issues.push({
      code: 'INVALID_FIELD',
      field,
      message: `${field} must be ${expected}, got ${JSON.stringify(raw[field]) ?? 'nothing'}.`,
    });

  for (const field of Object.keys(raw)) {
    if (!DECISION_FIELDS.has(field)) {
      issues.push({
        code: 'UNKNOWN_FIELD',
        field,
        message: `Unknown field "${field}": a bot decision holds only ${[...DECISION_FIELDS].join(', ')}.`,
      });
    }
  }

  if (typeof raw.id !== 'string' || !BOT_DECISION_ID_PATTERN.test(raw.id)) {
    invalid('id', '"bd_" and 24 hexadecimal digits');
  }
  if (typeof raw.ownerId !== 'string' || !OWNER_ID_PATTERN.test(raw.ownerId)) {
    invalid('ownerId', 'an account id of 24 hexadecimal digits');
  }
  if (typeof raw.pairId !== 'string' || !PAIR_ID_PATTERN.test(raw.pairId)) {
    invalid('pairId', '"pr_" and 24 hexadecimal digits');
  }
  if (
    typeof raw.pairVersion !== 'number' ||
    !Number.isInteger(raw.pairVersion) ||
    raw.pairVersion < 1
  ) {
    invalid('pairVersion', 'a positive integer');
  }
  if (!isTrimmedText(raw.coin, 64)) invalid('coin', 'a trimmed text of at most 64 characters');
  if (!isTrimmedText(raw.interval, 8))
    invalid('interval', 'a trimmed text of at most 8 characters');
  if (raw.side !== 'LONG' && raw.side !== 'SHORT') invalid('side', 'LONG or SHORT');
  if (!isTime(raw.decisionCandleTime)) invalid('decisionCandleTime', 'a time in milliseconds');
  if (!isTime(raw.sentAt)) invalid('sentAt', 'a time in milliseconds');
  // Un résultat inconnu l'est en entier : un seul `null` sur les deux serait une demi-réponse illisible.
  const unknownResult = raw.filledBase === null && raw.fullyFilled === null;
  if (!unknownResult) {
    if (typeof raw.filledBase !== 'string' || !DECIMAL_PATTERN.test(raw.filledBase)) {
      invalid('filledBase', 'a decimal text, or null together with fullyFilled');
    }
    if (typeof raw.fullyFilled !== 'boolean') {
      invalid('fullyFilled', 'a boolean, or null together with filledBase');
    }
  }
  if (typeof raw.sharedTypesVersion !== 'string' || !VERSION_PATTERN.test(raw.sharedTypesVersion)) {
    invalid('sharedTypesVersion', 'a version such as 0.54.0');
  }

  const orders = raw.orders;
  if (
    !Array.isArray(orders) ||
    orders.length > 2 ||
    !orders.every(
      (order) =>
        isPlainObject(order) &&
        Object.keys(order).length === 3 &&
        typeof order.oid === 'number' &&
        Number.isInteger(order.oid) &&
        order.oid > 0 &&
        typeof order.tif === 'string' &&
        TIFS.includes(order.tif) &&
        typeof order.filledBase === 'string' &&
        DECIMAL_PATTERN.test(order.filledBase),
    )
  ) {
    invalid('orders', 'a list of at most 2 { oid, tif, filledBase }');
  }

  issues.push(...causeAndTraceIssues(raw));

  if (issues.length === 0) {
    const size = JSON.stringify(raw).length;
    if (size > MAX_BOT_DECISION_CHARS) {
      issues.push({
        code: 'TOO_LARGE',
        message: `The decision is ${size} characters long, above the limit of ${MAX_BOT_DECISION_CHARS}.`,
      });
    }
  }
  return issues;
}

/** La cause selon l'action, et la trace qui la porte : une cause `coded` n'a pas de trace, les autres si. */
function causeAndTraceIssues(raw: Record<string, unknown>): BotDecisionIssue[] {
  const { action, cause, trace } = raw;
  const invalidCause = (expected: string): BotDecisionIssue[] => [
    {
      code: 'INVALID_FIELD',
      field: 'cause',
      message: `cause must be ${expected}, got ${JSON.stringify(cause) ?? 'nothing'}.`,
    },
  ];
  const mismatch = (message: string): BotDecisionIssue[] => [
    { code: 'CAUSE_TRACE_MISMATCH', field: 'trace', message },
  ];

  if (action !== 'enter' && action !== 'exit') {
    return [{ code: 'INVALID_FIELD', field: 'action', message: 'action must be enter or exit.' }];
  }
  if (!isPlainObject(cause)) return invalidCause('an object');

  if (cause.kind === 'coded') {
    if (Object.keys(cause).length !== 1) return invalidCause('{ kind: "coded" } and nothing else');
    return trace === null
      ? []
      : mismatch('A decision taken in code has no trace: trace must be null.');
  }

  if (action === 'enter') {
    const { branches } = cause;
    const branchesOk =
      branches === null ||
      (Array.isArray(branches) &&
        branches.length > 0 &&
        branches.every(
          (branch, i) =>
            typeof branch === 'number' &&
            Number.isInteger(branch) &&
            branch >= 0 &&
            (i === 0 || branch > (branches[i - 1] as number)),
        ));
    if (cause.kind !== 'signal' || !branchesOk || Object.keys(cause).length !== 2) {
      return invalidCause(
        '{ kind: "signal", branches } with branches null or strictly increasing indices',
      );
    }
    return isTrace(trace)
      ? []
      : mismatch('An entry on a signal carries the trace of its entry rule, { rule, time, root }.');
  }

  if (typeof cause.kind !== 'string' || !SIGNAL_EXIT_KINDS.includes(cause.kind)) {
    return invalidCause('an exit-rule, entry-no-longer-true, reversal or coded exit cause');
  }
  if (
    !isTime(cause.decidedAt) ||
    !isTime(raw.decisionCandleTime) ||
    cause.decidedAt > raw.decisionCandleTime
  ) {
    return invalidCause('decided at a candle no later than decisionCandleTime');
  }
  if (cause.kind === 'entry-no-longer-true') {
    if (!Array.isArray(cause.ceased) || !cause.ceased.every((path) => typeof path === 'string')) {
      return invalidCause('an entry-no-longer-true cause with the paths that ceased');
    }
  }

  if (!isPlainObject(trace) || trace.kind !== cause.kind) {
    return mismatch(`A ${cause.kind} exit carries a ${cause.kind} trace.`);
  }
  const traced =
    cause.kind === 'exit-rule'
      ? isTrace(trace.rule)
      : cause.kind === 'reversal'
        ? isTrace(trace.opposite)
        : isTrace(trace.before) && isTrace(trace.after);
  return traced ? [] : mismatch(`The ${cause.kind} trace is missing one of its rule traces.`);
}

/**
 * Contrôle un envoi entier : `{ decisions: [...] }`, de 1 à `MAX_BOT_DECISIONS_PER_BATCH` décisions,
 * chacune valide, sans `id` répété. Une seule décision fautive refuse l'envoi : le bot ne range pas une
 * partie de ce qu'il croit avoir envoyé, et son erreur dit laquelle.
 */
export function checkBotDecisionBatch(raw: unknown): BotDecisionIssue[] {
  if (!isPlainObject(raw) || Object.keys(raw).length !== 1 || !Array.isArray(raw.decisions)) {
    return [
      { code: 'INVALID_BATCH', message: 'The body must be { decisions: [...] } and nothing else.' },
    ];
  }
  const { decisions } = raw;
  if (decisions.length === 0 || decisions.length > MAX_BOT_DECISIONS_PER_BATCH) {
    return [
      {
        code: 'INVALID_BATCH',
        message: `A batch holds 1 to ${MAX_BOT_DECISIONS_PER_BATCH} decisions, not ${decisions.length}.`,
      },
    ];
  }

  const issues = decisions.flatMap((decision, index) =>
    checkBotDecision(decision).map((issue) => ({ ...issue, index })),
  );
  const seen = new Set<unknown>();
  decisions.forEach((decision, index) => {
    const id = isPlainObject(decision) ? decision.id : undefined;
    if (typeof id === 'string' && seen.has(id)) {
      issues.push({
        code: 'INVALID_BATCH',
        index,
        field: 'id',
        message: `The decision ${JSON.stringify(id)} appears twice in the batch.`,
      });
    }
    seen.add(id);
  });
  return issues;
}
