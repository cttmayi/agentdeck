<script lang="ts">
  /**
   * **聊天里的「候选技能」卡片**（2026-11，D324）。
   *
   * 使用者：「你先仿照编排生成者在聊天界面生成编排的过程，来实现技能生成者和相关流程」——
   * 所以这张卡与 `ChatWorkflowCandidates.svelte` 同一张图纸：
   *
   *   1. 技能生成者把候选**写成存储的形状**（工作目录 `skills-draft/<技能名>/`），
   *      每轮结束 daemon 预检一次；
   *   2. 聊天里出现这张卡片：**能不能收**、几条支持文件、哪一条不对；
   *   3. 卡片头那颗「收进技能库」⇒ 直接落库（同名先问「覆盖那条吗」）⇒ 跳到技能页。
   *
   * ★★ D327（使用者："都改成卡片，不再在对话顶栏"）：动作就从这里按下去——三张候选卡
   *   现在都自带动作（智能体那张一直是这样，编排那张 D260 搬到顶栏又搬了回来）。
   *   那颗按钮说的是"**这条候选**收不收"，主语是候选本身，所以它该长在候选旁边。
   *
   * 为什么卡片而不是面板：产物是**工作目录里的真文件**，人要看的是"它写成了什么"；
   * 要改就打开目录改，或让模型接着聊。
   */
  import { t } from '../lib/i18n.ts'
  import type { ExecCheckItem, Skill, SkillCandidate } from '../lib/api.ts'
  import { revealPath } from '../lib/file-actions.ts'
  import { showToast } from '../lib/view.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import { adoptCandidate } from '../lib/adopt.ts'
  import CandidateCard from './CandidateCard.svelte'

  export let conversationId = ''
  export let candidates: SkillCandidate[] = []
  /**
   * ★★ D492：这一批候选**从哪来**——决定入库时传什么、以及卡片上要不要标路径。
   *
   * ⚠️ 扫描的**回执**（扫到几个 / 空 / 撞上限）不在这里：那是"一次动作的回执"，
   *   走 toast（在 `Chat.svelte` 里），不在消息流里占一行——留着会跟真正的消息混在一起。
   *   · `draft`（缺省）：`skills-draft/` 里的生成产物，入库传 `dir`（D324 老路，行为不变）；
   *   · `scan`：人点「扫描当前目录」扫出来的，入库传 `path` + `via: 'scan'`，
   *     库名取 frontmatter 的 name。
   */
  export let via: 'draft' | 'scan' = 'draft'
  /** 落库之后（页面负责跳转到技能页并展开那一条）。 */
  export let onadopted: (skill: Skill) => void = () => {}
  /** 把逐项定检问题交给当前助手修改；返回是否已完成并刷新到最新候选。 */
  export let onfix: (prompt: string) => Promise<boolean> = async () => false

  /** 正在收的那一条（`dir`）与它的报错——都在组件里（动作也在这里，状态不该跑两层）。 */
  let busyDir = ''
  let fixingDir = ''
  let hiddenByPath: Record<string, boolean> = {}
  let errorByDir: Record<string, { message: string; items: ExecCheckItem[] }> = {}

  $: visibleCandidates = candidates.filter((candidate) => hiddenByPath[candidate.path] !== true)

  function setHidden(path: string, hidden: boolean): void {
    if (hidden) {
      hiddenByPath = { ...hiddenByPath, [path]: true }
      return
    }
    const next = { ...hiddenByPath }
    delete next[path]
    hiddenByPath = next
  }

  function emptyError(): { message: string; items: ExecCheckItem[] } {
    return { message: '', items: [] }
  }

  /** 刚入库复核出来的问题优先；没有时用扫描/预检时已经算好的结果。 */
  function failureItemsFor(c: SkillCandidate): ExecCheckItem[] {
    const fresh = errorByDir[c.path]?.items ?? []
    return fresh.length > 0 ? fresh : (c.execFailures ?? [])
  }

  function blockingProblems(c: SkillCandidate): SkillCandidate['problems'] {
    return c.problems.filter((problem) => problem.level === 'error')
  }

  function blockingProblemCount(c: SkillCandidate): number {
    return blockingProblems(c).length + failureItemsFor(c).length
  }

  function currentFixPrompt(c: SkillCandidate): string {
    const problems = blockingProblems(c)
    const failures = failureItemsFor(c)
    const lines = [
      ...problems.map((problem) => `- ${problem.message}`),
      ...failures.map((item) => `- ${item.target}：${item.detail}`),
    ]
    if (lines.length === 0) return ''
    if (failures.length > 0) {
      return $t('chat.skFixPrompt', {
        name: c.name,
        path: c.path,
        items: lines.join('\n'),
      })
    }
    return $t('chat.skFixCandidatePrompt', {
      name: c.name,
      path: c.path,
      items: lines.join('\n'),
    })
  }

  function cardError(c: SkillCandidate): string {
    const fresh = errorByDir[c.path]
    if (fresh !== undefined && fresh.message !== '') return fresh.message
    const localCount = c.execFailures?.length ?? 0
    return localCount > 0
      ? $t('chat.skExecCheckFailed', { n: String(localCount) })
      : ''
  }

  /** 打开候选目录（打不开只提示一句，不是"生成失败"）。 */
  async function reveal(absDir: string): Promise<void> {
    try {
      await revealPath(absDir)
    } catch (err) {
      // 打不开文件夹不是"生成失败"，只提示一句（与编排那张卡的「打开目录」同一档）
      showToast(
        $t('chat.skOpenDirFailed', { error: err instanceof Error ? err.message : String(err) }),
      )
    }
  }

  /**
   * **收进技能库**（D324 的动作；D327 从顶栏搬回卡片并改用共用的 `adoptCandidate()`）。
   *
   *   成功 ⇒ 落库 + 重拉技能列表 + 交给页面跳转（一次性意图 `focusIntent('skills', …)`（D330））；
   *   同名 ⇒ 分两种（见下），其余失败照原话显示在**这张卡片**上。
   *
   * ⚠️ 同名的两种情形服务端分得很清：
   *   · `skill_name_installed` ⇒ 库里那条是**从远端/本地装的**，平台**不覆盖外部内容**
   *     （照原话说"改个名字再来"，绝不问"要不要覆盖"——那会把人家的东西换掉）；
   *   · `skill_name_taken` ⇒ 库里那条是**你自己提炼的**，问一句即可原地替换（换内容不换身份）。
   */
  async function adopt(c: SkillCandidate, overwriteId?: string): Promise<void> {
    if (busyDir !== '') return
    // 键用 `path`：扫描可能在不同目录里找到同名技能，光靠 `dir` 会互相覆盖忙碌态
    busyDir = c.path
    errorByDir = { ...errorByDir, [c.path]: emptyError() }
    const out = await adoptCandidate<{ skill: Skill }>({
      conversationId,
      endpoint: 'skill-adopt',
      ...(via === 'scan' ? { path: c.path, via: 'scan' as const } : { dir: c.dir }),
      ...(overwriteId === undefined ? {} : { overwriteId }),
    })
    // 先把忙碌态清掉：下面可能弹确认框，那颗按钮得先恢复（D214：位置与语义都不动）
    busyDir = ''
    if (!out.ok) {
      if (out.code === 'skill_name_taken' && out.existingId !== '') {
        const ok = await askConfirm({
          title: $t('chat.skOverwriteTitle', { name: c.name }),
          message: $t('chat.skOverwriteBody', { name: c.name, n: String(c.files.length) }),
          confirmLabel: $t('chat.skOverwriteConfirm'),
          danger: true,
        })
        if (ok) await adopt(c, out.existingId)
        return
      }
      if (out.code === 'exec_check_failed' && out.items.length > 0) {
        errorByDir = {
          ...errorByDir,
          [c.path]: {
            message: $t('chat.skExecCheckFailed', { n: String(out.items.length) }),
            items: out.items,
          },
        }
      } else {
        // `skill_name_installed` 与其余失败都只是"把原话说给人看"
        errorByDir = { ...errorByDir, [c.path]: { message: out.message, items: [] } }
      }
      return
    }
    // 列表重拉已收进 `adoptCandidate()`（唯一入库入口），这里只负责 toast 与跳页。
    showToast($t('chat.skAdopted', { name: out.body.skill.name }))
    onadopted(out.body.skill)
  }

  async function fix(c: SkillCandidate): Promise<void> {
    if (busyDir !== '' || fixingDir !== '') return
    const hadFreshFailure = (errorByDir[c.path]?.items.length ?? 0) > 0
    const prompt = currentFixPrompt(c)
    if (prompt === '') return
    fixingDir = c.path
    setHidden(c.path, true)
    let accepted = false
    try {
      accepted = await onfix(prompt)
    } finally {
      fixingDir = ''
      setHidden(c.path, false)
    }
    if (accepted && hadFreshFailure) {
      errorByDir = { ...errorByDir, [c.path]: emptyError() }
    }
  }

