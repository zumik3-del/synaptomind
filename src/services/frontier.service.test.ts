import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createTestDb, seedEdge, seedThought } from '../test/helpers'
import { closeDb, getDb } from '../db'
import { getFrontierService, listPendingCandidates } from './frontier.service'
import { getSlots } from './slots.service'

beforeEach(createTestDb)
afterEach(closeDb)

const FUTURE = '2099-01-01T00:00:00.000Z'

function tagThought(id: string, tag: string): void {
  const db = getDb()
  let tagRow = db.prepare('SELECT id FROM tags WHERE name = ?').get(tag) as
    | { id: string }
    | undefined
  if (!tagRow) {
    const tagId = Bun.randomUUIDv7()
    db.prepare('INSERT INTO tags (id, name, created_at) VALUES (?, ?, ?)').run(
      tagId,
      tag,
      new Date().toISOString()
    )
    tagRow = { id: tagId }
  }
  db.prepare('INSERT OR IGNORE INTO thought_tags (thought_id, tag_id) VALUES (?, ?)').run(
    id,
    tagRow.id
  )
}

test('getFrontierService returns empty when no candidates', () => {
  const result = getFrontierService()
  expect(result.items).toEqual([])
})

test('getFrontierService includes directive-tagged thoughts', () => {
  const id = seedThought({ content: 'do this thing' })
  tagThought(id, 'directive')
  const result = getFrontierService()
  expect(result.items).toHaveLength(1)
  expect(result.items[0].thought_id).toBe(id)
  expect(result.items[0].reason).toBe('directive')
})

test('getFrontierService includes todo-tagged thoughts', () => {
  const id = seedThought({ content: 'todo item' })
  tagThought(id, 'todo')
  const result = getFrontierService()
  expect(result.items).toHaveLength(1)
})

test('getFrontierService excludes clusters', () => {
  const id = seedThought({ content: 'cluster', is_cluster: 1 })
  tagThought(id, 'directive')
  const result = getFrontierService()
  expect(result.items).toHaveLength(0)
})

test('getFrontierService excludes profile-summary source', () => {
  const id = seedThought({ content: 'profile', source: 'profile-summary' })
  tagThought(id, 'directive')
  const result = getFrontierService()
  expect(result.items).toHaveLength(0)
})

test('getFrontierService excludes replaced thoughts', () => {
  const a = seedThought({ content: 'old' })
  const b = seedThought({ content: 'new' })
  tagThought(a, 'directive')
  tagThought(b, 'directive')
  const db = getDb()
  db.prepare(
    "INSERT INTO edges (id, source_id, target_id, type, created_at) VALUES (?, ?, ?, 'replaces', ?)"
  ).run('e1', b, a, new Date().toISOString())
  const result = getFrontierService()
  expect(result.items.find(i => i.thought_id === a)).toBeUndefined()
  expect(result.items.find(i => i.thought_id === b)).toBeDefined()
})

test('getFrontierService respects k limit', () => {
  for (let i = 0; i < 5; i++) {
    const id = seedThought({ content: `thought ${i}` })
    tagThought(id, 'directive')
  }
  const result = getFrontierService({ k: 2 })
  expect(result.items).toHaveLength(2)
})

test('getFrontierService applies default and lower and upper k bounds', () => {
  for (let i = 0; i < 55; i++) tagThought(seedThought({ content: `bound ${i}` }), 'directive')
  expect(getFrontierService().items).toHaveLength(10)
  expect(getFrontierService({ k: 0 }).items).toHaveLength(1)
  expect(getFrontierService({ k: 100 }).items).toHaveLength(50)
})

test('getFrontierService filters by project_id', () => {
  const id = seedThought({ content: 'project thought', project_id: 'proj-x' })
  tagThought(id, 'directive')
  seedThought({ content: 'other project', project_id: 'proj-y' })
  const result = getFrontierService({ project_id: 'proj-x' })
  expect(result.items).toHaveLength(1)
  expect(result.items[0].thought_id).toBe(id)
})

