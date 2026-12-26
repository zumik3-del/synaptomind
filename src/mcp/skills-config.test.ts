import { describe, expect, test } from 'bun:test'
import { loadFreshConfig } from '../test/fresh-config'

function skillsEnabled(probe: Awaited<ReturnType<typeof loadFreshConfig>>): unknown {
  return (probe.config?.mcp as Record<string, unknown> | undefined)?.skillsEnabled
}

describe('mcp.skillsEnabled config flag', () => {
  test('defaults to false when neither config.json nor env sets it', async () => {
    const probe = await loadFreshConfig({ isolated: true })

    expect(probe.error).toBeUndefined()
    expect(skillsEnabled(probe)).toBe(false)
  })

  test('SYNAPTOMIND_MCP_SKILLS_ENABLED=true flips it on', async () => {
    const probe = await loadFreshConfig({
      env: { SYNAPTOMIND_MCP_SKILLS_ENABLED: 'true' },
      isolated: true
    })

    expect(probe.error).toBeUndefined()
    expect(skillsEnabled(probe)).toBe(true)
  })
})
