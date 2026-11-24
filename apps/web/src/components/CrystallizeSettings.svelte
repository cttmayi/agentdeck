<script lang="ts">
  /**
   * 沉淀线的**设置页**（分批第 175 批；使用者："一键安装放到沉淀的设置里，当前没有设置，请在沉淀页增加设置页"）。
   *
   * 现在只有一项：**沉淀用技能**。
   *
   * ★ D279（使用者："撤"）：它**不再是"能不能开始沉淀"的前提**——写法权威是资料包
   *   （`material/skill/`，每轮覆盖写），这两份技能只是**可选的参考**（装了会一并注入）。
   *
   * ★ D280：这两份**随包分发**（D278 vendor），启动对账会**自动装好并挂上**；所以这一页
   *   不再是"一键安装"的入口，而是**状态 + 唯一的装回入口**：被人主动卸掉的那几份才会
   *   出现「装回」（不出现"一键安装"——没东西可装的时候给一个按钮，等于催人做多余的事）。
   */
  import { t } from '../lib/i18n.ts'
  import { api } from '../lib/api.ts'
  import {
    DRAFT_SKILL_SOURCES,
    draftSkill,
    missingDraftSkills,
    refreshDeclinedDraftSkills,
    refreshDraftSkills,
  } from '../lib/crystallize-editor.svelte.ts'
  import SettingsPanel from './SettingsPanel.svelte'

  /**
   * ★ 296 批：返回交给页面（沉淀页的"回去"就是回到空态 / 上一屏）。
   */
  let { onback }: { onback: () => void } = $props()

  let busy = $state(false)
  let note = $state('')

  /**
   * ★ 分批第 187 批（使用者：把加速器做成设置项）：**GitHub 加速器**。
   * 空 = 直连（默认）；填了就"装技能时下载走它"。它是第三方——能看也能改内容，
   * 所以默认关、且走代理时不带我们的 token（那三条硬规矩没变）。
   */
  let proxyUrl = $state('')
  let proxyNote = $state('')
  let proxyBusy = $state(false)
  const DEFAULT_PROXY = 'https://gh-proxy.org'

  async function loadProxy(): Promise<void> {
    try {
      const id = await api<{ githubProxy?: string }>('/api/identity')
      proxyUrl = id.githubProxy ?? ''
    } catch {
      // 读不到就按"没设过"显示（不影响安装那条路自己的读取）
    }
  }

  async function saveProxy(): Promise<void> {
    if (proxyBusy) return
    proxyBusy = true
    proxyNote = ''
    try {
      const res = await api<{ url: string }>('/api/workspace/github-proxy', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: proxyUrl.trim() }),
      })
      proxyUrl = res.url
      proxyNote =
        res.url === '' ? $t('crystallize.settingsProxyOff') : $t('crystallize.settingsProxyOn', { url: res.url })
    } catch (err) {
      proxyNote = String(err instanceof Error ? err.message : err)
    } finally {
      proxyBusy = false
    }
  }

  /**
   * 读"这一组沉淀用技能装了哪几份"（认法收在 `refreshDraftSkills` 一处）。
   *
   * ★ D270（使用者："点『一键按钮』，只安装了 distilly，没有安装 skill-creator"）：
   *   一份一份看，**缺哪份就列哪份**——首页只认"有/没有"会让"还差一份"看不见。
   */
  async function reload(): Promise<void> {
    try {
      const [res, id] = await Promise.all([
        api<{ skills: Array<{ id: string; name: string }> }>('/api/skills'),
        // ★ D280：拒绝表在同一趟里读（两个接口都是 GET，串行读会让"被卸了"闪一下"还没装"）
        api<{ declinedVendorSkills?: string[] }>('/api/identity'),
      ])
      await refreshDraftSkills(res.skills)
      refreshDeclinedDraftSkills(id.declinedVendorSkills)
      draftSkill.error = ''
    } catch (err) {
      draftSkill.error = String(err instanceof Error ? err.message : err)
    }
  }

  /**
   * **装回**：把这一组里**缺的每一份**都装回来（D280 之后这是它唯一的用途——
   * 装好是启动对账自动做的，见文件头）。
   *
   * 服务端会把装成功的那几份从"我不要"里划掉（`clearVendorSkillDeclined`），
   * 所以装完重读一次，状态就变成「已装」。
   */
  async function install(): Promise<void> {
    if (busy) return
    busy = true
    note = ''
    draftSkill.error = ''
    const missing = missingDraftSkills()
    const installed: string[] = []
    try {
      /*
       * ★ D278：这两份技能**随包 vendor**（`apps/daemon/catalog/vendor/`），所以安装走
       *   `POST /api/draft-skills/install`——一次请求、服务端从本地目录读、**不联网**。
       *   （从前是逐个 `POST /api/skills/install` 带 GitHub 地址；那条路没网就装不上。）
       */
      const out = await api<{ installed?: string[]; unavailable?: string[] }>(
        '/api/draft-skills/install',
        { method: 'POST' },
      )
      installed.push(...(out.installed ?? []))
      if ((out.unavailable ?? []).length > 0) {
        draftSkill.error = $t('crystallize.settingsVendorMissing', {
          list: (out.unavailable ?? []).join('、'),
        })
      }
      void missing
      await reload()
      note =
        installed.length === 0
          ? $t('crystallize.settingsInstalledAll')
          : $t('crystallize.settingsInstalled', { names: installed.join('、') })
    } catch (err) {
      // 一份装失败也要把已经装上的说出来（否则人以为整件事没发生）
      draftSkill.error = String(err instanceof Error ? err.message : err)
      if (installed.length > 0) {
        await reload()
        note = $t('crystallize.settingsInstalled', { names: installed.join('、') })
      }
    } finally {
      busy = false
    }
  }

  $effect(() => {
    void reload()
    void loadProxy()
  })
