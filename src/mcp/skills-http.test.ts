import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SKILLS_EXTENSION_ID } from '@modelcontextprotocol/client/ext/skills'
import { createTestDb } from '../test/helpers'
import { startMcpHttpServer, type McpHttpHandle } from './http-transport'
import { loadSkillCatalog } from './skill-catalog'

const SECRET = 'skills-http-test-secret'
const MODERN = '2026-07-28'
const LEGACY = '2025-11-25'
const SKILL_URI = 'skill://synaptomind/SKILL.md'
const CANONICAL_PATH = join(import.meta.dir, 'skills', 'synaptomind', 'SKILL.md')
const TEN_TOOLS = [
  'memory_recall',
  'memory_store',
  'memory_supersede',
  'memory_status',
  'memory_projects',
  'memory_crystallize',
  'memory_reflect',
  'memory_primers',
  'memory_retention',
  'memory_guide'
]

const ENVELOPE = {
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientCapabilities': {}
}

const previousSecret = process.env.SYNAPTOMIND_SECRET
const previousServiceToken = process.env.SYNAPTOMIND_SERVICE_TOKEN
const previousInsecure = process.env.SYNAPTOMIND_ALLOW_INSECURE
process.env.SYNAPTOMIND_SECRET = SECRET
delete process.env.SYNAPTOMIND_SERVICE_TOKEN
delete process.env.SYNAPTOMIND_ALLOW_INSECURE

const canonicalBytes = readFileSync(CANONICAL_PATH)

function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

async function freePort(): Promise<number> {
  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('ok') })
  const port = probe.port
  await probe.stop(true)
  if (port === undefined) throw new Error('Bun.serve did not report a bound port')
  return port
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { authorization: `Bearer ${SECRET}`, ...extra }
}

function modernHeaders(method: string, extra: Record<string, string> = {}): Record<string, string> {
  return authHeaders({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': MODERN,
    'mcp-method': method,
    ...extra
  })
}

function post(base: string, body: unknown, headers: Record<string, string>): Promise<Response> {
  return fetch(`${base}/mcp`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body)
  })
}

function ssePayloads(text: string): any[] {
  return text
    .split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice('data:'.length).trim())
    .filter(data => data.length > 0)
    .map(data => JSON.parse(data))
}

function modernRpc(base: string, id: number, method: string, params: Record<string, unknown> = {}) {
  return post(
    base,
    { jsonrpc: '2.0', id, method, params: { ...params, _meta: ENVELOPE } },
    modernHeaders(method)
  )
}

async function startServer(): Promise<{ base: string; server: McpHttpHandle }> {
  const port = await freePort()
  const catalog = await loadSkillCatalog()
  const server = startMcpHttpServer('127.0.0.1', port, { skillCatalog: catalog })
  return { base: `http://127.0.0.1:${port}`, server }
}

async function legacyCall(
  base: string,
  sessionId: string,
  id: number,
  method: string,
  params: Record<string, unknown> = {}
): Promise<Response> {
  return post(
    base,
    { jsonrpc: '2.0', id, method, params },
    authHeaders({
      accept: 'application/json, text/event-stream',
      'mcp-session-id': sessionId,
      'mcp-protocol-version': LEGACY
    })
  )
}

beforeAll(async () => {
  createTestDb()
})

beforeEach(createTestDb)

afterAll(() => {
  if (previousSecret === undefined) delete process.env.SYNAPTOMIND_SECRET
  else process.env.SYNAPTOMIND_SECRET = previousSecret
  if (previousServiceToken === undefined) delete process.env.SYNAPTOMIND_SERVICE_TOKEN
  else process.env.SYNAPTOMIND_SERVICE_TOKEN = previousServiceToken
  if (previousInsecure === undefined) delete process.env.SYNAPTOMIND_ALLOW_INSECURE
  else process.env.SYNAPTOMIND_ALLOW_INSECURE = previousInsecure
})

describe('modern HTTP skills surface', () => {
  test('an authenticated server/discover advertises the skills extension with directoryRead', async () => {
    const { base, server } = await startServer()
    try {
      const res = await modernRpc(base, 1, 'server/discover')
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.error).toBeUndefined()
      expect(body.result.capabilities.resources).toBeDefined()
      expect(body.result.capabilities.extensions[SKILLS_EXTENSION_ID]).toEqual({
        directoryRead: true
      })
    } finally {
      await server.stop()
    }
  })

  test('an authenticated skills/list serves the single canonical skill with matching digest and size', async () => {
    const { base, server } = await startServer()
    try {
      const res = await modernRpc(base, 2, 'skills/list')
      expect(res.status).toBe(200)
      const body = (await res.json()) as any
      expect(body.error).toBeUndefined()
      expect(body.result.skills).toHaveLength(1)
      const [entry] = body.result.skills
      expect(entry.uri).toBe(SKILL_URI)
      expect(entry.frontmatter.name).toBe('synaptomind')
      const resource = entry.resources.find((r: any) => r.uri === SKILL_URI)
      expect(resource.digest).toBe(sha256(canonicalBytes))
      expect(resource.size).toBe(canonicalBytes.byteLength)
    } finally {
      await server.stop()
    }
  })

  test('an unauthenticated skills/list is rejected with 401', async () => {
    const { base, server } = await startServer()
    try {
      const res = await post(
        base,
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'skills/list',
          params: { _meta: ENVELOPE }
        },
        {
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          'mcp-protocol-version': MODERN,
          'mcp-method': 'skills/list'
        }
      )
      expect(res.status).toBe(401)
      expect(await res.json()).toEqual({ error: 'Unauthorized' })
    } finally {
      await server.stop()
    }
  })
})

describe('legacy HTTP client with a catalog attached', () => {
  test('tools/list is the same ten tools and resources/list answers without a protocol error', async () => {
    const { base, server } = await startServer()
    try {
      const init = await post(
        base,
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: LEGACY,
            capabilities: {},
            clientInfo: { name: 'skills-legacy-test', version: '1.0.0' }
          }
        },
        authHeaders({ accept: 'application/json, text/event-stream' })
      )
      const sessionId = init.headers.get('mcp-session-id')
      await init.body?.cancel()
      expect(sessionId).toBeString()

      const initialized = await post(
        base,
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        authHeaders({
          accept: 'application/json, text/event-stream',
          'mcp-session-id': sessionId!,
          'mcp-protocol-version': LEGACY
        })
      )
      expect(initialized.status).toBe(202)

      const toolsRes = await legacyCall(base, sessionId!, 2, 'tools/list')
      expect(toolsRes.status).toBe(200)
      const toolsPayloads = ssePayloads(await toolsRes.text())
      expect(toolsPayloads).toHaveLength(1)
      expect(toolsPayloads[0].error).toBeUndefined()
      expect(toolsPayloads[0].result.tools.map((tool: any) => tool.name).sort()).toEqual(
        [...TEN_TOOLS].sort()
      )

      const resourcesRes = await legacyCall(base, sessionId!, 3, 'resources/list')
      expect(resourcesRes.status).toBe(200)
      const resourcesPayloads = ssePayloads(await resourcesRes.text())
      expect(resourcesPayloads).toHaveLength(1)
      expect(resourcesPayloads[0].error).toBeUndefined()
      expect(resourcesPayloads[0].result.resources.map((r: any) => r.uri)).toContain(SKILL_URI)
    } finally {
      await server.stop()
    }
  })
})
