// Pin for the #298 cross-language/paraphrase recall probe.
//
// The probe is report-only and only joins the run with the real embedder
// (`eval/index.ts` appends `REAL_ONLY_SCENARIOS` when `mode === 'real'`), so the
// fast gate cannot measure it: a lexical embedder sees no cross-language
// similarity, and the real run is the weekly measurement. What the fast gate
// must pin is the shape the measurement reads (one fact, one decoy, four
// positive queries of which only the English pair hard-asserts the ranking, and
// an off-topic control) and the wiring that keeps it out of `EVAL_SCENARIOS` and
// therefore out of every recorded deterministic baseline.

import { describe, expect, test } from 'bun:test'
import { EVAL_SCENARIOS } from './datasets'
import {
  LANGUAGE_PAIR_DECOY,
  LANGUAGE_PAIR_FACT,
  LANGUAGE_PAIR_SCENARIO,
  REAL_ONLY_SCENARIOS
} from './language-pair'
import { runEval } from './runner'
import type { EvalQuery } from './types'

const ENGLISH_LABELS = ['en-direct', 'en-paraphrase']
const RUSSIAN_LABELS = ['ru-direct', 'ru-paraphrase']
const CONTROL_LABEL = 'unrelated-control'
const CYRILLIC = /[\u0400-\u04FF]/

function queryByLabel(label: string): EvalQuery {
  const query = LANGUAGE_PAIR_SCENARIO.queries.find(candidate => candidate.label === label)
  if (!query) throw new Error(`query "${label}" missing from the language-pair probe`)
  return query
}

describe('language-pair probe shape (#298)', () => {
  test('is a measure-only retrieval-quality scenario', () => {
    expect(LANGUAGE_PAIR_SCENARIO.name).toBe('language-pair')
    expect(LANGUAGE_PAIR_SCENARIO.category).toBe('retrieval-quality')
    // Report-only: its numbers stay out of the aggregates and the baselines.
    expect(LANGUAGE_PAIR_SCENARIO.measureOnly).toBe(true)
    expect(LANGUAGE_PAIR_SCENARIO.outcome).toBeUndefined()
  })

  test('carries exactly one fact and one decoy thought with the declared ids', () => {
    const thoughts = LANGUAGE_PAIR_SCENARIO.thoughts

    expect(thoughts.map(thought => thought.id)).toEqual([LANGUAGE_PAIR_FACT, LANGUAGE_PAIR_DECOY])
    expect(LANGUAGE_PAIR_FACT).toBe('lp-fact')
    expect(LANGUAGE_PAIR_DECOY).toBe('lp-decoy')
    // No shared distractor spread in: a third thought would move the ranking the
    // probe exists to measure.
    expect(thoughts.some(thought => thought.distractor === true)).toBe(false)
    // Two distinct subjects, so a decoy hit cannot be a duplicate of the fact.
    const [fact, decoy] = thoughts
    expect(fact.content.length).toBeGreaterThan(0)
    expect(decoy.content).not.toBe(fact.content)
    expect(decoy.content.toLowerCase()).not.toContain('backed up')
  })

  test('four positive queries target the fact; only the English pair pins the ranking', () => {
    expect(LANGUAGE_PAIR_SCENARIO.queries.map(query => query.label)).toEqual([
      ...ENGLISH_LABELS,
      ...RUSSIAN_LABELS,
      CONTROL_LABEL
    ])

    for (const label of [...ENGLISH_LABELS, ...RUSSIAN_LABELS]) {
      const query = queryByLabel(label)
      expect(query.relevant, label).toEqual([LANGUAGE_PAIR_FACT])
      // The fix under measurement is retrieval, not the gate: no query pins the
      // production relevance threshold or widens its own k.
      expect(query.recencyWeight, label).toBeUndefined()
      expect(query.poolTopK, label).toBeUndefined()
    }

    for (const label of ENGLISH_LABELS) {
      expect(queryByLabel(label).rankBefore, label).toEqual({
        before: LANGUAGE_PAIR_FACT,
        after: LANGUAGE_PAIR_DECOY
      })
      expect(queryByLabel(label).query, label).not.toMatch(CYRILLIC)
    }

    // The Russian arms carry the ground truth for the measurement but no
    // assertion: `eval/isolation.test.ts` runs `--real` against a lexical stub
    // embedder, where cross-language retrieval cannot work.
    for (const label of RUSSIAN_LABELS) {
      expect(queryByLabel(label).rankBefore, label).toBeUndefined()
      expect(queryByLabel(label).query, label).toMatch(CYRILLIC)
    }
  })

  test('the unrelated control declares nothing relevant', () => {
    const control = queryByLabel(CONTROL_LABEL)

    expect(control.relevant).toEqual([])
    expect(control.rankBefore).toBeUndefined()
    expect(control.query).not.toMatch(CYRILLIC)
  })
})

describe('language-pair wiring (#298)', () => {
  test('REAL_ONLY_SCENARIOS carries the probe and EVAL_SCENARIOS does not', () => {
    expect(REAL_ONLY_SCENARIOS).toContain(LANGUAGE_PAIR_SCENARIO)
    const probes = REAL_ONLY_SCENARIOS.filter(scenario => scenario.name === 'language-pair')
    expect(probes).toHaveLength(1)

    expect(EVAL_SCENARIOS.map(scenario => scenario.name)).not.toContain('language-pair')
    expect(EVAL_SCENARIOS).not.toContain(LANGUAGE_PAIR_SCENARIO)
  })

  test('a default runEval({}) reports no language-pair scenario', async () => {
    const result = await runEval({})

    expect(result.mode).toBe('deterministic')
    expect(result.scenarios.map(scenario => scenario.name)).toEqual(
      EVAL_SCENARIOS.map(scenario => scenario.name)
    )
    expect(result.scenarios.map(scenario => scenario.name)).not.toContain('language-pair')
  }, 30_000)
})
