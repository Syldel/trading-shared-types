import type { LogicalOperator, PositionSide } from './strategy-engine.type.js';

/**
 * ============================================================================
 * 🔎 LA TRACE D'UNE RÈGLE : CE QUE CHAQUE CONDITION VALAIT À UNE BOUGIE
 *
 * Étape 3a de l'historique des trades (`hyperliquid-mobile/docs/roadmap.md`, « l'historique et
 * l'explication des trades du bot »), depuis 0.50.0. Pourquoi le bot est entré ou sorti : avec des
 * `OR`, quelle branche était vraie, et avec quelles valeurs.
 *
 * Le moteur du bot s'arrête à la première branche vraie d'un `OR`, et n'écrivait ses valeurs qu'en
 * texte, dans ses journaux. Une trace évalue **toutes** les branches, et range verdicts et valeurs
 * sous une forme que l'app sait lire. Elle ne se calcule qu'au moment d'une entrée ou d'une sortie,
 * jamais à chaque bougie.
 *
 * **La trace suit l'arbre, nœud pour nœud**, sans le recopier : les enfants d'un groupe sont dans
 * l'ordre de ses `conditions`. Chaque nœud dit son `type`, pour qu'une trace lue contre un autre
 * arbre que le sien se voie au lieu d'afficher des valeurs en face des mauvaises conditions.
 *
 * **Trois verdicts**, comme dans le moteur : `'unknown'` veut dire « donnée insuffisante pour
 * trancher » — un historique trop court, un indicateur pas encore amorcé. Ce n'est pas `false`, et
 * ça ne s'affiche pas comme un ✗.
 *
 * **Les valeurs sont celles que la condition a comparées**, au point près, jamais arrondies : la
 * valeur de chaque opérande, à la bougie évaluée. Une expression (`ema(9) − ema(21)`) donne sa valeur
 * calculée, pas celle de chacun de ses termes. `null` quand l'opérande n'a pas de valeur à cet index.
 * ============================================================================
 */

/** Le verdict d'un nœud : `'unknown'` quand les données ne permettent pas de trancher. */
export type RuleVerdict = boolean | 'unknown';

/** Un nœud de la trace, du même type que le nœud de l'arbre qu'il trace. */
export type RuleTraceNode =
  | {
      type: 'logical';
      operator: LogicalOperator;
      verdict: RuleVerdict;
      /** Dans l'ordre des `conditions` du groupe, toutes évaluées. */
      children: RuleTraceNode[];
    }
  | { type: 'not'; verdict: RuleVerdict; child: RuleTraceNode }
  | {
      type: 'comparison';
      verdict: RuleVerdict;
      left: number | null;
      right: number | null;
    }
  | {
      type: 'cross';
      verdict: RuleVerdict;
      /** À la bougie évaluée. */
      left: number | null;
      right: number | null;
      /** À la bougie d'avant : un croisement compare les deux. */
      previousLeft: number | null;
      previousRight: number | null;
    }
  | {
      type: 'trend';
      verdict: RuleVerdict;
      /**
       * La cible au début de la fenêtre (`period` bougies plus tôt) et à la bougie évaluée.
       * ⚠️ Pour `STRICT` et `SOFT`, chaque pas de la fenêtre compte : une tendance fausse peut avoir
       * ses deux bouts dans le bon sens, rompue au milieu.
       */
      from: number | null;
      to: number | null;
    }
  | { type: 'constant'; verdict: RuleVerdict };

/** Une règle de signal, tracée à une bougie. */
export interface RuleTrace {
  /** La règle tracée, dans le vocabulaire des anomalies de validation : `rules.long.entry`. */
  rule: string;
  /** Ouverture (ms) de la bougie évaluée : celle de la décision, pas forcément celle de l'exécution. */
  time: number;
  root: RuleTraceNode;
}

/** Le chemin d'une règle de signal, comme `collectStrategyRulesIssues` l'écrit : `rules.long.entry`. */
export function signalRulePath(side: PositionSide, rule: 'entry' | 'exit'): string {
  return `rules.${side === 'LONG' ? 'long' : 'short'}.${rule}`;
}

/**
 * Les branches vraies d'une règle d'entrée : les enfants vrais de son groupe de tête quand il est un
 * `OR`, par leur place dans ses `conditions`. Plusieurs peuvent l'être à la fois, et toutes sont
 * rendues — Freqtrade met de même bout à bout les étiquettes de tous les signaux vrais (`enter_tag`).
 *
 * `null` quand la tête n'est pas un `OR` : la règle n'a alors qu'une branche, elle-même. Les `OR`
 * plus profonds ne font pas de branches (tranché le 2026-12-10 : un filtre qui contient un `OR`
 * multiplierait les lignes et les bilans) ; ils restent lisibles dans la trace.
 */
export function trueBranchesOf(root: RuleTraceNode): number[] | null {
  if (root.type !== 'logical' || root.operator !== 'OR') return null;
  return root.children.flatMap((child, index) => (child.verdict === true ? [index] : []));
}

/**
 * Les conditions vraies dans `before` qui ne le sont plus dans `after` — fausses, ou devenues
 * indéterminables —, par leur chemin (`rules.long.entry.conditions[1]`).
 *
 * C'est ce qui dit **pourquoi une règle d'entrée a cessé d'être vraie**, la sortie d'une règle sans
 * règle de sortie. Une condition est ce que le builder montre comme un bloc : une comparaison, un
 * croisement, une tendance, une constante, ou un `NOT` entier — l'intérieur d'un `NOT` n'est pas
 * descendu, et les groupes ne se comptent pas eux-mêmes.
 *
 * Lève si les deux traces ne viennent pas du même arbre : les comparer nœud à nœud n'aurait aucun
 * sens, et rendre une liste quand même désignerait des conditions au hasard.
 */
export function ceasedConditions(before: RuleTrace, after: RuleTrace): string[] {
  if (before.rule !== after.rule) {
    throw new Error(`ceasedConditions: ${before.rule} and ${after.rule} are not the same rule.`);
  }
  const ceased: string[] = [];
  collectCeased(before.root, after.root, before.rule, ceased);
  return ceased;
}

function collectCeased(
  before: RuleTraceNode,
  after: RuleTraceNode,
  path: string,
  ceased: string[],
): void {
  if (before.type !== after.type) {
    throw new Error(
      `ceasedConditions: ${path} is a ${before.type} in one trace and a ${after.type} in the other.`,
    );
  }
  if (before.type === 'logical' && after.type === 'logical') {
    if (before.children.length !== after.children.length) {
      throw new Error(
        `ceasedConditions: ${path} has ${before.children.length} conditions in one trace and ` +
          `${after.children.length} in the other.`,
      );
    }
    before.children.forEach((child, index) =>
      collectCeased(child, after.children[index]!, `${path}.conditions[${index}]`, ceased),
    );
    return;
  }
  if (before.verdict === true && after.verdict !== true) ceased.push(path);
}