</script>

{#if visibleCandidates.length > 0}
  <div class="cand-cards" data-sk-candidates>
    {#each visibleCandidates as c (c.path)}
      <CandidateCard
        kind="sk"
        dir={c.dir}
        readyTitle={$t('chat.skReadyTitle', { name: c.name })}
        blockedTitle={$t('chat.skBlockedTitle', { name: c.name })}
        meta={(via === 'scan' ? `\`${c.path}\` · ` : '') + $t('chat.skMeta', {
          lines: String(c.bodyLines),
          n: String(c.files.length),
          // 支持文件只在真有时才列（`skMeta` 里 `{names}` 前面不留空格）
          names:
            c.files.length === 0
              ? ''
              : `（${c.files.slice(0, 3).join('、')}${c.files.length > 3 ? '…' : ''}）`,
        })}
        summary={c.description}
        problems={c.problems}
        busy={busyDir === c.path}
        fixing={fixingDir === c.path}
        error={cardError(c)}
        failureItems={failureItemsFor(c)}
        fixLabel={$t('chat.skFix', { n: String(blockingProblemCount(c)) })}
        fixBusyLabel={$t('chat.skFixing')}
        openDirLabel={$t('chat.skOpenDir')}
        adoptLabel={$t('chat.skAdopt')}
        onopen={() => void reveal(c.absDir)}
        onadopt={() => void adopt(c)}
        onfix={() => void fix(c)}
      />
    {/each}
  </div>
{/if}
