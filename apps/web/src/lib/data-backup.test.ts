import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchDataBackup } from './data-backup.ts'

test('下载数据备份时保留服务端文件名', async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(new Blob(['backup']), {
      status: 200,
      headers: {
        'content-type': 'application/gzip',
        'content-disposition': 'attachment; filename="agentdeck-data-0.9.6.tar.gz"',
      },
    })
  const downloaded = await fetchDataBackup(fetchImpl)
  assert.equal(downloaded.filename, 'agentdeck-data-0.9.6.tar.gz')
  assert.equal(await downloaded.blob.text(), 'backup')
})

test('下载数据备份时透出 daemon 的中文原因', async () => {
  const fetchImpl: typeof fetch = async () =>
    new Response(JSON.stringify({ error: '仍有任务在运行' }), {
      status: 409,
      headers: { 'content-type': 'application/json' },
    })
  await assert.rejects(() => fetchDataBackup(fetchImpl), /仍有任务在运行/)
})
