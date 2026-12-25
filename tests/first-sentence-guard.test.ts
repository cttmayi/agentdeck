import assert from 'node:assert/strict'
import { parse, resolve } from 'node:path'
import { describe, test } from 'node:test'
// @ts-expect-error 本地 .mjs 规则没有单独生成声明文件
import { normalize } from '../tools/lint/rules/first-sentence.mjs'

describe('first-sentence 规则路径归一化', () => {
  test('不依赖本机 checkout 目录名，GitHub Runner 的路径也能归一到仓库相对路径', () => {
    const root = resolve(parse(process.cwd()).root, 'ci', 'agentdeck', 'agentdeck')
    const filename = resolve(root, 'packages', 'agent-core', 'src', 'first-sentence.ts')

    assert.equal(normalize(filename, root), 'packages/agent-core/src/first-sentence.ts')
  })
})
