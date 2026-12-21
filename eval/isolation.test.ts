import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The default harness mode must never start the embedder child process. We
// prove it by pointing the client at a stub that writes a sentinel file on
// startup: if the default run created the sentinel, a child was spawned.
const REPO_ROOT = join(import.meta.dir, '..')
const CLI = join(import.meta.dir, 'index.ts')
const STUB_EMBEDDER = join(import.meta.dir, '__fixtures__', 'stub-embedder-384.ts')

function runCli(
  args: string[],
  env: Record<string, string | undefined>
): ReturnType<typeof spawnSync> {
  const merged: Record<string, string> = {}
  for (const [key, value] of Object.entries({ ...process.env, ...env })) {
    if (value !== undefined) merged[key] = value
  }
  return spawnSync('bun', ['run', CLI, ...args], {
    cwd: REPO_ROOT,
    env: merged,
    encoding: 'utf8',
    timeout: 180_000
  })
}

describe('eval harness isolation', () => {
  test('default mode exits 0 without starting the embedder child process', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-isolation-default-'))
    const sentinel = join(dir, 'embedder-spawned')
    const out = join(dir, 'report.json')

    try {
      const res = runCli(['--out', out], {
        SYNAPTOMIND_EMBEDDER_SCRIPT: STUB_EMBEDDER,
        EVAL_STUB_SENTINEL: sentinel
      })

      expect(res.status, `${res.stderr}\n${res.stdout}`).toBe(0)
      expect(existsSync(sentinel)).toBe(false)

      const report = JSON.parse(readFileSync(out, 'utf8')) as { mode: string }
      expect(report.mode).toBe('deterministic')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)

  test('--real mode starts the embedder child process and still runs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-isolation-real-'))
    const sentinel = join(dir, 'embedder-spawned')
    const out = join(dir, 'report.json')

    try {
      const res = runCli(['--real', '--out', out], {
        SYNAPTOMIND_EMBEDDER_SCRIPT: STUB_EMBEDDER,
        EVAL_STUB_SENTINEL: sentinel
      })

      expect(res.status, `${res.stderr}\n${res.stdout}`).toBe(0)
      expect(existsSync(sentinel)).toBe(true)

      const report = JSON.parse(readFileSync(out, 'utf8')) as { mode: string }
      expect(report.mode).toBe('real')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)

  test('--real on a fresh default DB path exits clean and disables the child queue worker (#301)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eval-isolation-issue301-'))
    const dbPath = join(dir, 'default.db')
    const envFile = join(dir, 'stub-env.json')
    const out = join(dir, 'report.json')

    try {
      const res = runCli(['--real', '--out', out], {
        // A checkout that has never run the service: the default DB does not exist.
        SYNAPTOMIND_DB_PATH: dbPath,
        SYNAPTOMIND_EMBEDDER_SCRIPT: STUB_EMBEDDER,
        EVAL_STUB_ENV_FILE: envFile,
        // Pin the clean-checkout case: the runner itself must disable the worker.
        SYNAPTOMIND_EMBEDDER_BATCH_WORKER: undefined
      })
      const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`

      expect(res.status, output).toBe(0)
      expect(existsSync(dbPath)).toBe(false)
      expect(existsSync(envFile)).toBe(true)
      const childEnv = JSON.parse(readFileSync(envFile, 'utf8')) as {
        batchWorker: string | null
      }
      expect(childEnv.batchWorker).toBe('false')
      expect(output).not.toMatch(/no such table: pending_embeddings|Batch failed|Sweep failed/i)

      const report = JSON.parse(readFileSync(out, 'utf8')) as { mode: string }
      expect(report.mode).toBe('real')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})