test('getFrontierService priority ranges 0-1', () => {
  const id = seedThought({ content: 'thought' })
  tagThought(id, 'directive')
  const result = getFrontierService()
  expect(result.items[0].priority).toBeGreaterThanOrEqual(0)
  expect(result.items[0].priority).toBeLessThanOrEqual(1)
})

test('getFrontierService content_short truncates long content', () => {
  const long = 'x'.repeat(200)
  const id = seedThought({ content: long })
  tagThought(id, 'directive')
  const result = getFrontierService()
  expect(result.items[0].content_short.length).toBeLessThanOrEqual(121)
  expect(result.items[0].content_short).toEndWith('…')
})

test('getFrontierService uses depends_on for blocking', () => {
  const a = seedThought({ content: 'blocker' })
  const b = seedThought({ content: 'blocked' })
  tagThought(a, 'directive')
  tagThought(b, 'directive')
  const db = getDb()
  db.prepare(
    "INSERT INTO edges (id, source_id, target_id, type, created_at) VALUES (?, ?, ?, 'depends_on', ?)"
  ).run('e1', a, b, new Date().toISOString())
  const result = getFrontierService()
  const itemA = result.items.find(i => i.thought_id === a)
  const itemB = result.items.find(i => i.thought_id === b)
  expect(itemA).toBeDefined()
  expect(itemB).toBeDefined()
  expect(itemA!.blocked_by).toContain(b)
  expect(itemB!.blocked_by).toEqual([])
  expect(itemB!.priority).toBeGreaterThan(itemA!.priority)
})

test('getFrontierService does not block via develops edge', () => {
  const a = seedThought({ content: 'evolved' })
  const b = seedThought({ content: 'evolution' })
  tagThought(a, 'directive')
  tagThought(b, 'directive')
  const db = getDb()
  db.prepare(
    "INSERT INTO edges (id, source_id, target_id, type, created_at) VALUES (?, ?, ?, 'develops', ?)"
  ).run('e1', a, b, new Date().toISOString())
  const result = getFrontierService()
  const itemB = result.items.find(i => i.thought_id === b)
  expect(itemB).toBeDefined()
  expect(itemB!.blocked_by).toEqual([])
})

test('getFrontierService keeps contradicted thoughts (only replaces removes)', () => {
  const a = seedThought({ content: 'claim a' })
  const b = seedThought({ content: 'rival claim b' })
  tagThought(a, 'directive')
  tagThought(b, 'directive')
  const db = getDb()
  db.prepare(
    "INSERT INTO edges (id, source_id, target_id, type, created_at) VALUES (?, ?, ?, 'contradicts', ?)"
  ).run('e1', a, b, new Date().toISOString())
  const result = getFrontierService()
  expect(result.items.find(i => i.thought_id === a)).toBeDefined()
  expect(result.items.find(i => i.thought_id === b)).toBeDefined()
})

test('getFrontierService excludes an archived pending thought', () => {
  const id = seedThought({ content: 'archived pending', status: 'archived', tags: '["pending"]' })
  const result = getFrontierService()
  expect(result.items.find(i => i.thought_id === id)).toBeUndefined()
})

test('getFrontierService includes a due pending thought with reason=pending', () => {
  const past = new Date(Date.now() - 86_400_000).toISOString()
  const id = seedThought({
    content: 'due pending',
    status: 'draft',
    tags: '["pending"]',
    surface_after: past
  })
  const result = getFrontierService()
  expect(result.items.find(i => i.thought_id === id)).toBeDefined()
  expect(result.items.find(i => i.thought_id === id)!.reason).toBe('pending')
})

test('getFrontierService excludes a pending thought whose surface_after is in the future', () => {
  const future = new Date(Date.now() + 7 * 86_400_000).toISOString()
  const id = seedThought({
    content: 'future pending',
    status: 'draft',
    tags: '["pending"]',
    surface_after: future
  })
  const result = getFrontierService()
  expect(result.items.find(i => i.thought_id === id)).toBeUndefined()
})

