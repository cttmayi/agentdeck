<script lang="ts">
  /**
   * **聊天里的「候选智能体」卡片**（2026-11，D256）。
   *
   * ★★ D327：卡片**外观与结构**已经收进 `CandidateCard.svelte`（三类候选共用一份壳），
   * 这里只剩"智能体这一族的形状与入库策略"。下面那段是当初的图纸，留着对号用。
   *
   * 与「候选编排」卡片（`ChatWorkflowCandidates.svelte`）同一张图纸：
   *   1. 智能体生成者把候选写成**存储的形状**（工作目录 `agent-draft/<岗位名>/`），
   *      每轮结束 daemon 预检一次；
   *   2. 聊天里出现这张卡片：这个人是谁、带几条配套技能、能不能收、哪一条不对；
   *   3. 点「生成智能体」⇒ **直接落库**（建智能体 + 配套技能落成它的独有技能）
   *      ⇒ 跳到智能体编辑页并选中它。
   *
   * 同名不覆盖：库里已有同名智能体时服务端 409——覆盖一条已有的智能体会连带它的
   * 记忆/技能一起换掉，风险不对等，所以这里只把原话说出来，让人改名或先删旧的。
   */
  import { t } from '../lib/i18n.ts'
  import { api, type Agent, type AgentCandidate } from '../lib/api.ts'
  import { showToast } from '../lib/view.ts'
  import { loadAgents } from '../lib/stores.ts'
  import { adoptCandidate } from '../lib/adopt.ts'
  import CandidateCard from './CandidateCard.svelte'

  export let conversationId = ''
  export let candidates: AgentCandidate[] = []
  /** 落库之后（页面负责跳转到智能体编辑页并选中它）。 */
  export let onadopted: (agent: Agent) => void = () => {}

  let busyDir = ''
  let errorByDir: Record<string, string> = {}

  /** 打开候选目录（打不开只提示一句，不是"生成失败"）。 */
  async function reveal(absDir: string): Promise<void> {
    try {
      await api('/api/fs/reveal', { method: 'POST', body: JSON.stringify({ path: absDir }) })
    } catch (err) {
      showToast($t('chat.wfOpenDirFailed', { error: err instanceof Error ? err.message : String(err) }))
    }
  }

  async function adopt(c: AgentCandidate): Promise<void> {
    if (busyDir !== '') return
    busyDir = c.dir
    errorByDir = { ...errorByDir, [c.dir]: '' }
    // ★ D327：发请求 / 认失败那一段走共用的 `adoptCandidate()`
    const out = await adoptCandidate<{ agent: Agent }>({
      conversationId,
      endpoint: 'agent-adopt',
      dir: c.dir,
    })
    busyDir = ''
    if (!out.ok) {
      // ★ 智能体**不做**同名覆盖（覆盖一条已有的会连带它的记忆/技能），照服务端原话说
      errorByDir = { ...errorByDir, [c.dir]: out.message }
      return
    }
    // 写动作成功后界面跟着数据走：先重拉列表，再交给页面跳转
    await loadAgents()
    showToast($t('chat.agentAdopted', { name: out.body.agent.name }))
    onadopted(out.body.agent)
  }

</script>

{#if candidates.length > 0}
  <div class="cand-cards" data-agent-candidates>
    {#each candidates as c (c.dir)}
      <CandidateCard
        kind="agent"
        dir={c.dir}
        readyTitle={$t('chat.agentReadyTitle', { name: c.name })}
        blockedTitle={$t('chat.agentBlockedTitle', { name: c.name })}
        meta={$t('chat.agentMeta', {
          n: String(c.skills.length),
          skills: c.skills.map((s) => s.name).join('、'),
          chars: String(c.instructionsChars),
        })}
        summary={c.instructionsPreview}
        problems={c.problems}
        busy={busyDir === c.dir}
        error={errorByDir[c.dir] ?? ''}
        openDirLabel={$t('chat.wfOpenDir')}
        adoptLabel={$t('chat.agentAdopt')}
        onopen={() => void reveal(c.absDir)}
        onadopt={() => void adopt(c)}
      />
    {/each}
  </div>
{/if}

