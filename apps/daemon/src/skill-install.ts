/**
 * 安装内核：**多条安装路径共用这一份**。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么必须抽出来，而不是在各处各写一遍
 * ══════════════════════════════════════════════════════════════════
 *
 * "同名怎么办"是一条**安全规则**：同名一律拒绝写入，避免"下载顺手覆盖了
 * 你自己的东西"；要替换必须显式说。抽出来之前只有批量那个接口有这条规则，
 * 新加的"从路径安装"如果各写一份，两边迟早会不一致——而那种不一致的表现是
 * "从远端装会被拒、从 GitHub 装会静默覆盖"，属于最难发现的一类。
 *
 * ★ D280：它现在有**三条**调用路径（批量 payload / 从路径或 GitHub / 从 vendor 目录），
 *   而且第三条要在**启动对账**里被调用（随包那两份技能要自动装好）——所以它不能住在
 *   `server.ts`（那会让"启动"依赖"HTTP 服务模块"）。搬到这里之后，"装成什么"只有一处定义。
 */
import { extractSkillMeta } from '@agentdeck/agent-core'
import type { Store } from '@agentdeck/domain'
import { ulid, type Skill, type WorkspaceId } from '@agentdeck/protocol'
import { resolvePayloadEntry } from '@agentdeck/skill-source'

/**
 * 把一批候选写进技能库：**校验 → 同名判 → 落库**。
 *
 * 入参里的 `payload` 是"还没校验过的形状"（可能来自 HTTP 请求体、可能来自本地目录扫描），
 * 所以函数内部一律当成运行时的任意 JSON 处理。
 */
export async function installSkillPayloads(input: {
  store: Store
  workspaceId: WorkspaceId
  payloads: Array<Partial<Skill> & { name?: string }>
  overwrite: boolean
  now: number
}): Promise<{
  installed: Skill[]
  skipped: Array<{ name: string; reason: string; existingSource: string }>
}> {
  const { store, workspaceId, payloads, overwrite, now } = input
  const existing = await store.listSkills(workspaceId)
  const byName = new Map(existing.map((s) => [s.name, s]))
  const installed: Skill[] = []
  const skipped: Array<{ name: string; reason: string; existingSource: string }> = []

  for (const payload of payloads) {
    const name = typeof payload.name === 'string' ? payload.name : ''
    if (name === '') {
      skipped.push({ name: '(空)', reason: 'name 是 skill 的权威标识，不能为空', existingSource: '' })
      continue
    }

    // ══════════════════════════════════════════════════════════════════
    // ★ 在这里过一遍"这确实是一个技能"——两个接口**同一关**
    // ══════════════════════════════════════════════════════════════════
    //
    // 这条校验原来只在"从路径/GitHub 安装"那条路上（`resolvePayloadEntry`），
    // 而批量接口（设置抽屉里那个「安装」）**直接收下**：一个 `body: ''` 的条目
    // 会被原样写进库——装进去的技能永远不会生效，而界面显示"已安装"。
    //
    // 抽到内核里做，是因为"从哪装"不该改变"装成什么"：批量那条路同样要满足
    // 「有 SKILL.md 的内容」「限额之内」。README 上那句"两条路都要过同一关"
    // 在此之前**只对其中一条成立**。
    let validated
    try {
      validated = resolvePayloadEntry({
        name,
        body: typeof payload.body === 'string' ? payload.body : '',
        files: payload.files ?? null,
        // ★ 来源（本地目录）已经 stat 出来的可执行位要让"这确实是脚本"这条信息
        //   跟着落库；不给时 `resolvePayloadEntry` 按扩展名兜底。
        executable: Array.isArray(payload.executable) ? payload.executable : null,
        sourceRef: payload.sourceRef ?? `remote:${name}`,
      })
    } catch (err) {
      skipped.push({
        name,
        existingSource: '',
        reason: err instanceof Error ? err.message : String(err),
      })
      continue
    }

    const clash = byName.get(name)
    if (clash && !overwrite) {
      skipped.push({
        name,
        existingSource: clash.source,
        reason:
          `已有同名 skill（来源：${clash.source}）。` +
          `同名一律拒绝写入，避免"下载顺手覆盖了你自己的东西"；` +
          `确实要替换请显式传 overwrite: true。`,
      })
      continue
    }

    const skill: Skill = {
      // 同名替换时**复用原 id**：否则会留下一条永远没人引用的孤儿记录
      id: (clash?.id ?? payload.id ?? (ulid() as Skill['id'])) as Skill['id'],
      workspaceId,
      name,
      // ★ payload 给了就用 payload 的；没有就从 SKILL.md frontmatter 解析
      //   （作者写的那句用途说明）。都没有才是真的"没有说明"。
      description: payload.description ?? extractSkillMeta(validated.body).description ?? null,
      // 用**校验过的**正文与支持文件，而不是原始入参：规范化（比如 frontmatter
      // 里的 name 与 name 对齐）在 `resolvePayloadEntry` 那边已经做过了
      body: validated.body,
      // 支持文件要落库，否则"装进来了但注入时只有 SKILL.md"——
      // 那种技能是坏的，而且坏得很安静
      ...(Object.keys(validated.files).length > 0 ? { files: validated.files } : {}),
      // ★ 可执行位名单（见 `Skill.executable`）：装进来时从源文件 stat 到的 +
      //   扩展名兜底。少了它，作者 `chmod +x` 过的脚本注入后变回 644。
      ...(validated.executable && validated.executable.length > 0
        ? { executable: validated.executable }
        : {}),
      verdictSchemaVersion: 1,
      // ⚠️ 这里原来写 `allowedActions`（默认 `['comment.create']`）。D40 收口之后
      //    **skill 没有这个字段了**——动作权限一度搬到智能体组，2026-11（D123）又
      //    随整个动作能力退场消失；安装 skill 从头到尾不收、也不写动作配置。
      //    老客户端在 source/payload 或批量条目里传了它会被忽略（不是"装错了"，
      //    只是那一项不再属于 skill）；写回它反而会让实体多出一个协议里没有的键。
      // ★ 缺省是 `remote`：批量这条路本来就是"页面从远端目录下载好交过来"。
      //   把默认值反过来会让"下载来的"默认冒充"使用者自有的"，而 FR-AGENT-10
      //   正是靠这个字段判断"本地内容会不会因远端变化而改变"。
      //   显式声明 `local` 的调用方（从本地路径/GitHub 装的）不受影响。
      source: payload.source === 'local' ? 'local' : 'remote',
      sourceRef: payload.sourceRef ?? null,
      // 版本如实落库：界面靠它判断"已安装 / 可更新"
      version: payload.version ?? null,
      createdAt: clash?.createdAt ?? now,
      updatedAt: now,
    }
    await store.insertSkill(skill)
    byName.set(name, skill)
    installed.push(skill)
  }

  return { installed, skipped }
}