test('getFrontierService includes a pending thought with NULL surface_after immediately', () => {
  const id = seedThought({
    content: 'null-surface pending',
    status: 'draft',
    tags: '["pending"]',
    surface_after: null
  })
  const result = getFrontierService()
  expect(result.items.find(i => i.thought_id === id)).toBeDefined()
})

test('getFrontierService lists a deferred prerequisite in blocked_by and keeps it out of items', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({
    content: 'deferred prerequisite',
    tags: '["pending"]',
    surface_after: FUTURE
  })
  seedEdge(a, b, 'depends_on')
  const result = getFrontierService()
  expect(result.items).toHaveLength(1)
  expect(result.items[0]!.thought_id).toBe(a)
  expect(result.items[0]!.blocked_by).toEqual([b])
  expect(result.items[0]!.content_short).not.toContain('deferred prerequisite')
})

test('getFrontierService withholds the unblocked bonus from a dependent blocked by a deferred prerequisite', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({
    content: 'deferred prerequisite',
    tags: '["todo"]',
    surface_after: FUTURE
  })
  seedEdge(a, b, 'depends_on')
  const result = getFrontierService()
  expect(result.items).toHaveLength(1)
  expect(result.items[0]!.priority).toBe(0.6)
})

test('getFrontierService blocks on a visible prerequisite and lists it as an item', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({ content: 'visible prerequisite', tags: '["pending"]' })
  seedEdge(a, b, 'depends_on')
  const result = getFrontierService()
  expect(result.items.map(i => i.thought_id).sort()).toEqual([a, b].sort())
  const itemA = result.items.find(i => i.thought_id === a)
  const itemB = result.items.find(i => i.thought_id === b)
  expect(itemA).toBeDefined()
  expect(itemB).toBeDefined()
  expect(itemA!.blocked_by).toEqual([b])
  expect(itemA!.priority).toBe(0.6)
  expect(itemB!.blocked_by).toEqual([])
  expect(itemB!.reason).toBe('pending')
  expect(itemB!.priority).toBe(0.75)
})

test('getFrontierService ignores an archived prerequisite', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const deferred = seedThought({
    content: 'archived pending later',
    status: 'archived',
    tags: '["pending"]',
    surface_after: FUTURE
  })
  const immediate = seedThought({
    content: 'archived pending now',
    status: 'archived',
    tags: '["pending"]'
  })
  seedEdge(a, deferred, 'depends_on')
  seedEdge(a, immediate, 'depends_on')
  const result = getFrontierService()
  expect(result.items).toHaveLength(1)
  expect(result.items[0]!.blocked_by).toEqual([])
  expect(result.items[0]!.priority).toBe(0.75)
})

test('getFrontierService ignores a prerequisite whose task tag was dropped', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({ content: 'tag dropped', tags: '["fact"]' })
  seedEdge(a, b, 'depends_on')
  const result = getFrontierService()
  expect(result.items).toHaveLength(1)
  expect(result.items[0]!.blocked_by).toEqual([])
  expect(result.items[0]!.priority).toBe(0.75)
})

test('getFrontierService ignores a prerequisite that never carried a task tag', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({ content: 'plain thought' })
  seedEdge(a, b, 'depends_on')
  const result = getFrontierService()
  expect(result.items).toHaveLength(1)
  expect(result.items[0]!.blocked_by).toEqual([])
  expect(result.items[0]!.priority).toBe(0.75)
})

test('getFrontierService ignores a replaced visible prerequisite', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const c = seedThought({ content: 'superseded prerequisite', tags: '["todo"]' })
  const d = seedThought({ content: 'replacement', tags: '["todo"]' })
  seedEdge(a, c, 'depends_on')
  seedEdge(d, c, 'replaces')
  const result = getFrontierService()
  expect(result.items.find(i => i.thought_id === c)).toBeUndefined()
  const itemA = result.items.find(i => i.thought_id === a)
  expect(itemA).toBeDefined()
  expect(itemA!.blocked_by).toEqual([])
  expect(itemA!.priority).toBe(0.75)
})

