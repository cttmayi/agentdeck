import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { access, chmod, constants as fsConstants, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { startDaemon } from './server.ts'
import { cleanup, makeTempDir } from './testing/tmp.ts'

/**
 * **智能体生成者整条链**（2026-11，D256）——与 D255（编排）同一张图纸，端到端钉四件事：
 *
 *   ① **资料引用**：平台管理者直接引用随包资料与现场清单，不把它们复制进工作目录；
 *   ② **预检**：出现候选（`agent-draft/<岗位名>/`）时，独立候选接口返回 `agentCandidates`；
 *   ③ **入库**：`POST …/agent-adopt` 建智能体 + 把配套技能落成它的**独有技能**；
 *   ④ **同名不覆盖 + 只有生成者的对话能入库**：409 / 400，两句原话都要说清楚。
 *
 * 为什么走真 HTTP：价值的全部在"落盘 → 预检 → 入库"能接上——单测每段都绿而中间断开，
 * 正是本仓库最常见的那类缺陷。
 */

async function writeCandidate(workDir: string, dirName: string): Promise<void> {
  const base = join(workDir, 'agent-draft', dirName)
  await mkdir(join(base, 'skills', 'meeting-notes-format'), { recursive: true })
  await writeFile(
    join(base, 'agent.json'),
    JSON.stringify({ name: dirName, runtimeKey: 'default' }),
    'utf8',
  )
  await writeFile(
    join(base, 'instructions.md'),
    '你是会议纪要助理。\n\n## 边界（不能碰）\n- 只在工作目录里读写文件。\n',
    'utf8',
  )
  // ★ D393：配套技能带一份脚本（支持文件以前会被丢掉）
  await mkdir(join(base, 'skills', 'meeting-notes-format', 'scripts'), { recursive: true })
  await writeFile(
    join(base, 'skills', 'meeting-notes-format', 'scripts', 'pick.mjs'),
    'console.log("pick")\n',
    'utf8',
  )
  await writeFile(
    join(base, 'skills', 'meeting-notes-format', 'scripts', 'run.sh'),
    '#!/bin/sh\necho hi\n',
    'utf8',
  )
  /*
   * ★★ D536：自带的 subagent 定义（两种扩展名各一个）——以前这一节候选根本不读，
   *   pstack 那类"把分工写在定义里"的智能体搬过来会悄悄少一半。
   */
  await mkdir(join(base, 'agents'), { recursive: true })
  await writeFile(
    join(base, 'agents', 'poteto-agent.toml'),
    'name = "poteto-agent"\ndescription = "夹具：codex 读的那一份"\n',
    'utf8',
  )
  await writeFile(
    join(base, 'agents', 'comment-sicko.md'),
    '---\nname: comment-sicko\ndescription: 夹具：claude 读的那一份\n---\n正文\n',
    'utf8',
  )
  await chmod(join(base, 'skills', 'meeting-notes-format', 'scripts', 'run.sh'), 0o755)
  await writeFile(
    join(base, 'skills', 'meeting-notes-format', 'SKILL.md'),
    [
      '---',
      'name: meeting-notes-format',
      'description: 会议纪要的固定形状（探针夹具）',
      '---',
      '',
      '# 纪要格式',
      '',
      '结论 → 待办 → 未决。',
    ].join('\n'),
    'utf8',
  )
}

describe('★ D256：平台管理者生成智能体（资料引用 → 候选预检 → 生成智能体）', () => {
  test('★★ 一条链走通：资料可引用、候选在、入库成、同名 409、非生成者 400', async () => {
    const dataDir = await makeTempDir('agent-autogen')
    const workRoot = await makeTempDir('agent-autogen-work')
    const daemon = await startDaemon({
      dataDir,
      port: 0,
      fsync: false,
      runtimeKey: 'generic',
      workRoot,
      backend: {
        key: 'generic',
        protocol: 'stream-json',
        rejectDetectable: false,
        async probe() {
          return { available: true, command: 'fake', cliVersion: '0.0.0-fake' }
        },
        async execute() {
          return { async *[Symbol.asyncIterator]() {}, sessionId: null, exitCode: 0 }
        },
      } as never,
      onWarn: () => {},
      onInfo: () => {},
    })
    try {
      const agents = (await (await fetch(`${daemon.url}/api/agents`)).json()) as {
        agents: Array<{ id: string; name: string; instructions?: string }>
      }
      const maker = agents.agents.find((a) => a.name === '平台管理者')
      assert.ok(maker, '启动对账应当建出「平台管理者」')
      // ① 身份只留"先看现场与资料"的指针（具体路径由每轮上下文直接引用）
      assert.ok(
        (maker.instructions ?? '').includes('「现场清单」绝对路径'),
        '身份里要告诉管理者每轮会提供现场清单',
      )
      assert.ok(
        (maker.instructions ?? '').includes('「资料根目录」下的 `platform/README.md`'),
        '身份里要告诉管理者每轮会提供资料根目录',
      )
      assert.ok(
        !(maker.instructions ?? '').includes('agent-draft.md'),
        '身份里不该再教旧的岗位卡 md 写法',
      )

      const created = (await (
        await fetch(`${daemon.url}/api/conversations`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ agentId: maker.id, text: '' }),
        })
      ).json()) as {
        conversation: { id: string; workDir: string | null; workspaceId: string }
      }
      const convId = created.conversation.id
      /*
       * ★ D496：目录名是创建时间戳，**拼不出来**——用接口回给的那个。
       *   （改名前这里写的是 `join(workRoot, `chat-${convId}`)`。）
       */
      const convDir = created.conversation.workDir
      assert.ok(convDir, '对话必须带一个工作目录（D496 之后自动目录也落库）')
      const turn = await fetch(`${daemon.url}/api/conversations/${convId}/turns`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: '帮我把会议纪要写成一份岗位' }),
      })
      assert.equal(turn.status, 202)

      // ① 资料与现场清单直接引用；平台管理者的工作目录不复制 material/
      const workDir = convDir
      assert.equal(existsSync(join(workDir, 'material')), false, '平台管理者不复制资料包')
      const available = join(
        dataDir,
        'runtime',
        'platform-manager',
        created.conversation.workspaceId,
        'available.md',
      )
      assert.ok(existsSync(available), '现场清单应直接写到平台运行目录')
      assert.match(await readFile(available, 'utf8'), /已有对象/)

      // ② 候选 → 独立候选接口（消息详情不再携带目录扫描结果）
      await writeCandidate(workDir, '会议纪要助理')
      const detail = (await (await fetch(`${daemon.url}/api/conversations/${convId}`)).json()) as Record<string, unknown>
      assert.equal('agentCandidates' in detail, false)
      const candidates = ((await (
        await fetch(`${daemon.url}/api/conversations/${convId}/agent-candidates`)
      ).json()) as { candidates: Array<Record<string, unknown>> }).candidates
      assert.equal(candidates.length, 1)
      assert.equal(candidates[0]?.['name'], '会议纪要助理')
      assert.equal((candidates[0]?.['skills'] as unknown[]).length, 1)
      assert.equal((candidates[0]?.['problems'] as unknown[]).length, 0, '这条候选应当是干净的')
      // ★★ D536：自带 subagent 定义进了预检（卡片上要看得见"带了哪几个"）
      assert.deepEqual(
        ((candidates[0]?.['subagents'] as Array<{ fileName: string }>).map((s) => s.fileName)).sort(),
        ['comment-sicko.md', 'poteto-agent.toml'],
      )

      // ③ 入库
      const adopt = await fetch(`${daemon.url}/api/conversations/${convId}/agent-adopt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir: '会议纪要助理' }),
      })
      const adoptBody = await adopt.text()
      assert.equal(adopt.status, 201, adoptBody)
      const adopted = JSON.parse(adoptBody) as {
        agent: { id: string; name: string; runtimeKey: string }
        exclusiveNames: string[]
        subagentFiles: string[]
      }
      assert.equal(adopted.agent.name, '会议纪要助理')
      assert.equal(adopted.agent.runtimeKey, 'default')
      assert.deepEqual(adopted.exclusiveNames, ['meeting-notes-format'], '配套技能落成独有技能')
      assert.deepEqual(
        [...adopted.subagentFiles].sort(),
        ['comment-sicko.md', 'poteto-agent.toml'],
        '★★ D536：自带 subagent 定义要跟着落库',
      )
      // 库里那条的形状：agents/<名字>/…（与工作区智能体同形）
      const agentFiles = await (await fetch(`${daemon.url}/api/agents/${adopted.agent.id}`)).json() as {
        instructions?: string
        memoryEnabled?: boolean
      }
      assert.ok((agentFiles.instructions ?? '').includes('边界'), '指令原样存进库里')
      const exclusive = (await (
        await fetch(`${daemon.url}/api/agents/${adopted.agent.id}/skills`)
      ).json()) as { skills?: Array<{ name: string }> }
      assert.deepEqual(
        (exclusive.skills ?? []).map((s) => s.name),
        ['meeting-notes-format'],
        '独有技能读得回来',
      )
      /*
       * ★★ D393：脚本真的落到了磁盘上（`agents/<名字>/skills/<技能名>/scripts/…`）。
       * 以前 `writeExclusiveSkill` 只写 body ⇒ 生成者写了脚本也白写，而且没人报错。
       */
      // 平台成员也在 agents/ 里 ⇒ 按 agent.json 的 id 找那一条（目录名是名字的 slug）
      const agentDirs = await readdir(join(dataDir, 'agents'))
      let adoptedDir: string | null = null
      for (const d of agentDirs) {
        try {
          const rec = JSON.parse(await readFile(join(dataDir, 'agents', d, 'agent.json'), 'utf8')) as {
            id?: string
          }
          if (rec.id === adopted.agent.id) adoptedDir = d
        } catch {
          continue
        }
      }
      assert.ok(adoptedDir !== null, `刚建的智能体目录要在 agents/ 里（现有：${agentDirs.join('、')}）`)
      const skillDirOnDisk = join(
        dataDir,
        'agents',
        adoptedDir,
        'skills',
        'meeting-notes-format',
      )
      assert.equal(
        await readFile(join(skillDirOnDisk, 'scripts', 'pick.mjs'), 'utf8'),
        'console.log("pick")\n',
        '★ 配套技能里的脚本要跟着入库（智能体放得了脚本）',
      )
      // .sh 还要带可执行位（D388 的那条规则在这里同样生效）
      if (process.platform !== 'win32') {
        await access(join(skillDirOnDisk, 'scripts', 'run.sh'), fsConstants.X_OK)
      }
      /*
       * ★★ D536：自带 subagent 定义落到 `agents/<目录>/agents/`（与安装路径 D530 同一处，
       * run 时由执行器按扩展名分流注入受管 home）。
       */
      assert.equal(
        await readFile(
          join(dataDir, 'agents', adoptedDir, 'agents', 'poteto-agent.toml'),
          'utf8',
        ),
        'name = "poteto-agent"\ndescription = "夹具：codex 读的那一份"\n',
        'subagent 定义要原样落库（内容不改写）',
      )
      assert.ok(
        existsSync(join(dataDir, 'agents', adoptedDir, 'agents', 'comment-sicko.md')),
        '两扩展名都要落',
      )

      // ④ 同名：409（不覆盖已有的智能体）
      const again = await fetch(`${daemon.url}/api/conversations/${convId}/agent-adopt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ dir: '会议纪要助理' }),
      })
      assert.equal(again.status, 409)
      const conflict = (await again.json()) as { code?: string; error?: string }
      assert.equal(conflict.code, 'agent_name_taken')
      assert.ok((conflict.error ?? '').includes('改个名'), '要说清怎么办：改名或先删旧的')

      // ④ 非生成者的对话：400
      const other = agents.agents.find((a) => a.name === '助手')
      assert.ok(other)
      const otherConv = (await (
        await fetch(`${daemon.url}/api/conversations`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ agentId: other.id, text: '' }),
        })
      ).json()) as { conversation: { id: string } }
      const denied = await fetch(
        `${daemon.url}/api/conversations/${otherConv.conversation.id}/agent-adopt`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ dir: '会议纪要助理' }),
        },
      )
      assert.equal(denied.status, 400)
      assert.equal(((await denied.json()) as { code?: string }).code, 'agent_adopt_not_maker')

      // 收尾：确认没有把"没有候选"的对话误判成有候选
      const otherDetail = (await (
        await fetch(`${daemon.url}/api/conversations/${otherConv.conversation.id}`)
      ).json()) as Record<string, unknown>
      assert.equal('agentCandidates' in otherDetail, false)
      const otherCandidates = ((await (
        await fetch(`${daemon.url}/api/conversations/${otherConv.conversation.id}/agent-candidates`)
      ).json()) as { candidates: unknown[] }).candidates
      assert.equal(otherCandidates.length, 0)
    } finally {
      await daemon.close()
      await cleanup(dataDir)
      await cleanup(workRoot)
    }
  })
})
