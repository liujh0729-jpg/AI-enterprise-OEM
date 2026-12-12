import assert from 'node:assert/strict'
import test from 'node:test'
import { assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'
import { centerTools, onlineTools } from '../../src/knowledge/index.ts'
import { knowledgeTools } from '../../src/knowledge/knowledge-tools.ts'
import { securityTools } from '../../src/knowledge/security-tools.ts'

const tools = [
  ...knowledgeTools({}),
  ...securityTools({}),
  ...onlineTools({}),
  ...centerTools({}),
]
const byName = new Map(tools.map((tool) => [tool.name, tool]))

test('所有知识库工具注册对象根 JSON Schema', () => {
  assert.equal(tools.length, 20)
  assert.equal(byName.size, tools.length)
  for (const tool of tools) {
    assert.equal(tool.parameters.type, 'object', tool.name)
    assert.equal(typeof tool.parameters.properties, 'object', tool.name)
    assert.ok(tool.parameters.required === undefined || Array.isArray(tool.parameters.required), tool.name)
    assertSupportedJsonSchema(tool.parameters)
    assert.equal(tool.output.schema.type, 'string', tool.name)
    assertSupportedJsonSchema(tool.output.schema)
  }
})

test('工具参数 required 注解生成准确的 required 数组', () => {
  const expected = {
    knowledge_search: ['query'],
    knowledge_read: ['id'],
    knowledge_timeline: [],
    tool_catalog_search: ['query'],
    security_binary_inspect: ['file'],
    security_disassemble: ['file', 'arch'],
    knowledge_online_status: [],
    knowledge_online_search: ['query'],
    knowledge_online_ask: ['question'],
    knowledge_service_download: [],
    knowledge_center_status: [],
    knowledge_platform_sync: [],
    knowledge_internal_sync: [],
    knowledge_industry_catalog: [],
    knowledge_industry_download: ['packId'],
  }
  for (const [name, required] of Object.entries(expected)) {
    assert.deepEqual(byName.get(name).parameters.required ?? [], required, name)
  }
  const arch = byName.get('security_disassemble').parameters.properties.arch
  assert.equal(arch.type, 'string')
  assert.deepEqual(arch.enum, ['x86', 'x64', 'arm', 'thumb', 'arm64'])
})

test('缺失必填参数在执行工具主体前被拒绝', async () => {
  for (const name of ['knowledge_search', 'knowledge_read', 'tool_catalog_search', 'security_binary_inspect', 'security_disassemble', 'knowledge_online_search', 'knowledge_online_ask']) {
    await assert.rejects(
      () => byName.get(name).execute({}, { signal: new AbortController().signal }),
      (error) => error.name === 'ToolArgsError' && error.code === 'INVALID_ARGS',
      name,
    )
  }
})

test('枚举与参数类型违反 schema 时在执行工具主体前被拒绝', async () => {
  await assert.rejects(
    () => byName.get('security_disassemble').execute({ file: 'sample.bin', arch: 'mips' }, { signal: new AbortController().signal }),
    (error) => error.name === 'ToolArgsError' && error.code === 'INVALID_ARGS',
  )
})
