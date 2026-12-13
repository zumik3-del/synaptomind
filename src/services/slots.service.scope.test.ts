import { afterEach, beforeEach, expect, test } from 'bun:test'
import { configFixture, createTestDb, seedEdge, seedThought } from '../test/helpers'
import { closeDb, getDb } from '../db'
import { config, type Config } from '../config'
import { getFrontierService } from './frontier.service'
import { getSlots } from './slots.service'

beforeEach(createTestDb)
afterEach(closeDb)

const PROJECT_A = 'proj-a'
const PROJECT_B = 'proj-b'
const CWD_A = '/tmp/sm-a'
const CWD_B = '/tmp/sm-b'
const PAST = new Date(Date.now() - 86_400_000).toISOString()
const FUTURE = new Date(Date.now() + 7 * 86_400_000).toISOString()

function seedProject(id: string, localPath: string, name: string): void {
  getDb()
    .prepare(`INSERT INTO projects (id, name, created_at, local_path) VALUES (?, ?, ?, ?)`)
    .run(id, name, new Date().toISOString(), localPath)
}

function seedProjects(): void {
  seedProject(PROJECT_A, CWD_A, 'Project A')
  seedProject(PROJECT_B, CWD_B, 'Project B')
}

function pendingItems(
  projectId?: string,
  opts: { limit?: number; offset?: number; cfg?: Config } = {}
) {
  const slots = getSlots(
    { projectId, names: ['pending_items'], limit: opts.limit, offset: opts.offset },
    undefined,
    opts.cfg ?? config
  )
  return slots[0]!
}

// #300: a slots call whose cwd resolved project A must not list project B's pending thought.
test('getSlots pending_items scoped to project A is empty when only project B holds a pending thought', () => {
  seedProjects()
  seedThought({ content: 'B pending marker', tags: '["pending"]', project_id: PROJECT_B })

  const slot = pendingItems(PROJECT_A)
  expect(slot.content).toBe('')
  expect(slot.scope).toBe('project')
})

test('getSlots pending_items scoped to project B still reads its own pending thought', () => {
  seedProjects()
  seedThought({ content: 'A pending marker', tags: '["pending"]', project_id: PROJECT_A })
  seedThought({ content: 'B pending marker', tags: '["pending"]', project_id: PROJECT_B })

  const slot = pendingItems(PROJECT_B)
  expect(slot.content).toBe('- B pending marker')
  expect(slot.scope).toBe('project')
})

test('getSlots pending_items without a project spans both projects with scope global', () => {
  seedProjects()
  seedThought({ content: 'A pending marker', tags: '["pending"]', project_id: PROJECT_A })
  seedThought({ content: 'B pending marker', tags: '["pending"]', project_id: PROJECT_B })

  const slot = pendingItems()
  expect(slot.content.split('\n').sort()).toEqual(['- A pending marker', '- B pending marker'])
  expect(slot.scope).toBe('global')
  expect(slot.virtual).toBeTrue()
})

function seedFrontierParityFixture(): void {
  seedProjects()
  const created = (minute: number) => new Date(Date.UTC(2020, 0, 1, 0, minute)).toISOString()
  seedThought({
    content: 'A pending active',
    tags: '["pending"]',
    project_id: PROJECT_A,
    created_at: created(1)
  })
  seedThought({
    content: 'A pending draft',
    status: 'draft',
    tags: '["pending"]',
    project_id: PROJECT_A,
    created_at: created(2)
  })
  seedThought({ content: 'A todo only', tags: '["todo"]', project_id: PROJECT_A })
  seedThought({
    content: 'A deferred pending',
    tags: '["pending"]',
    project_id: PROJECT_A,
    surface_after: FUTURE
  })
  const replaced = seedThought({
    content: 'A replaced pending',
    tags: '["pending"]',
    project_id: PROJECT_A
  })
  const replacer = seedThought({ content: 'A replacer thought', project_id: PROJECT_A })
  seedEdge(replacer, replaced, 'replaces')
  seedThought({
    content: 'A profile pending',
    tags: '["pending"]',
    source: 'profile-summary',
    project_id: PROJECT_A
  })
  seedThought({
    content: 'A archived pending',
    status: 'archived',
    tags: '["pending"]',
    project_id: PROJECT_A
  })
  seedThought({
    content: 'A cluster pending',
    tags: '["pending"]',
    is_cluster: 1,
    project_id: PROJECT_A
  })
  seedThought({
    content: 'B pending in the other project',
    tags: '["pending"]',
    project_id: PROJECT_B
  })
}

test('getSlots pending_items scoped to project A is the frontier pending set for A', () => {
  seedFrontierParityFixture()

  const slot = pendingItems(PROJECT_A)
  const frontierPending = getFrontierService({ project_id: PROJECT_A, k: 50 })
    .items.filter(item => item.reason === 'pending')
    .map(item => `- ${item.content_short}`)

  expect(slot.content.split('\n').sort()).toEqual(frontierPending.sort())
  expect(slot.content.split('\n')).toHaveLength(2)
  for (const excluded of [
    'A todo only',
    'A deferred pending',
    'A replaced pending',
    'A profile pending',
    'A archived pending',
    'A cluster pending',
    'B pending in the other project'
  ]) {
    expect(slot.content).not.toContain(excluded)
  }
})

