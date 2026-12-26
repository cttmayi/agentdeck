import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import {
  clearSignInReturn,
  peekSignInReturn,
  setSignInReturn,
  takeSignInReturn,
} from './sign-in-return.ts'

describe('登录后返回来源页面', () => {
  beforeEach(() => clearSignInReturn())

  test('来源可以预览，成功后读一次即清空', () => {
    setSignInReturn('install-remote')
    assert.equal(peekSignInReturn(), 'install-remote')
    assert.equal(takeSignInReturn(), 'install-remote')
    assert.equal(peekSignInReturn(), null)
    assert.equal(takeSignInReturn(), null)
  })

  test('中途离开登录页时清空，避免下次普通登录被带到别处', () => {
    setSignInReturn('install-remote')
    clearSignInReturn()
    assert.equal(takeSignInReturn(), null)
  })
})