</script>

<!--
  ★ 296 批：与聊天 / 智能体设置**同一副外壳**（`SettingsPanel`）——三处终于长得一样，
  头部那颗返回也是同一颗。业务分段仍是各自的内容。
-->
<SettingsPanel
  title={$t('crystallize.settingsEntry')}
  subtitle={$t('crystallize.settingsSubtitle')}
  onback={onback}
>
  {#snippet body()}
  <section class="drawer-section">
    <h3>{$t('crystallize.settingsSkill')}</h3>
    <p class="faint fs-xs">{$t('crystallize.settingsSkillHint')}</p>
    <!--
      ★ D270：**一份一行**（装了/没装各说一句）。原来只写"（装了就说名字、没装就给按钮）"，
      一组技能时看不出"还差哪一份"——使用者就是在这一步发现只装了 distilly 的。
    -->
    <ul class="draft-skill-list" data-draft-skills>
      {#each DRAFT_SKILL_SOURCES as src (src.name)}
        {@const done = draftSkill.installed.includes(src.name)}
        {@const declined = draftSkill.declined.includes(src.name)}
        <li data-draft-skill={src.name}>
          <span class="mono">{src.name}</span>
          <span class="faint fs-xs" class:ok={done}>
            {done
              ? $t('crystallize.draftSkillDone')
              : declined
                ? $t('crystallize.draftSkillDeclined')
                : $t('crystallize.draftSkillMissing')}
          </span>
          <span class="faint fs-xs">{$t('crystallize.draftSkillBuiltin')}</span>
        </li>
      {/each}
    </ul>
    <!--
      ★ D280：只有"缺的"才给动作，而且**只有被卸过才叫「装回」**——
      没装过是自动装没成功（vendor 读不出来），那时说的是"没装上"，动作还是装。
    -->
    {#if missingDraftSkills().length > 0}
      <div class="notice warn fs-xs">
        <p>
          {draftSkill.declined.length > 0
            ? $t('crystallize.settingsSkillDeclined')
            : $t('crystallize.settingsSkillMissing')}
        </p>
        <button
          type="button"
          class="btn btn--primary btn--sm"
          disabled={busy}
          onclick={() => void install()}
        >{busy
          ? '…'
          : draftSkill.declined.length > 0
            ? $t('crystallize.draftSkillRestore')
            : $t('crystallize.draftSkillInstall')}</button>
      </div>
    {/if}
    {#if note !== ''}<p class="notice good fs-xs">{note}</p>{/if}
    {#if draftSkill.error !== ''}<p class="notice bad fs-xs">{draftSkill.error}</p>{/if}
  </section>

  <section class="drawer-section">
    <h3>{$t('crystallize.settingsProxy')}</h3>
    <p class="faint fs-xs">{$t('crystallize.settingsProxyHint')}</p>
    <div class="field-row">
      <input type="text" bind:value={proxyUrl} placeholder={DEFAULT_PROXY} spellcheck="false" />
      <button type="button" class="btn btn--ghost btn--sm" disabled={proxyBusy} onclick={() => void saveProxy()}>
        {$t('crystallize.settingsProxySave')}
      </button>
      <button
        type="button"
        class="btn btn--ghost btn--sm"
        disabled={proxyBusy || proxyUrl === ''}
        onclick={() => {
          proxyUrl = ''
          void saveProxy()
        }}>{$t('crystallize.settingsProxyClear')}</button
      >
    </div>
    {#if proxyNote !== ''}<p class="faint fs-xs">{proxyNote}</p>{/if}
  </section>
  {/snippet}
</SettingsPanel>

<style>
  /* ★ D174：`.proxy-row` 已删（改用全局 `.field-row`：一行 = 控件 + 按钮）。
     这一段只剩**本面板自己的**样式。 */

  /* ★ D270：沉淀用技能**一份一行**（名字 / 已装还是缺 / 上游地址）。 */
  .draft-skill-list {
    list-style: none;
    margin: 0 0 var(--sp-2);
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
  }

  .draft-skill-list > li {
    display: flex;
    align-items: baseline;
    gap: var(--sp-2);
    min-width: 0;
  }

  .draft-skill-list .ok {
    color: var(--accent);
  }
</style>
