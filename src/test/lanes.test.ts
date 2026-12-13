import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import {
  allTestFiles,
  INTEGRATION_TESTS,
  laneOf,
  parseTestSummary,
  REPO_ROOT,
  splitIntoShards,
  testFiles,
  weightOf
} from './lanes'

const SPAWNS_PROCESS = /Bun\.spawn\(|spawnSync\(|spawn\(|execFileSync\(/
const ENTRYPOINT = /index\.ts/
const BINDS_LISTENER = /Bun\.serve\(|createServer\(|\.listen\(/

describe('test lanes', () => {
  test('every listed integration file still exists', () => {
    const known = new Set(allTestFiles())
    const missing = INTEGRATION_TESTS.filter(file => !known.has(file))

    expect(missing).toEqual([])
  })

  test('the list has no duplicates', () => {
    expect(new Set(INTEGRATION_TESTS).size).toBe(INTEGRATION_TESTS.length)
  })

  test('a test file that boots the entry point or binds a listener is in the slow lane', async () => {
    const candidates = allTestFiles().filter(file => laneOf(file) !== 'integration')
    const sources = await Promise.all(
      candidates.map(async file => ({ file, source: await Bun.file(join(REPO_ROOT, file)).text() }))
    )
    const offenders = sources
      .filter(
        ({ source }) =>
          (SPAWNS_PROCESS.test(source) && ENTRYPOINT.test(source)) || BINDS_LISTENER.test(source)
      )
      .map(({ file }) => file)

    expect(offenders).toEqual([])
  })

  test('the lanes partition the suite: every file is in exactly one of them', () => {
    const all = allTestFiles()
    const unit = testFiles('unit')
    const integration = testFiles('integration')

    expect(unit.filter(file => integration.includes(file))).toEqual([])
    expect(unit.length + integration.length).toBe(all.length)
    expect([...unit, ...integration].sort()).toEqual(all)
    expect(laneOf('src/db/thoughts.test.ts')).toBe('unit')
  })

  test('shard splitting covers every file exactly once and respects the shard count', () => {
    const files = allTestFiles()
    for (const shards of [1, 2, 3, 4, 8]) {
      const split = splitIntoShards(files, shards)
      const covered = split.flat().sort()

      expect(split.length).toBeLessThanOrEqual(shards)
      expect(covered).toEqual([...files].sort())
    }
  })

  test('the heaviest files land in different shards', () => {
    const files = allTestFiles()
    const heaviest = files
      .filter(file => weightOf(file) > 1)
      .sort((a, b) => weightOf(b) - weightOf(a))
    const shards = splitIntoShards(files, 4)
    const placement = heaviest.map(file => shards.findIndex(shard => shard.includes(file)))

    expect(placement.every(index => index >= 0)).toBe(true)
    expect(placement[0]).not.toBe(placement[1])
  })
})

/** The recorded #297 title: it embeds "2178 fail" in a `(pass)` line. */
const FAIL_COUNT_TITLE =
  '(pass) threshold 0 disables the gate (the pre-#2178 fail-open set) [1.2ms]'

describe('parseTestSummary', () => {
  test('a passing title that mentions a fail count does not reach the summary (#297)', () => {
    const output = [FAIL_COUNT_TITLE, ' 2457 pass', ' 1 skip', ' 0 fail'].join('\n')

    expect(parseTestSummary(output)).toEqual({ pass: 2457, fail: 0, skip: 1 })
  })

  test('a real failing summary is still counted', () => {
    const output = ['(fail) broken test [0.3ms]', ' 0 pass', ' 1 fail'].join('\n')

    expect(parseTestSummary(output)).toEqual({ pass: 0, fail: 1, skip: 0 })
  })

  test("an earlier summary-like line printed by a test loses to bun's summary block", () => {
    const output = [
      '(pass) prints a count [0.1ms]',
      '3 pass',
      'Ran 2458 tests across 30 files. [2.4s]',
      ' 2457 pass',
      ' 0 fail'
    ].join('\n')

    expect(parseTestSummary(output)).toEqual({ pass: 2457, fail: 0, skip: 0 })
  })

  test('indented summary lines are accepted and the skip count is honoured', () => {
    const output = ['\t12 pass', '   3 skip', '\t0 fail'].join('\n')

    expect(parseTestSummary(output)).toEqual({ pass: 12, fail: 0, skip: 3 })
  })

  test('CRLF-terminated summary lines parse like LF ones', () => {
    const output = [FAIL_COUNT_TITLE, ' 11 pass', ' 2 skip', ' 3 fail'].join('\r\n')

    expect(parseTestSummary(output)).toEqual({ pass: 11, fail: 3, skip: 2 })
  })

  test('a shard that printed no summary block parses to zeros', () => {
    const output = ['(fail) bailed out [0.2ms]', 'error: Test failed'].join('\n')

    expect(parseTestSummary(output)).toEqual({ pass: 0, fail: 0, skip: 0 })
  })
})