test('getSlots pending_items scoped to project A keeps the due pending and drops the deferred one', () => {
  seedProjects()
  seedThought({
    content: 'A due pending',
    tags: '["pending"]',
    project_id: PROJECT_A,
    surface_after: PAST
  })
  seedThought({
    content: 'A deferred pending',
    tags: '["pending"]',
    project_id: PROJECT_A,
    surface_after: FUTURE
  })

  expect(pendingItems(PROJECT_A).content).toBe('- A due pending')
  expect(pendingItems().content).toBe('- A due pending')
})

test('getSlots pending_items scopes an is_global pending thought by its own project', () => {
  seedProjects()
  seedThought({
    content: 'B global pending',
    tags: '["pending"]',
    project_id: PROJECT_B,
    is_global: 1
  })

  expect(pendingItems(PROJECT_A).content).toBe('')
  expect(pendingItems(PROJECT_B).content).toBe('- B global pending')
  const unscoped = pendingItems()
  expect(unscoped.content).toBe('- B global pending')
  expect(unscoped.scope).toBe('global')
})

test('getSlots architecture_decisions keeps a foreign primer under a resolved project', () => {
  seedProjects()
  const thoughtA = seedThought({ content: 'A decision', project_id: PROJECT_A })
  const thoughtB = seedThought({ content: 'B decision', project_id: PROJECT_B })
  const insert = getDb().prepare(
    'INSERT INTO primers (thought_id, hit_count, created_at) VALUES (?, ?, ?)'
  )
  const now = new Date().toISOString()
  insert.run(thoughtA, 20, now)
  insert.run(thoughtB, 10, now)

  const slots = getSlots({ projectId: PROJECT_A, names: ['architecture_decisions'] })
  expect(slots[0]!.content).toBe('- A decision\n- B decision')
  expect(slots[0]!.scope).toBe('global')
  expect(slots[0]!.virtual).toBeTrue()
})

test('getSlots pending_items pages the scoped list in creation order without gaps', () => {
  seedProjects()
  const expected = Array.from({ length: 5 }, (_, index) => `- A pending ${index + 1}`)
  for (const [index, bullet] of expected.entries()) {
    seedThought({
      content: bullet.slice(2),
      tags: '["pending"]',
      project_id: PROJECT_A,
      created_at: new Date(Date.UTC(2020, 0, 1, 0, index)).toISOString()
    })
  }
  seedThought({ content: 'B pending marker', tags: '["pending"]', project_id: PROJECT_B })

  const page = (offset: number) => pendingItems(PROJECT_A, { limit: 2, offset }).content
  const pages = [page(0), page(2), page(4)]
  expect(pages.map(content => content.split('\n').length)).toEqual([2, 2, 1])

  const paged = pages.flatMap(content => content.split('\n'))
  expect(paged).toEqual(expected)
  expect(paged).toEqual([...new Set(paged)])
  expect([page(0), page(2), page(4)]).toEqual(pages)
  expect(paged).not.toContain('- B pending marker')
  expect(pendingItems(PROJECT_A).content.split('\n')).toEqual(expected)
})

test('getSlots pending_items truncates the page, not the whole scoped list', () => {
  seedProjects()
  seedThought({ content: 'alpha', tags: '["pending"]', project_id: PROJECT_A })
  seedThought({ content: 'bravo', tags: '["pending"]', project_id: PROJECT_A })

  const wide = configFixture({ slots: { ...config.slots, defaultMaxChars: 8 } })
  const narrow = configFixture({ slots: { ...config.slots, defaultMaxChars: 5 } })

  const widePage = pendingItems(PROJECT_A, { limit: 1, cfg: wide })
  expect(widePage.content).toBe('- alpha')
  expect(widePage.truncated).toBeFalse()
  expect(pendingItems(PROJECT_A, { cfg: wide }).truncated).toBeTrue()

  const narrowPage = pendingItems(PROJECT_A, { limit: 1, cfg: narrow })
  expect(narrowPage.content).toBe('- alp')
  expect(narrowPage.truncated).toBeTrue()
})

// Two real-looking ids whose lexicographic order is the REVERSE of their insertion row order: the
// fixture only exercises the tie-break while the rows come back in the order they were written.
const TIE_A = '0192f0b0-0000-7000-8000-000000000001'
const TIE_B = '0192f0b0-0000-7000-8000-000000000002'

test('getSlots pending_items breaks a created_at tie by id, so a slots_limit walk never repeats a row', () => {
  seedProjects()
  const created = new Date(Date.UTC(2020, 0, 1, 0, 0)).toISOString()
  seedThought({
    id: TIE_B,
    content: 'tie-b pending',
    tags: '["pending"]',
    project_id: PROJECT_A,
    created_at: created,
    surface_after: PAST
  })
  seedThought({
    id: TIE_A,
    content: 'tie-a pending',
    tags: '["pending"]',
    project_id: PROJECT_A,
    created_at: created,
    surface_after: PAST
  })

  expect(pendingItems(PROJECT_A).content).toBe('- tie-a pending\n- tie-b pending')

  const scoped = pendingItems(PROJECT_A).content.split('\n')
  const walked = [0, 1].flatMap(offset =>
    pendingItems(PROJECT_A, { limit: 1, offset }).content.split('\n')
  )
  expect(walked).toEqual(scoped)
  expect(walked).toEqual(['- tie-a pending', '- tie-b pending'])
})