test('getFrontierService ignores a replaced deferred prerequisite but keeps a deferred one', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({
    content: 'deferred prerequisite',
    tags: '["todo"]',
    surface_after: FUTURE
  })
  const c = seedThought({ content: 'superseded deferred', tags: '["todo"]', surface_after: FUTURE })
  const d = seedThought({ content: 'replacement', tags: '["todo"]' })
  seedEdge(a, b, 'depends_on')
  seedEdge(a, c, 'depends_on')
  seedEdge(d, c, 'replaces')
  const result = getFrontierService()
  expect(result.items.find(i => i.thought_id === c)).toBeUndefined()
  const itemA = result.items.find(i => i.thought_id === a)
  expect(itemA).toBeDefined()
  expect(itemA!.blocked_by).toEqual([b])
  expect(itemA!.priority).toBe(0.6)
})

test('getFrontierService counts a due pending prerequisite as a blocker and surfaces it', () => {
  const past = new Date(Date.now() - 86_400_000).toISOString()
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({
    content: 'due pending prerequisite',
    status: 'draft',
    tags: '["pending"]',
    surface_after: past
  })
  seedEdge(a, b, 'depends_on')
  const result = getFrontierService()
  const itemB = result.items.find(i => i.thought_id === b)
  const itemA = result.items.find(i => i.thought_id === a)
  expect(itemB).toBeDefined()
  expect(itemA).toBeDefined()
  expect(itemB!.reason).toBe('pending')
  expect(itemB!.blocked_by).toEqual([])
  expect(itemB!.priority).toBe(0.75)
  expect(itemA!.blocked_by).toEqual([b])
  expect(itemA!.priority).toBe(0.6)
})

test('getFrontierService counts a NULL-delay pending prerequisite as a blocker', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({
    content: 'null-delay pending prerequisite',
    status: 'draft',
    tags: '["pending"]',
    surface_after: null
  })
  seedEdge(a, b, 'depends_on')
  const itemA = getFrontierService().items.find(i => i.thought_id === a)
  expect(itemA).toBeDefined()
  expect(itemA!.blocked_by).toEqual([b])
})

test('getFrontierService scopes deferred blockers to the queried project', () => {
  const a = seedThought({ content: 'dependent', project_id: 'proj-x', tags: '["todo"]' })
  const b = seedThought({
    content: 'other project prerequisite',
    project_id: 'proj-y',
    tags: '["pending"]',
    surface_after: FUTURE
  })
  seedEdge(a, b, 'depends_on')

  const scoped = getFrontierService({ project_id: 'proj-x' })
  expect(scoped.items).toHaveLength(1)
  expect(scoped.items[0]!.blocked_by).toEqual([])
  expect(scoped.items[0]!.priority).toBe(0.75)

  const itemA = getFrontierService().items.find(i => i.thought_id === a)
  expect(itemA).toBeDefined()
  expect(itemA!.blocked_by).toEqual([b])
  expect(itemA!.priority).toBe(0.6)
})

test('getFrontierService blocks a draft dependent through its active prerequisite', () => {
  const past = new Date(Date.now() - 86_400_000).toISOString()
  const a = seedThought({
    content: 'draft dependent',
    status: 'draft',
    tags: '["pending"]',
    surface_after: past
  })
  const b = seedThought({ content: 'active prerequisite', tags: '["todo"]' })
  seedEdge(a, b, 'depends_on')
  const itemA = getFrontierService().items.find(i => i.thought_id === a)
  expect(itemA).toBeDefined()
  expect(itemA!.blocked_by).toEqual([b])
  expect(itemA!.priority).toBe(0.6)
})

