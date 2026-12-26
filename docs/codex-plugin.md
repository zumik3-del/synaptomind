# Codex Plugin

SynaptoMind ships a routing skill that makes it discoverable in a host's skill catalog. Without it,
Codex may not know SynaptoMind exists until after a tool call — a bootstrap problem because Codex
does not reliably expose MCP server instructions as initial agent guidance
([openai/codex#29097](https://github.com/openai/codex/issues/29097)).

The same routing skill (`name: synaptomind`) has two distribution paths:

| Path | For | How it is enabled |
|------|-----|-------------------|
| Local Codex plugin (`plugins/synaptomind/`) | Codex | `codex plugin add ./plugins/synaptomind` |
| Remote MCP skill (SEP-2640) | Hosts that support MCP skills: OpenCode, Claude Code, VS Code/Copilot (see issue #318) | Set `mcp.skillsEnabled` on the SynaptoMind server |

Pick one path per host. Do **not** install the local plugin and enable the remote skill for the
same host: both publish the same skill name and description, so the host can list the skill twice
and activate it twice.

## Remote MCP skill (SEP-2640)

When `mcp.skillsEnabled` is `true` (`SYNAPTOMIND_MCP_SKILLS_ENABLED=true`; default `false`), the
SynaptoMind MCP server serves the bundled static skill at
`src/mcp/skills/synaptomind/SKILL.md` through the MCP Skills extension. The server advertises the
`io.modelcontextprotocol/skills` capability and answers `skills/list`, `skills/get`, and `skill://`
resource reads on both transports: stdio and HTTP `/mcp` (2025-era sessions and 2026-07-28
per-request servers). A supporting host can discover the skill without installing a local plugin.
The remote copy and the local plugin's `SKILL.md` are identical.

Host support lives outside this repository and changes over time. At the time of the pilot
([issue #318](https://github.com/zumik3-del/synaptomind/issues/318)), OpenCode, Claude Code, and
VS Code/Copilot are the hosts tracked as supporting remote MCP skills; check that issue or the
host's MCP skills documentation for current versions, consent/approval settings, and invocation
behavior. Codex/ChatGPT is not in that supporting set at the time of the pilot, so the local Codex
plugin below is still required for Codex; enabling this flag does not change that.

### Enable

Set the flag in `config.json`:

```json
"mcp": {
  "skillsEnabled": true
}
```

or use the environment variable:

```bash
export SYNAPTOMIND_MCP_SKILLS_ENABLED=true
```

Restart SynaptoMind and reconnect the MCP client/session in the host. **Rollback:** set
`mcp.skillsEnabled` to `false` (or unset `SYNAPTOMIND_MCP_SKILLS_ENABLED`), restart, and reconnect.
The skill disappears from the catalog with no data changes. The flag row, validation, and startup
failure behavior are in the [config reference](CONFIG.md#opt-in-mcp-skills-sep-2640).

## What it does

The local Codex plugin contains a single routing skill. It does **not**:

- Start a second MCP server
- Configure an alternative database
- Duplicate the MCP declaration

The existing stdio MCP setup remains the primary integration. The skill only makes SynaptoMind visible in Codex's initial catalog so the model knows it exists before any tool call.

## Prerequisites

- SynaptoMind MCP server already configured in Codex (stdio or HTTP)
- Codex CLI with plugin support

## Install

```bash
codex plugin add ./plugins/synaptomind
```

## Verify

1. Start a new Codex session
2. The skill catalog should list "SynaptoMind" with description "Search and save project memory, decisions, and context."
3. Ask "What did we previously decide about this project?" — Codex should load the skill and use MCP tools
4. Ask "hello" — SynaptoMind should NOT be invoked

## How it works

Codex uses progressive disclosure: the model initially sees each skill's name and description, then loads the full `SKILL.md` only when the skill is selected. The routing skill's description is written to trigger on questions about:

- Prior decisions or architecture choices
- Project context or history
- Unresolved work or next steps
- Searching memory for related discussions

It explicitly does **not** trigger on simple greetings or unrelated tasks.

## File structure

```
plugins/synaptomind/
├── .codex-plugin/
│   └── plugin.json          # Plugin metadata
└── skills/
    └── synaptomind/
        └── SKILL.md         # Routing skill instructions
```

## Troubleshooting

**Skill not appearing in catalog:**
- Verify the plugin is installed: `codex plugin list`
- Check that `plugin.json` is valid JSON
- Restart the Codex session

**Skill loads but MCP tools fail:**
- Ensure the SynaptoMind MCP server is running
- Verify the MCP server is configured in Codex (`~/.codex/config.json`)
- Check that the auth token matches

**Skill triggers on unrelated prompts:**
- The skill description may need refinement
- Edit `SKILL.md` frontmatter `description` to be more specific

## Related

- [Secure MCP Tunnel](secure-mcp-tunnel.md) — connect web ChatGPT to a private
  SynaptoMind MCP server without exposing an inbound network port. The plugin
  helps Codex discover an already configured MCP server; it does not configure
  the tunnel.
