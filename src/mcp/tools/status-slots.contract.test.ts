import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server'
import { closeDb, getDb } from '../../db'
import { upsertSlot } from '../../db/slots'
import { createTestDb, seedThought } from '../../test/helpers'
import { registerMemoryStatus } from './status'

const CWD_A = '/tmp/sm-a'
const CWD_B = '/tmp/sm-b'
const PROJECT_A = 'proj-a'
const PROJECT_B = 'proj-b'
const UNREGISTERED_CWD = '/tmp/nothing'

const NO_CWD_WARNING = 'no cwd — the answer spans every project'
const SLOTS_OVERRIDES_WARNING =
  'no project scope — the project-scoped slot overrides were not applied (pass cwd to read them)'
const UNKNOWN_CWD_WARNING = `cwd "${UNREGISTERED_CWD}" matches no known project — the answer spans every project (check it with memory_projects action=list)`

interface SlotItem {
  name: string
  scope: string
  virtual: boolean
  content: string
  truncated: boolean
  max_chars: number
  updated_at: string | null
}

interface SlotsBody {
  items: SlotItem[]
  meta: {
    action: string
    scope: unknown
    counts: { total: number; returned: number; filtered_out: number }
    warnings: string[]
  }
}

let client: Client
let server: McpServer
let serverTransport: InMemoryTransport

async function setupClient(): Promise<Client> {
  server = new McpServer({ name: 'test', version: '0.0.0' })
  registerMemoryStatus(server)
  const [clientTransport, linkedServerTransport] = InMemoryTransport.createLinkedPair()
  serverTransport = linkedServerTransport
  await server.connect(serverTransport)
  const c = new Client({ name: 'test-client', version: '0.0.0' })
  await c.connect(clientTransport)
  return c
}

function parseSlots(result: unknown): { body: SlotsBody; isError: boolean } {
  const r = result as { content: Array<{ type: string; text: string }>; isError?: boolean }
  const body = JSON.parse(r.content?.[0]?.text ?? '{}') as SlotsBody
  return { body, isError: r.isError === true }
}

async function callSlots(args: Record<string, unknown>): Promise<SlotsBody> {
  const { body, isError } = parseSlots(
    await client.callTool({ name: 'memory_status', arguments: { action: 'slots', ...args } })
  )
  expect(isError).toBe(false)
  return body
}

function slotOf(body: SlotsBody, name: string): SlotItem {
  const item = body.items.find(slot => slot.name === name)
  if (!item) throw new Error(`slot ${name} is missing from the answer`)
  return item
}

function seedProjects(): void {
  const insert = getDb().prepare(
    `INSERT INTO projects (id, name, created_at, local_path) VALUES (?, ?, ?, ?)`
  )
  const now = new Date().toISOString()
  insert.run(PROJECT_A, 'Project A', now, CWD_A)
  insert.run(PROJECT_B, 'Project B', now, CWD_B)
}

beforeEach(async () => {
  createTestDb()
  client = await setupClient()
  seedProjects()
  seedThought({ content: 'A pending marker', tags: '["pending"]', project_id: PROJECT_A })
  seedThought({ content: 'B pending marker', tags: '["pending"]', project_id: PROJECT_B })
  upsertSlot(getDb(), {
    name: 'project_context',
    scope: 'project',
    scope_id: PROJECT_A,
    content: '- A project context',
    max_chars: 2000
  })
})

afterEach(async () => {
  await client?.close()
  await serverTransport?.close()
  await server?.close()
  closeDb()
})

test('memory_status action=slots with a registered cwd scopes pending_items to that project', async () => {
  const body = await callSlots({ cwd: CWD_A })

  expect(body.meta.scope).toEqual({ project: PROJECT_A, project_name: 'Project A', global: false })
  expect(body.meta.warnings).toEqual([])
  const pending = slotOf(body, 'pending_items')
  expect(pending.content).toBe('- A pending marker')
  expect(pending.content).not.toContain('B pending marker')
  expect(pending.scope).toBe('project')
  expect(slotOf(body, 'project_context').content).toBe('- A project context')
})

test('memory_status action=slots with an unregistered cwd spans every project and keeps its warnings', async () => {
  const body = await callSlots({ cwd: UNREGISTERED_CWD })

  expect(body.meta.scope).toEqual({ project: null, project_name: null, global: true })
  expect(body.meta.warnings).toEqual([UNKNOWN_CWD_WARNING, SLOTS_OVERRIDES_WARNING])
  const pending = slotOf(body, 'pending_items')
  expect(pending.content.split('\n').sort()).toEqual(['- A pending marker', '- B pending marker'])
  expect(pending.scope).toBe('global')
})

test('memory_status action=slots without a cwd spans every project and keeps its warnings', async () => {
  const body = await callSlots({})

  expect(body.meta.scope).toBeNull()
  expect(body.meta.warnings).toEqual([NO_CWD_WARNING, SLOTS_OVERRIDES_WARNING])
  const pending = slotOf(body, 'pending_items')
  expect(pending.content.split('\n').sort()).toEqual(['- A pending marker', '- B pending marker'])
  expect(pending.scope).toBe('global')
})

test('memory_status action=slots keeps scope in a fields projection', async () => {
  const body = await callSlots({ cwd: CWD_A, fields: ['name', 'scope', 'content'] })

  expect(body.items).toHaveLength(4)
  for (const item of body.items) expect(Object.keys(item)).toEqual(['name', 'scope', 'content'])
  expect(slotOf(body, 'pending_items').scope).toBe('project')
  expect(slotOf(body, 'architecture_decisions').scope).toBe('global')
})
