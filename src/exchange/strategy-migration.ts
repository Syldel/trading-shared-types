import type {
  ExitBehavior,
  IExchangePair,
  IExchangeStrategy,
  LatentOrderEntry,
  ProtectiveOrderEntry,
  StrategySide,
  StrategySideKey,
} from './exchange-config.interface.js';
import {
  DEFAULT_EXIT_BEHAVIOR,
  RULES_STRATEGY_SHORTNAME,
  STRATEGY_SIDE_KEYS,
} from './exchange-config.interface.js';
import type { SideRules } from '../strategies/strategy-engine.type.js';

/**
 * ============================================================================
 * 🔁 DE L'ANCIENNE FORME À LA FORME PAR CÔTÉ (0.36.0)
 *
 * Avant 0.36.0, une stratégie portait `rules`, `latent` et `protective` à plat,
 * et `exitBehavior` vivait sur la paire. La validation refuse désormais cette
 * forme (`LEGACY_STRATEGY_SHAPE`) ; cette fonction la traduit, et **dit tout ce
 * qu'elle a fait** : une migration qui changerait une configuration de trading
 * sans le dire serait une défaillance muette.
 *
 * Ce qu'elle préserve, et ce qu'elle choisit :
 *
 * - les règles d'un côté deviennent ses `signals`, **activés** : c'est ce que
 *   le bot exécutait ;
 * - chaque entrée latente rejoint le côté de son `side`, qui disparaît ;
 * - les protections sont **recopiées dans les deux côtés**, à l'identique, parce
 *   qu'elles s'appliquaient à toute position, quel que soit son côté. Une ancre
 *   directionnelle (`bb.lower`) n'a de sens que d'un côté : la migration ne le
 *   devine pas, elle le signale ;
 * - une entrée latente reçoit le drapeau qui reproduit ce que le bot faisait :
 *   il ne la posait que si le groupe **et** l'entrée portaient `enabled: true`,
 *   alors qu'un drapeau absent vaut désormais actif ;
 * - un groupe de protections désactivé (`protective.enabled: false`) désactive
 *   chacune de ses entrées. ⚠️ Le bot ignorait ce drapeau : ces protections
 *   étaient posées quand même, et ne le seront plus une fois le drapeau
 *   respecté. C'est l'intention écrite qui est gardée, et c'est dit ;
 * - `exitBehavior` passe dans la stratégie ; absent, le défaut du bot
 *   (`STRATEGY_SIGNAL`) est écrit explicitement ;
 * - un côté **sans règles** ne fait plus sortir sa position : avant, l'absence
 *   de signal actif la fermait au passage suivant. La configuration ne change
 *   pas, ce que le bot en fait change : c'est dit.
 *
 * Pure, sans effet : l'appelant écrit le résultat là où vit la paire, après
 * l'avoir montré. Voir `hyperliquid-mobile/docs/strategies/strategy-model.md`.
 * ============================================================================
 */

/** Une entrée latente telle qu'elle était écrite avant 0.36.0. */
export interface LegacyLatentOrderEntry extends LatentOrderEntry {
  side: 'LONG' | 'SHORT';
}

/** Une stratégie telle qu'elle était écrite avant 0.36.0. */
export interface LegacyExchangeStrategy {
  name: string;
  shortname: string;
  description?: string;
  settings?: IExchangeStrategy['settings'];
  rules?: { long?: SideRules; short?: SideRules };
  latent?: { enabled?: boolean; entries: LegacyLatentOrderEntry[] };
  protective?: { enabled?: boolean; entries: ProtectiveOrderEntry[] };
}

/** Une paire telle qu'elle était écrite avant 0.36.0. */
export interface LegacyExchangePair {
  name: string;
  ratio: number;
  enabled?: boolean;
  interval: IExchangePair['interval'];
  strategy?: LegacyExchangeStrategy;
  exitBehavior?: ExitBehavior;
}

/** Ce que la migration a rendu, et chacun de ses choix, en phrases lisibles. */
export interface LegacyPairMigration {
  pair: IExchangePair;
  /** Vide si la paire était déjà à la forme actuelle. */
  changes: string[];
}

const LEGACY_STRATEGY_FIELDS = ['rules', 'latent', 'protective'] as const;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/**
 * Les marques de l'ancienne forme que porte une paire, nommées comme la
 * validation les rapporte (`strategy.rules`, `pair.exitBehavior`…). Vide pour
 * une paire à la forme actuelle. Seule source de la détection : la validation
 * et la migration la partagent, pour ne jamais diverger sur ce qui est « ancien ».
 */
export function legacyShapeMarks(pair: unknown): string[] {
  const record = asRecord(pair);
  const strategy = asRecord(record?.strategy);
  const marks: string[] = LEGACY_STRATEGY_FIELDS.filter(
    (field) => strategy !== null && field in strategy,
  ).map((field) => `strategy.${field}`);
  if (record && 'exitBehavior' in record) marks.push('pair.exitBehavior');
  return marks;
}

/** Vrai si la paire porte au moins une marque de l'ancienne forme. */
export function isLegacyPair(pair: unknown): boolean {
  return legacyShapeMarks(pair).length > 0;
}

const SIDE_OF: Record<string, StrategySideKey> = { LONG: 'long', SHORT: 'short' };

/**
 * Une copie indépendante : les deux côtés reçoivent les mêmes protections, et
 * modifier l'une ne doit pas modifier l'autre.
 */
function cloneEntry<T>(entry: T): T {
  return structuredClone(entry);
}

/**
 * Traduit une paire de l'ancienne forme vers la forme par côté.
 *
 * Une paire déjà à la forme actuelle est rendue telle quelle, sans changement :
 * la fonction est idempotente, donc sûre à appeler sur tout ce qu'on lit.
 */
