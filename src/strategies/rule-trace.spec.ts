import { describe, expect, it } from '@jest/globals';
import {
  ceasedConditions,
  signalRulePath,
  trueBranchesOf,
  type RuleTrace,
  type RuleTraceNode,
  type RuleVerdict,
} from './rule-trace.js';

/**
 * Ce qui dit pourquoi le bot est entré ou sorti. Une branche ou une condition mal désignée ferait
 * attribuer un trade à une raison qui ne l'a pas produit — l'erreur que l'étape 3a doit empêcher.
 */
const comparison = (verdict: RuleVerdict): RuleTraceNode => ({
  type: 'comparison',
  verdict,
  left: 1,
  right: 2,
});
const group = (
  operator: 'AND' | 'OR',
  verdict: RuleVerdict,
  ...children: RuleTraceNode[]
): RuleTraceNode => ({ type: 'logical', operator, verdict, children });
const trace = (root: RuleTraceNode, rule = 'rules.long.entry'): RuleTrace => ({
  rule,
  time: 0,
  root,
});

describe('signalRulePath', () => {
  it('writes the path the validation anomalies use', () => {
    expect(signalRulePath('LONG', 'entry')).toBe('rules.long.entry');
    expect(signalRulePath('SHORT', 'exit')).toBe('rules.short.exit');
  });
});

describe('trueBranchesOf', () => {
  it('gives every true child of a top OR, by its place, as Freqtrade keeps every true tag', () => {
    const root = group('OR', true, comparison(true), comparison(false), comparison(true));
    expect(trueBranchesOf(root)).toEqual([0, 2]);
  });

  // Une branche indéterminable n'a pas fait entrer : la compter attribuerait le trade au hasard.
  it('never counts a branch that could not be decided', () => {
    const root = group('OR', true, comparison('unknown'), comparison(true));
    expect(trueBranchesOf(root)).toEqual([1]);
  });

  it('gives null for a rule whose head is an AND: it has one branch, itself', () => {
    expect(trueBranchesOf(group('AND', true, comparison(true)))).toBeNull();
  });

  it('gives null for a rule whose head is a single condition', () => {
    expect(trueBranchesOf(comparison(true))).toBeNull();
  });

  // Tranché le 2026-12-10 : seul le OR de tête fait des branches.
  it('makes no branch of an OR deeper than the head', () => {
    const root = group('AND', true, group('OR', true, comparison(true), comparison(false)));
    expect(trueBranchesOf(root)).toBeNull();
  });
});

describe('ceasedConditions', () => {
  it('names the conditions that held and no longer do, by their path', () => {
    const before = trace(group('AND', true, comparison(true), comparison(true), comparison(true)));
    const after = trace(group('AND', false, comparison(true), comparison(false), comparison(true)));

    expect(ceasedConditions(before, after)).toEqual(['rules.long.entry.conditions[1]']);
  });

  // Une donnée devenue manquante a aussi fait cesser la règle : le moteur la lit comme fausse.
  it('names a condition that became undecidable', () => {
    const before = trace(group('AND', true, comparison(true)));
    const after = trace(group('AND', 'unknown', comparison('unknown')));

    expect(ceasedConditions(before, after)).toEqual(['rules.long.entry.conditions[0]']);
  });

  it('never names a condition that was not true before', () => {
    const before = trace(group('OR', true, comparison(false), comparison(true)));
    const after = trace(group('OR', false, comparison(false), comparison(false)));

    expect(ceasedConditions(before, after)).toEqual(['rules.long.entry.conditions[1]']);
  });

  it('follows nested groups down to their conditions', () => {
    const before = trace(
      group('AND', true, group('OR', true, comparison(false), comparison(true))),
    );
    const after = trace(
      group('AND', false, group('OR', false, comparison(false), comparison(false))),
    );

    expect(ceasedConditions(before, after)).toEqual([
      'rules.long.entry.conditions[0].conditions[1]',
    ]);
  });

  // Un NOT est un bloc du builder : c'est lui qui a cessé, pas la condition qu'il inverse, qui
  // est devenue vraie.
  it('names a NOT as one condition, without going inside it', () => {
    const not = (verdict: RuleVerdict, inner: RuleVerdict): RuleTraceNode => ({
      type: 'not',
      verdict,
      child: comparison(inner),
    });
    const before = trace(group('AND', true, not(true, false)));
    const after = trace(group('AND', false, not(false, true)));

    expect(ceasedConditions(before, after)).toEqual(['rules.long.entry.conditions[0]']);
  });

  it('names the head itself when the rule is a single condition', () => {
    expect(ceasedConditions(trace(comparison(true)), trace(comparison(false)))).toEqual([
      'rules.long.entry',
    ]);
  });

  it.each<[string, RuleTrace, RuleTrace, string]>([
    [
      'two different rules',
      trace(comparison(true)),
      trace(comparison(false), 'rules.long.exit'),
      'are not the same rule',
    ],
    [
      'nodes of different types',
      trace(group('AND', true, comparison(true))),
      trace(group('AND', false, { type: 'constant', verdict: false })),
      'conditions[0] is a comparison in one trace and a constant in the other',
    ],
    [
      'groups of different sizes',
      trace(group('AND', true, comparison(true))),
      trace(group('AND', false, comparison(false), comparison(false))),
      'has 1 conditions in one trace and 2 in the other',
    ],
  ])('refuses to compare %s', (_label, before, after, message) => {
    expect(() => ceasedConditions(before, after)).toThrow(message);
  });
});
