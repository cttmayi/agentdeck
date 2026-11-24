<script lang="ts">
  /**
   * 沉淀线的**设置页**（分批第 175 批；使用者："一键安装放到沉淀的设置里，当前没有设置，请在沉淀页增加设置页"）。
   *
   * 现在只有一项：**沉淀用技能**。
   *
   * ★ D279（使用者："撤"）：它**不再是"能不能开始沉淀"的前提**——写法权威是资料包
   *   （`material/skill/`，每轮覆盖写），这两份技能只是**可选的参考**（装了会一并注入）。
   *   所以这里从"必须先装"改成"要不要参考"，装不装都不拦起草。
   *
   * ⚠️ 技能**不随项目发布**：装的是上游仓库那几份（`DRAFT_SKILL_SOURCES`，D270 起是一组），
   *   平台不 vendored。
   */
  import { t } from '../lib/i18n.ts'
  import { api } from '../lib/api.ts'
  import {
    DRAFT_SKILL_SOURCES,
    draftSkill,
    missingDraftSkills,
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
      const res = await api<{ skills: Array<{ id: string; name: string }> }>('/api/skills')
      await refreshDraftSkills(res.skills)
      draftSkill.error = ''
    } catch (err) {
      draftSkill.error = String(err instanceof Error ? err.message : err)
    }
  }

  /**
   * **一键安装**：把这一组里**缺的每一份**都装上（D270）。
   *
   * 为什么不是"装一条固定地址"：沉淀用技能是一组（D269），只装第一条会出现
   * "点了一键安装，结果还差一份"。装完重读一次，页面按"哪几份已装"显示。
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
        <li data-draft-skill={src.name}>
          <span class="mono">{src.name}</span>
          <span class="faint fs-xs" class:ok={done}>
            {done ? $t('crystallize.draftSkillDone') : $t('crystallize.draftSkillMissing')}
          </span>
          <span class="faint fs-xs">{$t('crystallize.draftSkillBuiltin')}</span>
        </li>
      {/each}
    </ul>
    {#if missingDraftSkills().length > 0}
      <div class="notice warn fs-xs">
        <p>{$t('crystallize.settingsSkillRequired')}</p>
        <button
          type="button"
          class="btn btn--primary btn--sm"
          disabled={busy}
          onclick={() => void install()}
        >{busy ? '…' : $t('crystallize.draftSkillInstall')}</button>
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