export function migrateLegacyPair(pair: LegacyExchangePair | IExchangePair): LegacyPairMigration {
  if (!isLegacyPair(pair)) return { pair: pair as IExchangePair, changes: [] };

  const legacy = pair as LegacyExchangePair;
  const changes: string[] = [];
  const { exitBehavior: pairExitBehavior, strategy: legacyStrategy, ...pairRest } = legacy;

  if (!legacyStrategy) {
    if (pairExitBehavior !== undefined) {
      changes.push(
        `exitBehavior "${pairExitBehavior}" was removed from the pair: it now belongs to a ` +
          `strategy, and this pair has none.`,
      );
    }
    return { pair: { ...pairRest }, changes };
  }

  const { rules, latent, protective, ...strategyRest } = legacyStrategy;
  const sides: Record<StrategySideKey, StrategySide> = { long: {}, short: {} };

  let exitBehavior: ExitBehavior;
  if (pairExitBehavior !== undefined) {
    exitBehavior = pairExitBehavior;
    changes.push(`exitBehavior "${pairExitBehavior}" moved from the pair to the strategy.`);
  } else {
    exitBehavior = DEFAULT_EXIT_BEHAVIOR;
    changes.push(
      `exitBehavior was not set: "${DEFAULT_EXIT_BEHAVIOR}", the bot's default, is now written ` +
        `explicitly on the strategy.`,
    );
  }

  for (const key of STRATEGY_SIDE_KEYS) {
    const sideRules = rules?.[key];
    if (!sideRules) continue;
    sides[key].signals = sideRules.exit
      ? { enabled: true, entry: sideRules.entry, exit: sideRules.exit }
      : { enabled: true, entry: sideRules.entry };
    changes.push(`${key} rules became ${key}.signals, enabled.`);
  }

  // Un côté sans règles, sur une stratégie à règles : avant 0.36.0, aucun
  // signal de ce côté n'était jamais actif, et `!shouldBeActive` faisait
  // **sortir** au passage suivant toute position de ce côté — ouverte à la
  // main ou par un latent. Un côté sans `signals` ne décide plus : la position
  // reste ouverte. C'est le sens voulu, mais c'est un changement de ce que le
  // bot fait d'une configuration inchangée : il se dit.
  if (legacyStrategy.shortname === RULES_STRATEGY_SHORTNAME) {
    for (const key of STRATEGY_SIDE_KEYS) {
      if (rules?.[key]) continue;
      changes.push(
        `${key} has no rules: a ${key} position (opened by hand or by a latent order) used to be ` +
          `closed at the next pass, as no ${key} signal was ever active. It now stays open, ` +
          `left to its ${key} protections or to an entry signal of the other side.`,
      );
    }
  }

  if (latent) {
    // Le bot ne posait une entrée latente que si le groupe **et** l'entrée
    // portaient `enabled: true` (`HlProtectionService`, branche « à plat ») :
    // un drapeau absent valait inactif. La forme actuelle lit l'inverse — absent
    // vaut actif, comme pour une protection. Recopier l'entrée telle quelle
    // réveillerait donc des latents que le bot ne posait pas : chaque entrée
    // reçoit le drapeau qui reproduit ce qu'il faisait réellement.
    let silenced = 0;
    (latent.entries ?? []).forEach((entry, index) => {
      const { side, ...rest } = entry;
      const key = SIDE_OF[side];
      if (!key) {
        changes.push(
          `Latent entry #${index + 1} names no valid side ("${String(side)}"): it was NOT ` +
            `migrated. Recreate it under the side it belongs to.`,
        );
        return;
      }
      const wasPlaced = latent.enabled === true && rest.enabled === true;
      if (!wasPlaced) silenced++;
      const migrated: LatentOrderEntry = { ...rest, enabled: wasPlaced };
      (sides[key].latent ??= []).push(cloneEntry(migrated));
    });
    const count = latent.entries?.length ?? 0;
    if (count > 0) {
      changes.push(
        `${count} latent entr${count === 1 ? 'y' : 'ies'} moved to the side each named.`,
      );
    }
    if (silenced > 0) {
      changes.push(
        `${silenced} latent entr${silenced === 1 ? 'y is' : 'ies are'} now explicitly disabled: ` +
          `the bot only placed a latent entry when both its group and the entry said ` +
          `enabled: true, and an absent flag now means enabled.`,
      );
    }
  }

  if (protective) {
    const groupDisabled = protective.enabled === false;
    const entries = protective.entries ?? [];
    for (const key of STRATEGY_SIDE_KEYS) {
      for (const entry of entries) {
        const migrated: ProtectiveOrderEntry = groupDisabled ? { ...entry, enabled: false } : entry;
        (sides[key].protective ??= []).push(cloneEntry(migrated));
      }
    }
    if (entries.length > 0) {
      changes.push(
        `${entries.length} protection${entries.length === 1 ? ' was' : 's were'} copied to both ` +
          `sides, as they applied to any position. An anchor that only makes sense for one side ` +
          `(bb.lower for a long stop, say) should be removed from the other.`,
      );
    }
    if (groupDisabled && entries.length > 0) {
      changes.push(
        'The protective group was disabled: each protection is now disabled instead. The bot ' +
          'ignored that flag until now, so these protections were placed anyway; they no longer ' +
          'will be once the bot honours it.',
      );
    }
  }

  const strategy: IExchangeStrategy = { ...strategyRest, exitBehavior };
  for (const key of STRATEGY_SIDE_KEYS) {
    const side = sides[key];
    if (side.signals || side.latent || side.protective) strategy[key] = side;
  }

  return { pair: { ...pairRest, strategy }, changes };
}
