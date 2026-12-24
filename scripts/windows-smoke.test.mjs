import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import {
  listingFailures,
  revealConstraintFailures,
  windowsDaemonArgs,
  windowsWatchSource,
} from './windows-smoke.mjs'

test('Windows 冒烟 daemon 使用隔离目录且不打开浏览器', () => {
  const args = windowsDaemonArgs({ root: 'C:\\smoke root & 目录', port: 4599, executable: 'C:\\node.exe' })
  assert.ok(args.includes('--no-open'))
  assert.ok(args.includes(path.join('C:\\smoke root & 目录', 'data')))
  assert.ok(args.includes(path.join('C:\\smoke root & 目录', 'workspaces')))
  assert.ok(args.includes('--runtime-key'))
  assert.ok(args.includes('generic'))
})

test('Windows 冒烟监听使用真实递归事件且按整组提交', () => {
  assert.deepEqual(windowsWatchSource('C:\\watch & 目录'), {
    kind: 'directory',
    root: 'C:\\watch & 目录',
    include: ['**/*.txt'],
    actions: ['added', 'changed', 'removed'],
    groupBy: 'all',
    settleMs: 300,
  })
})

test('目录列表校验发现路径偏差与缺失项', () => {
  const root = path.join('C:\\temp', '目录 & parent')
  const listing = {
    path: root,
    entries: [{ name: 'child & 目录', path: path.join(root, 'child & 目录'), kind: 'dir' }],
  }
  assert.deepEqual(listingFailures(listing, root, 'child & 目录'), [])
  assert.match(listingFailures({ ...listing, path: 'C:\\wrong' }, root, 'child & 目录')[0], /当前路径/)
  assert.match(listingFailures(listing, root, 'missing')[0], /没有出现/)
})

test('Explorer 必须新建窗口，并把开关与目录拆成两个参数', () => {
  const dir = 'C:\\目录 & space\\target'
  assert.deepEqual(
    revealConstraintFailures({ command: 'explorer.exe', args: ['/n,', dir] }, dir),
    [],
  )
  assert.match(
    revealConstraintFailures({ command: 'explorer.exe', args: [dir] }, dir)[0],
    /新建窗口/,
  )
  assert.match(
    revealConstraintFailures({ command: 'cmd.exe', args: ['/c', 'start', dir] }, dir)[0],
    /explorer\.exe/,
  )
})
