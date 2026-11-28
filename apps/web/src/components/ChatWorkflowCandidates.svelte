<script lang="ts">
  /**
   * **聊天里的「候选编排」卡片**（2026-11，D255）。
   *
   * 使用者定的流程：
   *   1. 编排生成者把候选**写成存储的形状**（工作目录 `workflow-draft/<名字>/`），
   *      每轮结束 daemon 预检一次；
   *   2. 聊天里出现这张卡片：**能不能收**、几个人、哪一条不对；
   *   3. 卡片头那颗「收进编排库」⇒ **直接保存**（无中间确认面板）⇒ 跳到编排编辑页；
   *      同名 ⇒ 先问「覆盖那条吗」（并写明覆盖会替换什么）。
   *
   * ★★ D327（使用者："都改成卡片，不再在对话顶栏"）：**动作回到卡片里**。
   *   走过一段弯路：D255 先在卡片里，D260 搬到对话顶栏（"卡片会被后一轮对话挤上去"），
   *   D324 又给技能加了一颗顶栏的——于是三处同族功能长成两副样子（智能体的那颗一直
   *   在卡片里，编排与技能的在顶栏）。使用者现在定了统一方向：**都在卡片里**。
   *   为什么这个方向对：那颗按钮说的是"**这条候选**收不收"，主语是候选本身；
   *   卡片本来就在候选旁边，跟着卡片一起滚走一点不碍事——反过来，顶栏那颗离候选
   *   隔着一整片消息区，人还得回想"顶栏那颗说的是哪一条"。
   *   由此也不再需要"没有候选时置灰"：动作只在候选存在时存在（按条件出现）。
   *
   * 为什么卡片而不是面板：产物是**工作目录里的真文件**，人要看的是"它写成了什么"；
   * 面板里再摆一份可改的文本，两份就会分叉（D245 把编辑器做成"直接改文件"是同一条理由）。
   * 要改 ⇒ 打开目录改，或让模型接着聊。
   */
  import { t } from '../lib/i18n.ts'
  import { api, type Workflow, type WorkflowCandidate } from '../lib/api.ts'
  import { showToast } from '../lib/view.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import { loadWorkflows } from '../lib/stores.ts'
  import { adoptCandidate } from '../lib/adopt.ts'
  import CandidateCard from './CandidateCard.svelte'

  export let conversationId = ''
  export let candidates: WorkflowCandidate[] = []
  /** 落库之后（页面负责跳转到编排编辑页并选中它）。 */
  export let onadopted: (workflow: Workflow) => void = () => {}

  /** 正在收的那一条（`dir`）与它的报错——都在组件里（动作也在这里，状态不该跑两层）。 */
  let busyDir = ''
  let errorByDir: Record<string, string> = {}

  /** 打开候选目录（打不开只提示一句，不是"生成失败"）。 */
  async function reveal(absDir: string): Promise<void> {
    try {
      await api('/api/fs/reveal', { method: 'POST', body: JSON.stringify({ path: absDir }) })
    } catch (err) {
      // 打不开文件夹不是"生成失败"，只提示一句（与智能体页的「打开目录」同一档）
      showToast($t('chat.wfOpenDirFailed', { error: err instanceof Error ? err.message : String(err) }))
    }
  }

  /**
   * **收进编排库**（D255 的动作；D327 从顶栏搬回卡片并改用共用的 `adoptCandidate()`）。
   *
   *   · 成功 ⇒ 直接入库、重拉列表、交给页面跳转（一次性意图 `focusIntent('workflows', …)`（D330））；
   *   · 同名 ⇒ 把服务端的 409 翻译成**确认框**（写明覆盖会换掉什么），确认后带 `existingId` 重发；
   *   · 其余失败 ⇒ 错误显示在**这张卡片**上（人一眼看得出是哪条候选、卡在哪）。
   *
   * ⚠️ 这正是三种候选里**唯一允许覆盖**的一族：编排的代码是"这一条编排本身"，
   *   覆盖就是换掉这次生成出来的东西（会连带它的内建智能体，所以确认框要念出来）。
   */
  async function adopt(c: WorkflowCandidate, overwriteId?: string): Promise<void> {
    if (busyDir !== '') return
    busyDir = c.dir
    errorByDir = { ...errorByDir, [c.dir]: '' }
    const out = await adoptCandidate<{ workflow: Workflow }>({
      conversationId,
      endpoint: 'workflow-adopt',
      dir: c.dir,
      ...(overwriteId === undefined ? {} : { overwriteId }),
    })
    // 先把忙碌态清掉：下面可能弹确认框，那颗按钮得先恢复（D214：位置与语义都不动）
    busyDir = ''
    if (!out.ok) {
      if (out.code === 'workflow_name_taken' && out.existingId !== '') {
        const ok = await askConfirm({
          title: $t('chat.wfOverwriteTitle', { name: c.name }),
          message: $t('chat.wfOverwriteBody', { name: c.name, n: String(c.agents.length) }),
          confirmLabel: $t('chat.wfOverwriteConfirm'),
          danger: true,
        })
        if (ok) await adopt(c, out.existingId)
        return
      }
      errorByDir = { ...errorByDir, [c.dir]: out.message }
      return
    }
    // 写动作成功后界面跟着数据走：先重拉列表，再交给页面跳转
    await loadWorkflows()
    showToast($t('chat.wfAdopted', { name: out.body.workflow.name }))
    onadopted(out.body.workflow)
  }

</script>

{#if candidates.length > 0}
  <div class="cand-cards" data-wf-candidates>
    {#each candidates as c (c.dir)}
      <CandidateCard
        kind="wf"
        dir={c.dir}
        readyTitle={$t('chat.wfReadyTitle', { name: c.name })}
        blockedTitle={$t('chat.wfBlockedTitle', { name: c.name })}
        meta={$t('chat.wfMeta', {
          n: String(c.agents.length),
          names: c.agents.map((a) => a.name).join('、'),
          lines: String(c.codeLines),
        })}
        summary={c.summary}
        problems={c.problems}
        busy={busyDir === c.dir}
        error={errorByDir[c.dir] ?? ''}
        openDirLabel={$t('chat.wfOpenDir')}
        adoptLabel={$t('chat.wfAdopt')}
        onopen={() => void reveal(c.absDir)}
        onadopt={() => void adopt(c)}
      />
    {/each}
  </div>
{/if}

