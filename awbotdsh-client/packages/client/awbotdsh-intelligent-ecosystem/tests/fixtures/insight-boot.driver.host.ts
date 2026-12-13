#!/usr/bin/env node
/** REAL-composition driver: boots the shipped web profile through the Loader and records registered surfaces. */

import { writeFile } from 'node:fs/promises'
import { resolveConfigPath } from '@deepseek-ai/dsh-app-boot'
import { bootProductionProfile } from '../../../../test-support/loader-smoke/tests/fixtures/production-profile.ts'

const configPath = process.argv[2]
if (configPath === undefined) throw new Error('insight boot driver requires a config path')

const ctx = await bootProductionProfile({
  binName: 'insight-boot-e2e',
  profile: 'headless',
  overlayPaths: [resolveConfigPath(configPath, undefined)],
})

try {
  const tools = ctx.get('tools')
  const skills = ctx.get('skills')
  const report = {
    tools: tools === undefined ? [] : tools.getAll().map(definition => definition.name),
    skills: skills === undefined ? [] : (await skills.list()).map((skill: { name: string }) => skill.name),
    services: Object.fromEntries(['webServer', 'credentials', 'llm', 'web', 'agentDefaultModel', 'tools', 'skills'].map(name => [name, ctx.get(name) !== undefined])),
  }
  await writeFile('insight-boot.json', `${JSON.stringify(report, null, 2)}\n`, 'utf8')
} finally {
  await ctx.fiber.dispose()
}