test('getFrontierService blocks on a deferred draft prerequisite', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({
    content: 'deferred draft prerequisite',
    status: 'draft',
    tags: '["pending"]',
    surface_after: FUTURE
  })
  seedEdge(a, b, 'depends_on')
  const result = getFrontierService()
  expect(result.items).toHaveLength(1)
  expect(result.items[0]!.blocked_by).toEqual([b])
  expect(result.items[0]!.priority).toBe(0.6)
})

test('getFrontierService lists mixed visible and deferred blockers', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const deferred = seedThought({
    content: 'deferred prerequisite',
    tags: '["todo"]',
    surface_after: FUTURE
  })
  const visible = seedThought({ content: 'visible prerequisite', tags: '["todo"]' })
  seedEdge(a, deferred, 'depends_on')
  seedEdge(a, visible, 'depends_on')
  const result = getFrontierService()
  expect(result.items.find(i => i.thought_id === deferred)).toBeUndefined()
  expect(result.items.find(i => i.thought_id === visible)).toBeDefined()
  const itemA = result.items.find(i => i.thought_id === a)
  expect(itemA).toBeDefined()
  expect(itemA!.blocked_by.sort()).toEqual([deferred, visible].sort())
})

test('getFrontierService keeps blocker ids when k truncates the visible prerequisites', () => {
  const a = seedThought({ id: 'a-dependent', content: 'dependent', tags: '["todo"]' })
  const c = seedThought({ id: 'c-prerequisite', content: 'visible prerequisite', tags: '["todo"]' })
  const d = seedThought({
    id: 'd-deferred',
    content: 'deferred prerequisite',
    tags: '["todo"]',
    surface_after: FUTURE
  })
  seedEdge(a, c, 'depends_on')
  seedEdge(c, d, 'depends_on')

  const page = getFrontierService({ k: 1 })
  expect(page.items).toHaveLength(1)
  expect(page.items[0]!.thought_id).toBe(a)
  expect(page.items[0]!.blocked_by).toEqual([c])

  const wider = getFrontierService({ k: 2 })
  expect(wider.items.map(i => i.thought_id)).toEqual([a, c])
})

test('getFrontierService reports direct prerequisites only', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({ content: 'direct prerequisite', tags: '["todo"]' })
  const c = seedThought({ content: 'indirect prerequisite', tags: '["todo"]' })
  seedEdge(a, b, 'depends_on')
  seedEdge(b, c, 'depends_on')
  const itemA = getFrontierService().items.find(i => i.thought_id === a)
  expect(itemA).toBeDefined()
  expect(itemA!.blocked_by).toEqual([b])
})

test('getFrontierService sorts blocked_by ascending by id', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const zulu = seedThought({ id: 'p-zulu', content: 'zulu prerequisite', tags: '["todo"]' })
  const mike = seedThought({
    id: 'p-mike',
    content: 'deferred prerequisite',
    tags: '["todo"]',
    surface_after: FUTURE
  })
  const alpha = seedThought({ id: 'p-alpha', content: 'alpha prerequisite', tags: '["todo"]' })
  seedEdge(a, zulu, 'depends_on')
  seedEdge(a, mike, 'depends_on')
  seedEdge(a, alpha, 'depends_on')
  const itemA = getFrontierService().items.find(i => i.thought_id === a)
  expect(itemA).toBeDefined()
  expect(itemA!.blocked_by).toEqual(['p-alpha', 'p-mike', 'p-zulu'])
})

test('listPendingCandidates still excludes a deferred pending prerequisite', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({
    content: 'deferred pending prerequisite',
    status: 'draft',
    tags: '["pending"]',
    surface_after: FUTURE
  })
  seedEdge(a, b, 'depends_on')
  expect(listPendingCandidates().map(c => c.id)).toEqual([])
  const slots = getSlots({ names: ['pending_items'] })
  expect(slots).toHaveLength(1)
  expect(slots[0]!.content).toBe('')
})
