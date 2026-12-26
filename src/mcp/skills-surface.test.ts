import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { SKILLS_EXTENSION_ID, SkillsClient } from '@modelcontextprotocol/client/ext/skills'
import { InMemoryTransport } from '@modelcontextprotocol/server'
import { createTestDb } from '../test/helpers'
import { createMcpServer } from './server'
import { loadSkillCatalog } from './skill-catalog'

const SKILL_URI = 'skill://synaptomind/SKILL.md'
const CANONICAL_PATH = join(import.meta.dir, 'skills', 'synaptomind', 'SKILL.md')
const PLUGIN_COPY_PATH = join(
  import.meta.dir,
  '..',
  '..',
  'plugins',
  'synaptomind',
  'skills',
  'synaptomind',
  'SKILL.md'
)

function parseFrontmatter(text: string): { name: string; description: string } {
  const lines = text.split('\n')
  const start = lines.indexOf('---')
  const end = lines.indexOf('---', start + 1)
  const yaml = lines.slice(start + 1, end)
  const parsed: Record<string, string> = {}
  for (let index = 0; index < yaml.length; index++) {
    const line = yaml[index]!
    if (line.startsWith(' ')) continue
    const colon = line.indexOf(':')
    const key = line.slice(0, colon).trim()
    const raw = line.slice(colon + 1).trim()
    if (raw === '>-' || raw === '>') {
      const parts: string[] = []
      while (index + 1 < yaml.length && yaml[index + 1]!.startsWith(' ')) {
        index++
        parts.push(yaml[index]!.trim())
      }
      parsed[key] = parts.join(' ')
    } else {
      parsed[key] = raw
    }
  }
  return { name: parsed.name ?? '', description: parsed.description ?? '' }
}

function digest(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

async function rejection(promise: Promise<unknown>): Promise<Error & { code?: number }> {
  try {
    await promise
  } catch (err) {
    return err as Error & { code?: number }
  }
  throw new Error('expected the request to be rejected')
}

const canonicalBytes = readFileSync(CANONICAL_PATH)
const canonicalText = canonicalBytes.toString('utf8')
const canonicalFrontmatter = parseFrontmatter(canonicalText)

let client: Client
let skills: SkillsClient
let server: ReturnType<typeof createMcpServer>

beforeAll(async () => {
  createTestDb()
  const catalog = await loadSkillCatalog()
  server = createMcpServer(catalog)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  client = new Client({ name: 'skills-surface-test-client', version: '0.0.0' })
  await client.connect(clientTransport)
  skills = new SkillsClient(client)
})

afterAll(async () => {
  await client.close()
  await server.close()
})

describe('skills surface (catalog attached)', () => {
  test('advertises resources and the skills extension with directoryRead', () => {
    const caps = client.getServerCapabilities()

    expect(caps?.resources).toBeDefined()
    expect(caps?.extensions?.[SKILLS_EXTENSION_ID]).toEqual({ directoryRead: true })
    expect(skills.directoryRead).toBe(true)
  })

  test('skills/list returns exactly the one canonical skill with matching frontmatter, digest and size', async () => {
    const { skills: entries } = await skills.list()

    expect(entries).toHaveLength(1)
    const [entry] = entries
    expect(entry!.uri).toBe(SKILL_URI)
    expect(entry!.frontmatter).toEqual(canonicalFrontmatter)
    expect(entry!.frontmatter.name).toBe('synaptomind')
    expect(entry!.frontmatter.description).toBe(canonicalFrontmatter.description)

    const resources = entry!.resources
    if (!Array.isArray(resources)) throw new Error('expected static skill resources')
    const resource = resources.find(r => r.uri === SKILL_URI)
    expect(resource).toBeDefined()
    expect(resource!.digest).toBe(digest(canonicalBytes))
    expect(resource!.size).toBe(canonicalBytes.byteLength)
  })

  test('skills/get returns the same entry as skills/list', async () => {
    const { skills: entries } = await skills.list()
    const { skill } = await skills.get(SKILL_URI)

    expect(skill).toEqual(entries[0])
  })

  test('reading the skill returns bytes exactly equal to the canonical file', async () => {
    const { skills: entries } = await skills.list()
    const file = await skills.read(entries[0]!)

    expect(file.verified).toBe(true)
    expect(Buffer.from(file.bytes).equals(canonicalBytes)).toBe(true)
    expect(file.text).toBe(canonicalText)
  })

  test('the canonical skill is byte-identical to the plugin copy', () => {
    const pluginBytes = readFileSync(PLUGIN_COPY_PATH)

    expect(pluginBytes.equals(canonicalBytes)).toBe(true)
  })

  test.each(['skill://nope/SKILL.md', 'skill://synaptomind/../x'])(
    'rejects unknown or traversing skill URI %s',
    async uri => {
      const getError = await rejection(skills.get(uri))
      expect(getError.code).toBe(-32602)

      const readError = await rejection(client.readResource({ uri }))
      expect(readError.code).toBe(-32602)
    }
  )

  test('resources/directory/read lists SKILL.md for skill://synaptomind', async () => {
    const { resources } = await skills.readDirectory('skill://synaptomind')

    expect(resources).toHaveLength(1)
    expect(resources[0]!.name).toBe('SKILL.md')
    expect(resources[0]!.uri).toBe(SKILL_URI)
  })
})
