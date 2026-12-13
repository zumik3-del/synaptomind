// Cross-language/paraphrase recall probe for issue #298.
//
// The production relevance gate (`DEFAULT_MIN_RELEVANCE = 0.4`, which the
// calibrated scale puts at a raw cosine of 0.84) drops correct, top-ranked
// vector-only hits when the query and the stored fact are phrased in different
// words. Measured on dev e13d9150 with the real e5-small q8 model: the Russian
// query "расписание резервного копирования базы" retrieves the English fact
// "The production database is backed up nightly at midnight." at rank 1 with
// cosine 0.7758 and no BM25 anchor — correct, but below the 0.84 gate — while the
// unrelated control scores 0.7336.
//
// The probe is report-only (`measureOnly`): its numbers never enter the
// aggregates or `eval/thresholds.json`, and no production default moves. It runs
// in `--real` only (`eval/index.ts` appends `REAL_ONLY_SCENARIOS` when
// `mode === 'real'`); the deterministic feature-hashing embedder is lexical, so a
// cross-language measurement there would be meaningless.
//
// The two Russian queries carry `relevant` but no assertion: `eval/isolation.test.ts`
// runs `--real` against `eval/__fixtures__/stub-embedder-384.ts` (the same lexical
// feature-hashing embedder), where cross-language retrieval cannot work, so
// asserting it would break that test. Only the English queries hard-assert that
// the fact ranks before the decoy, and those must hold there through the BM25 leg.

import type { EvalQuery, EvalScenario, EvalThought } from './types'

export const LANGUAGE_PAIR_FACT = 'lp-fact'
export const LANGUAGE_PAIR_DECOY = 'lp-decoy'

const THOUGHTS: EvalThought[] = [
  {
    id: LANGUAGE_PAIR_FACT,
    content: 'The production database is backed up nightly at midnight.'
  },
  {
    // Plausible production-housekeeping fact with a deliberately different
    // subject, so an English query can rank it second without confusing the two.
    id: LANGUAGE_PAIR_DECOY,
    content: 'The production application cache is refreshed every Tuesday at noon.'
  }
]

const QUERIES: EvalQuery[] = [
  {
    query: 'production database backup schedule',
    relevant: [LANGUAGE_PAIR_FACT],
    label: 'en-direct',
    rankBefore: { before: LANGUAGE_PAIR_FACT, after: LANGUAGE_PAIR_DECOY }
  },
  {
    query: 'when does the nightly database backup run',
    relevant: [LANGUAGE_PAIR_FACT],
    label: 'en-paraphrase',
    rankBefore: { before: LANGUAGE_PAIR_FACT, after: LANGUAGE_PAIR_DECOY }
  },
  {
    // The reproduction from #298: semantically the same request, no shared tokens.
    query: 'расписание резервного копирования базы данных',
    relevant: [LANGUAGE_PAIR_FACT],
    label: 'ru-direct'
  },
  {
    query: 'когда создаётся ночная резервная копия базы данных',
    relevant: [LANGUAGE_PAIR_FACT],
    label: 'ru-paraphrase'
  },
  {
    // No shared tokens or subject with either thought: the gated pass should
    // return nothing, so a hit here would mean the gate itself is too weak.
    query: 'sunrise tide chart for the harbour',
    relevant: [],
    label: 'unrelated-control'
  }
]

export const LANGUAGE_PAIR_SCENARIO: EvalScenario = {
  name: 'language-pair',
  category: 'retrieval-quality',
  description:
    'A cross-language or paraphrased query that names the same fact in different words must still retrieve it; the production relevance gate (raw cosine 0.84) can drop such a correct vector-only hit. Report-only (#298).',
  measureOnly: true,
  thoughts: THOUGHTS,
  queries: QUERIES
}

/**
 * Scenarios that only carry signal with the production embedder. `eval/index.ts`
 * appends them to the run when `mode === 'real'`; the deterministic path never
 * sees them.
 */
export const REAL_ONLY_SCENARIOS: EvalScenario[] = [LANGUAGE_PAIR_SCENARIO]
