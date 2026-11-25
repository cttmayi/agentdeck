<script lang="ts">
  /**
   * 沉淀线的**设置页**（分批第 175 批；使用者："一键安装放到沉淀的设置里，当前没有设置，请在沉淀页增加设置页"）。
   *
   * ★ D288（使用者："突然想把 distilly 和 skill-creator 复制到『技能生成者』的内置技能……
   *   不作为安装来使用，这样就存在卸载等问题"）：**「沉淀用技能」那一节整节删掉了**。
   *   那两份技能现在是技能生成者的**独有技能**（不进技能库、不进技能页、不可卸载，
   *   由启动对账对齐内容），所以"装没装 / 缺哪份 / 装回"这些状态一个都不存在，
   *   这一页也就只剩**GitHub 加速器**一项。
   */
  import { t } from '../lib/i18n.ts'
  import { api } from '../lib/api.ts'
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

  $effect(() => {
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

</style>
