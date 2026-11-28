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
  import { ApiError, api, type Skill, type SkillCandidate } from '../lib/api.ts'
  import { showToast } from '../lib/view.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import { loadSkills } from '../lib/stores.ts'

  export let conversationId = ''
  export let candidates: SkillCandidate[] = []
  /** 落库之后（页面负责跳转到技能页并展开那一条）。 */
  export let onadopted: (skill: Skill) => void = () => {}

  /** 正在收的那一条（`dir`）与它的报错——都在组件里（动作也在这里，状态不该跑两层）。 */
  let busyDir = ''
  let errorByDir: Record<string, string> = {}

  const errorsOf = (c: SkillCandidate) => c.problems.filter((p) => p.level === 'error')
  const warnsOf = (c: SkillCandidate) => c.problems.filter((p) => p.level === 'warn')

  /**
   * **收进技能库**（D324 的动作，D327 从顶栏搬回卡片，逻辑原样搬过来）。
   *
   *   成功 ⇒ 落库 + 重拉技能列表 + 交给页面跳转（一次性意图 `skillReturn`）；
   *   同名 ⇒ 把服务端的 `409 + { code, existing }` 翻译成**确认框**；
   *   失败 ⇒ 错误显示在**这张卡片**上。
   *
   * ⚠️ 同名的两种情形服务端分得很清（`skill_name_installed` / `skill_name_taken`）：
   *   前者是"库里那条是从远端/本地装的"，平台**不覆盖外部内容**（改名字再来）；
   *   后者是"你自己的一条"，问一句即可原地替换。
   */
  async function adopt(c: SkillCandidate, overwrite?: { existingId: string }): Promise<void> {
    if (busyDir !== '') return
    busyDir = c.dir
    errorByDir = { ...errorByDir, [c.dir]: '' }
    try {
      const out = await api<{ skill: Skill }>(
        `/api/conversations/${encodeURIComponent(conversationId)}/skill-adopt`,
        {
          method: 'POST',
          body: JSON.stringify({
            dir: c.dir,
            ...(overwrite === undefined ? {} : { overwrite: true, existingId: overwrite.existingId }),
          }),
        },
      )
      // 写动作成功后界面跟着数据走：先重拉技能列表，再交给页面跳转
      await loadSkills()
      showToast($t('chat.skAdopted', { name: out.skill.name }))
      onadopted(out.skill)
    } catch (err) {
      const body =
        err instanceof ApiError && err.status === 409
          ? (err.body as {
              code?: unknown
              existing?: { id?: unknown; name?: unknown; source?: unknown }
            } | null)
          : null
      if (body?.code === 'skill_name_installed') {
        errorByDir = { ...errorByDir, [c.dir]: err instanceof Error ? err.message : String(err) }
        return
      }
      if (body?.code === 'skill_name_taken' && typeof body.existing?.id === 'string') {
        const existingId = body.existing.id
        const ok = await askConfirm({
          title: $t('chat.skOverwriteTitle', { name: c.name }),
          message: $t('chat.skOverwriteBody', { name: c.name, n: String(c.files.length) }),
          confirmLabel: $t('chat.skOverwriteConfirm'),
          danger: true,
        })
        if (ok) {
          busyDir = ''
          await adopt(c, { existingId })
          return
        }
        return
      }
      errorByDir = { ...errorByDir, [c.dir]: err instanceof Error ? err.message : String(err) }
    } finally {
      busyDir = ''
    }
  }

  async function reveal(absDir: string): Promise<void> {
    try {
      await api('/api/fs/reveal', { method: 'POST', body: JSON.stringify({ path: absDir }) })
    } catch (err) {
      // 打不开文件夹不是"生成失败"，只提示一句（与编排那张卡的「打开目录」同一档）
      showToast(
        $t('chat.skOpenDirFailed', { error: err instanceof Error ? err.message : String(err) }),
      )
    }
  }
</script>

{#if candidates.length > 0}
  <div class="sk-candidates" data-sk-candidates>
    {#each candidates as c (c.dir)}
      {@const errors = errorsOf(c)}
      {@const warns = warnsOf(c)}
      {@const blocked = errors.length > 0}
      <section class="sk-card" class:blocked data-sk-candidate={c.dir}>
        <header class="sk-card-head">
          <span class="sk-card-title ellipsis" data-sk-candidate-name>
            {blocked
              ? $t('chat.skBlockedTitle', { name: c.name })
              : $t('chat.skReadyTitle', { name: c.name })}
          </span>
          <span class="spacer"></span>
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            data-sk-open-dir
            onclick={() => void reveal(c.absDir)}
          >{$t('chat.skOpenDir')}</button>
          <!-- ★ D327：动作在这一条候选旁边；校验有**确定错**时置灰，原因写在 `title` 里 -->
          <button
            type="button"
            class="btn btn--primary btn--sm"
            data-sk-adopt={c.dir}
            disabled={blocked || busyDir !== ''}
            title={blocked ? errors[0]?.message ?? '' : ''}
            onclick={() => void adopt(c)}
          >{busyDir === c.dir ? $t('common.saving') : $t('chat.skAdopt')}</button>
        </header>
        <p class="sk-card-meta" data-sk-candidate-meta>
          {$t('chat.skMeta', {
            lines: String(c.bodyLines),
            n: String(c.files.length),
            // 支持文件只在真有时才列（`skMeta` 里 `{names}` 前面不留空格）
            names:
              c.files.length === 0
                ? ''
                : `（${c.files.slice(0, 3).join('、')}${c.files.length > 3 ? '…' : ''}）`,
          })}
        </p>
        {#if c.description !== ''}
          <p class="sk-card-summary faint fs-xs">{c.description}</p>
        {/if}
        {#if errors.length > 0 || warns.length > 0}
          <ul class="sk-problems" data-sk-problems>
            {#each errors as p}
              <li class="sk-problem bad">✗ {p.message}</li>
            {/each}
            {#each warns as p}
              <li class="sk-problem faint">· {p.message}</li>
            {/each}
          </ul>
        {/if}
        {#if (errorByDir[c.dir] ?? '') !== ''}
          <p class="notice bad" data-sk-adopt-error>{errorByDir[c.dir]}</p>
        {/if}
      </section>
    {/each}
  </div>
{/if}

<style>
  /* 卡片就挂在消息流末尾：与工具行同一档（不是 agent 气泡），所以左对齐、无气泡底 */
  .sk-candidates {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    margin: var(--sp-3) 0;
  }

  .sk-card {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
    padding: var(--sp-3);
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    min-width: 0;
  }

  .sk-card.blocked {
    border-color: var(--line-strong);
    background: var(--surface-2);
  }

  .sk-card-head {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
  }

  .sk-card-head .spacer {
    flex: 1 1 auto;
  }

  .sk-card-title {
    font-size: var(--fs-sm);
    font-weight: 600;
    color: var(--text);
    min-width: 0;
  }

  .sk-card-meta {
    margin: 0;
    font-size: var(--fs-xs);
    color: var(--text-dim);
  }

  .sk-card-summary {
    margin: 0;
  }

  .sk-problems {
    margin: 0;
    padding: 0;
    list-style: none;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--fs-xs);
  }

  .sk-problem.bad {
    color: var(--bad);
  }
</style>
