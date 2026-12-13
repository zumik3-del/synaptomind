import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createTestDb, seedEdge, seedThought } from '../test/helpers'
import { closeDb, getDb } from './index'
import { getAllActiveEdges, getDependsOnEdges } from './edges'
import { findFrontierCandidates, findLiveWorkIds, FRONTIER_EXCLUDED_SOURCES } from './frontier'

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

test('FRONTIER_EXCLUDED_SOURCES keeps only the legacy profile-summary source', () => {
  expect(FRONTIER_EXCLUDED_SOURCES).toEqual(['profile-summary'])
})

test('findFrontierCandidates returns directive-tagged active thoughts', () => {
  const id = seedThought({ content: 'do this' })
  tagThought(id, 'directive')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(1)
  expect(rows[0]!.id).toBe(id)
})

test('findFrontierCandidates returns todo-tagged thoughts', () => {
  const id = seedThought({ content: 'todo item' })
  tagThought(id, 'todo')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(1)
  expect(rows[0]!.id).toBe(id)
})

test('findFrontierCandidates excludes clusters', () => {
  const id = seedThought({ content: 'cluster', is_cluster: 1 })
  tagThought(id, 'directive')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(0)
})

test('findFrontierCandidates excludes profile-summary source', () => {
  const id = seedThought({ content: 'profile', source: 'profile-summary' })
  tagThought(id, 'directive')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(0)
})

test('findFrontierCandidates respects project filter', () => {
  const a = seedThought({ content: 'proj a', project_id: 'proj-x' })
  const b = seedThought({ content: 'proj b', project_id: 'proj-y' })
  tagThought(a, 'directive')
  tagThought(b, 'directive')
  const rows = findFrontierCandidates(getDb(), 'proj-x')
  expect(rows).toHaveLength(1)
  expect(rows[0]!.id).toBe(a)
})

test('findFrontierCandidates returns empty when no candidates', () => {
  const rows = findFrontierCandidates(getDb())
  expect(rows).toEqual([])
})

test('findFrontierCandidates excludes draft cluster', () => {
  const id = seedThought({ content: 'draft cluster', status: 'draft', is_cluster: 1 })
  tagThought(id, 'directive')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(0)
})

test('findFrontierCandidates includes draft (non-cluster) thoughts', () => {
  const id = seedThought({ content: 'draft directive', status: 'draft' })
  tagThought(id, 'directive')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(1)
  expect(rows[0]!.id).toBe(id)
})

test('findFrontierCandidates returns is_pending=1 for pending-tagged thoughts', () => {
  const id = seedThought({ content: 'pending item' })
  tagThought(id, 'pending')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(1)
  expect(rows[0]!.is_pending).toBe(1)
})

test('findFrontierCandidates returns is_pending=0 for non-pending thoughts', () => {
  const id = seedThought({ content: 'directive item' })
  tagThought(id, 'directive')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(1)
  expect(rows[0]!.is_pending).toBe(0)
})

test('findFrontierCandidates excludes pending with future surface_after', () => {
  const future = new Date(Date.now() + 7 * 86_400_000).toISOString()
  const id = seedThought({ content: 'not yet', tags: '["pending"]', surface_after: future })
  tagThought(id, 'pending')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(0)
})

test('findFrontierCandidates includes pending with past surface_after', () => {
  const past = new Date(Date.now() - 86_400_000).toISOString()
  const id = seedThought({ content: 'due pending', tags: '["pending"]', surface_after: past })
  tagThought(id, 'pending')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(1)
  expect(rows[0]!.id).toBe(id)
})

test('findFrontierCandidates includes pending with NULL surface_after', () => {
  const id = seedThought({ content: 'null pending', tags: '["pending"]', surface_after: null })
  tagThought(id, 'pending')
  const rows = findFrontierCandidates(getDb())
  expect(rows).toHaveLength(1)
  expect(rows[0]!.id).toBe(id)
})

test('migrated DB has no smart_notes table', () => {
  const db = getDb()
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='smart_notes'")
    .get() as { name: string } | null
  expect(table).toBeNull()
})

test('findLiveWorkIds includes active, draft and deferred thoughts', () => {
  const active = seedThought({ content: 'active todo' })
  tagThought(active, 'todo')
  const draft = seedThought({ content: 'draft directive', status: 'draft' })
  tagThought(draft, 'directive')
  const deferred = seedThought({
    content: 'deferred pending',
    tags: '["pending"]',
    surface_after: FUTURE
  })
  expect(findLiveWorkIds(getDb()).sort()).toEqual([active, draft, deferred].sort())
  expect(findFrontierCandidates(getDb()).map(r => r.id)).not.toContain(deferred)
})

test('findLiveWorkIds excludes archived, fact-only, cluster and profile-summary thoughts', () => {
  const live = seedThought({ content: 'live control' })
  tagThought(live, 'todo')
  seedThought({
    content: 'archived pending',
    status: 'archived',
    tags: '["pending"]',
    surface_after: FUTURE
  })
  seedThought({ content: 'fact only', tags: '["fact"]' })
  seedThought({ content: 'cluster', is_cluster: 1, tags: '["todo"]' })
  seedThought({ content: 'profile', source: 'profile-summary', tags: '["todo"]' })
  seedThought({ content: 'untagged' })
  expect(findLiveWorkIds(getDb())).toEqual([live])
})

test('findLiveWorkIds respects the project filter', () => {
  const a = seedThought({ content: 'proj a', project_id: 'proj-x' })
  tagThought(a, 'todo')
  const b = seedThought({
    content: 'proj b',
    project_id: 'proj-y',
    tags: '["pending"]',
    surface_after: FUTURE
  })
  expect(findLiveWorkIds(getDb(), 'proj-x')).toEqual([a])
  expect(findLiveWorkIds(getDb()).sort()).toEqual([a, b].sort())
})

test('getDependsOnEdges returns only depends_on edges', () => {
  const a = seedThought({ content: 'dependent' })
  const b = seedThought({ content: 'prerequisite' })
  const c = seedThought({ content: 'related thought' })
  seedEdge(a, b, 'depends_on')
  seedEdge(a, c, 'develops')
  const edges = getDependsOnEdges(getDb())
  expect(edges).toHaveLength(1)
  expect(edges[0]!.source_id).toBe(a)
  expect(edges[0]!.target_id).toBe(b)
})

test('getDependsOnEdges keeps a draft-dependent edge that getAllActiveEdges drops', () => {
  const a = seedThought({ content: 'draft dependent', status: 'draft', tags: '["pending"]' })
  const b = seedThought({ content: 'active prerequisite', tags: '["todo"]' })
  seedEdge(a, b, 'depends_on')
  expect(getDependsOnEdges(getDb()).map(e => [e.source_id, e.target_id])).toEqual([[a, b]])
  expect(getAllActiveEdges(getDb())).toEqual([])
})

test('getDependsOnEdges keeps an archived-target edge that getAllActiveEdges drops', () => {
  const a = seedThought({ content: 'dependent', tags: '["todo"]' })
  const b = seedThought({
    content: 'archived prerequisite',
    status: 'archived',
    tags: '["pending"]'
  })
  seedEdge(a, b, 'depends_on')
  expect(getDependsOnEdges(getDb())).toHaveLength(1)
  expect(getAllActiveEdges(getDb())).toEqual([])
})
