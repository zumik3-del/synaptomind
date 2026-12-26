import {
  memorySkillFiles,
  SkillsExtension,
  type SkillCatalog
} from '@modelcontextprotocol/server/ext/skills'
import synaptomindSkill from './skills/synaptomind/SKILL.md' with { type: 'text' }

export function loadSkillCatalog(): Promise<SkillCatalog> {
  return SkillsExtension.load(memorySkillFiles({ 'synaptomind/SKILL.md': synaptomindSkill }), {
    strict: true
  })
}
