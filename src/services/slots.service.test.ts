import { afterEach, beforeEach, expect, test } from 'bun:test'
import { configFixture, createTestDb, seedEdge, seedThought } from '../test/helpers'
import { closeDb, getDb } from '../db'
import { config, type Config } from '../config'
import { getFrontierService } from './frontier.service'
import { getSlots, SLOT_NAMES } from './slots.service'

beforeEach(createTestDb)
afterEach(closeDb)

test('getSlots returns all 4 slot views', () => {
  const slots = getSlots()
  expect(slots).toHaveLength(4)
  expect(slots.map(s => s.name)).toEqual([...SLOT_NAMES])
})

test('getSlots virtual slots have virtual=true', () => {
  const slots = getSlots()
  const pending = slots.find(s => s.name === 'pending_items')
  expect(pending?.virtual).toBeTrue()
  expect(pending?.scope).toBe('global')
})

test('getSlots explicit slots have virtual=false', () => {
  const slots = getSlots()
  const projectCtx = slots.find(s => s.name === 'project_context')
  expect(projectCtx?.virtual).toBeFalse()
})

test('getSlots filters by names', () => {
  const slots = getSlots({ names: ['pending_items', 'active_goals'] })
  expect(slots).toHaveLength(2)
})

test('getSlots treats an unknown name as no slot (persona is not a slot anymore)', () => {
  expect(getSlots({ names: ['persona'] })).toHaveLength(0)
})

test('getSlots architecture_decisions content from primers', () => {
  const id = seedThought({ content: 'use SQLite for local storage' })
  const db = getDb()
  db.prepare('INSERT INTO primers (thought_id, hit_count, created_at) VALUES (?, ?, ?)').run(
    id,
    5,
    new Date().toISOString()
  )
  const slots = getSlots({ names: ['architecture_decisions'] })
  expect(slots[0].content).toContain('use SQLite for local storage')
})

test('getSlots architecture_decisions renders only the topN primers', () => {
  const cfg = configFixture({ primer: { ...config.primer, topN: 2 } })
  const db = getDb()
  const now = new Date().toISOString()
  const top = seedThought({ content: 'top hit decision' })
  const middle = seedThought({ content: 'middle hit decision' })
  const low = seedThought({ content: 'low hit decision' })
  const insert = db.prepare(
    'INSERT INTO primers (thought_id, hit_count, created_at) VALUES (?, ?, ?)'
  )
  insert.run(top, 30, now)
  insert.run(middle, 20, now)
  insert.run(low, 10, now)

  const slots = getSlots({ names: ['architecture_decisions'] }, undefined, cfg)
  const bullets = slots[0].content.split('\n')
  expect(bullets).toHaveLength(2)
  expect(bullets[0]).toBe('- top hit decision')
  expect(bullets[1]).toBe('- middle hit decision')
  expect(slots[0].content).not.toContain('low hit decision')
})

// The whole `primer` section is replaced in the fixture: the loaded config is frozen and shares its
// untouched sections with DEFAULTS, so the case measures the value it declares and nothing else.
test('getSlots architecture_decisions renders ONE bullet when the configured topN is negative', () => {
  const cfg = configFixture({ primer: { ...config.primer, topN: -1 } })
  const db = getDb()
  const now = new Date().toISOString()
  const top = seedThought({ content: 'top hit decision' })
  const middle = seedThought({ content: 'middle hit decision' })
  const low = seedThought({ content: 'low hit decision' })
  const insert = db.prepare(
    'INSERT INTO primers (thought_id, hit_count, created_at) VALUES (?, ?, ?)'
  )
  insert.run(top, 30, now)
  insert.run(middle, 20, now)
  insert.run(low, 10, now)

  const slots = getSlots({ names: ['architecture_decisions'] }, undefined, cfg)
  const bullets = slots[0].content.split('\n')
  expect(bullets).toHaveLength(1)
  expect(bullets[0]).toBe('- top hit decision')
  expect(slots[0].content).not.toContain('middle hit decision')
  expect(slots[0].content).not.toContain('low hit decision')
})

test('getSlots architecture_decisions renders ONE bullet when the configured topN is zero', () => {
  const cfg = configFixture({ primer: { ...config.primer, topN: 0 } })
  const db = getDb()
  const now = new Date().toISOString()
  const top = seedThought({ content: 'top hit decision' })
  const low = seedThought({ content: 'low hit decision' })
  const insert = db.prepare(
    'INSERT INTO primers (thought_id, hit_count, created_at) VALUES (?, ?, ?)'
  )
  insert.run(top, 30, now)
  insert.run(low, 10, now)

  const slots = getSlots({ names: ['architecture_decisions'] }, undefined, cfg)
  // The exact content, not just the bullet count: an EMPTY slot also splits
  // into one element, and "no primer at all" is not the contract.
  expect(slots[0].content).toBe('- top hit decision')
  expect(slots[0].content.split('\n')).toHaveLength(1)
})

test('getSlots architecture_decisions renders the default 3 bullets when the configured topN is not a number', () => {
  const cfg = configFixture({ primer: { ...config.primer, topN: Number.NaN } })
  const db = getDb()
  const now = new Date().toISOString()
  const insert = db.prepare(
    'INSERT INTO primers (thought_id, hit_count, created_at) VALUES (?, ?, ?)'
  )
  for (const [content, hits] of [
    ['one', 50],
    ['two', 40],
    ['three', 30],
    ['four', 20],
    ['five', 10]
  ] as const) {
    insert.run(seedThought({ content }), hits, now)
  }

  const slots = getSlots({ names: ['architecture_decisions'] }, undefined, cfg)
  expect(slots[0].content.split('\n')).toHaveLength(3)
})

test('getSlots pending_items slot is empty when no pending thoughts', () => {
  const slots = getSlots({ names: ['pending_items'] })
  expect(slots).toHaveLength(1)
  expect(slots[0]!.content).toBe('')
})

test('getSlots pending_items slot surfaces due pending thoughts', () => {
  const past = new Date(Date.now() - 86_400_000).toISOString()
  seedThought({ content: 'wake me up', status: 'draft', tags: '["pending"]', surface_after: past })
  const slots = getSlots({ names: ['pending_items'] })
  expect(slots).toHaveLength(1)
  expect(slots[0]!.content).toContain('wake me up')
})

test('getSlots pending_items slot omits not-yet-due pending thoughts', () => {
  const future = new Date(Date.now() + 7 * 86_400_000).toISOString()
  seedThought({ content: 'not yet', status: 'draft', tags: '["pending"]', surface_after: future })
  const slots = getSlots({ names: ['pending_items'] })
  expect(slots).toHaveLength(1)
  expect(slots[0]!.content).toBe('')
})

test('getSlots pending_items slot is virtual', () => {
  const slots = getSlots({ names: ['pending_items'] })
  expect(slots).toHaveLength(1)
  expect(slots[0]!.virtual).toBeTrue()
  expect(slots[0]!.scope).toBe('global')
})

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
