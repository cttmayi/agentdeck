<script lang="ts">
  import { api } from '../lib/api.ts'
  import { identity, loadIdentity } from '../lib/stores.ts'
  import { refreshVoiceCapability, voiceCapability } from '../lib/voice.ts'
  // `$t` 是 i18n store 的自动订阅名——**必须 import 进来**，否则模板里的 `$t` 指不到
  // 任何 store（svelte-check 报 "illegal variable name"，第 242 批第一次写就撞上）。
  import { t } from '../lib/i18n.ts'
  import SettingsPanel from './SettingsPanel.svelte'

  /**
   * 聊天页的「设置」抽屉。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么这一页要自己开一个设置入口
   * ══════════════════════════════════════════════════════════════════
   *
   * 里面那唯一一样东西是**记忆触发词**——它管的是"你在聊天里怎么说话会被记住"。
   * 第一版把它放在**全局 App 设置**抽屉里（和主题、远端地址、诊断信息挤在一起）：
   * 使用者的原话是「聊天有个设置，里面有触发词的设置」——他找的地方是聊天页，
   * 而不是"整个平台的应用设置"。位置错不是小事：一个配置项找不着，就等于没有。
   *
   * 所以入口搬到聊天页，**配置本身仍然是全局一份**（`Workspace.memoryPrefixes`）：
   * 触发词是**人的措辞习惯**，你对着执行者、对着审核员说的是同一句"记住：以后
   * 报告都用中文"。做成每个对话一份的结果是"换个它就要换一种说法"，没人解释得清。
   * 抽屉的副标题把这件事写在脸上。
   *
   * ⚠️ 别处的同名配置一律删掉（这里搬过来之后 App 设置里那份就没有了）：
   *    同一份数据两个编辑入口 ⇒ "我改的是哪一个"迟早要问一次。
   */
  /**
   * ★ 295 批：`open` 不再需要——设置是不是开着由**页面**决定（它决定右栏放什么），
   * 组件自己只管画那一块面板。
   */
  export let onclose: () => void = () => {}

  const PLATFORM_DEFAULT = ['记住：', '以后', '下次别']

  /**
   * ══════════════ 语音（分批第 279 批）══════════════
   *
   * ★ 为什么这一节放在**聊天页的设置里**（而不是 App 设置）：麦克风按钮就在下面那条
   *   输入条上，人是从那里发现这个功能的，也就该在那里找到"模型 / 语言 / 灵敏度"。
   *   与触发词那次搬家同一个判断（见文件头那段）。
   *
   * ⚠️ 配置本身是**全局一份**（`~/.agentdeck/asr/settings.json`）：口述是个人习惯，
   *   换个对话就要重配一遍说不通。
   */
  /**
   * ⚠️ 换引擎之后这份设置**少了三样**：`model`（两个包固定搭配，不再让人选）、
   *   `language`（X-ASR 是中英联合模型，没有语言开关）、`useContextTerms`（它当年是往
   *   whisper 的 initialPrompt 里塞词的开关，引擎不接受提示词之后它后面没有任何东西）。
   *   留着任一一个，都会变成"设了但不起作用"的假控件。
   */
  interface VoiceSettings {
    sensitivity: 'stable' | 'normal' | 'quick'
    denoise: boolean
    outputMode: 'input' | 'via-skill'
  }
  /** 一个模型包在本机的状态（流式出预览、离线出定稿，两个都必须有）。 */
  interface VoiceModelSpec {
    id: string
    role: 'streaming' | 'offline'
    label: string
    dir: string
    approxMb: number
    note: string
    present: boolean
    bytes: number
  }

  /**
   * ⚠️ 分批第 284 批：能力状态**与输入条那颗按钮共用一份**（`lib/voice.ts`）。
   *   原来这里各存一份，于是"设置里说下载好了、按钮还说没有模型"——两处判断必然漂。
   */
  $: capability = $voiceCapability
  let settings: VoiceSettings | null = null
  let models: VoiceModelSpec[] = []
  let downloading = false
  /** 下载进度（0–100）；null = 没有在下载（分批第 282 批）。 */
  let downloadPercent: number | null = null
  let downloadDoneMb = 0
  let downloadTotalMb = 0
  let progressTimer: ReturnType<typeof setInterval> | null = null
  let downloadNote = ''
  let selftest = ''
  let selfTestNote = ''
  let selfTestOk = true

  /**
   * 打开抽屉时才去读（而不是挂载时）：这一页的抽屉默认关着，平时不该为它发请求。
   * ⚠️ 但能力探测**没有副作用**（不开麦、不弹权限窗），所以读一次是安全的。
   */
  // 面板一挂载就加载（它现在只在"设置开着"时被页面渲染出来）
  $: void refreshVoice()

  let voiceLoaded = false
  async function refreshVoice(): Promise<void> {
    if (voiceLoaded) return
    voiceLoaded = true
    await Promise.all([loadCapability(), loadSettings()])
  }

  async function loadCapability(): Promise<void> {
    // 走共享加载器：它会把结果写进 store，输入条那颗按钮同时看到
    await refreshVoiceCapability()
  }

  /** 下拉里读一个值（`change` 的写法全站一致：就地取 `currentTarget`）。 */
  function pick(event: Event): string {
    return (event.currentTarget as HTMLSelectElement).value
  }

  /** 存设置（整份写回：服务端按 schema 归一，缺的字段补默认）。 */
  async function saveSettings(patch: Partial<VoiceSettings>): Promise<void> {
    error = ''
    try {
      settings = await api<VoiceSettings>('/api/voice/settings', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...settings, ...patch }),
      })
      await loadCapability()
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
  }

  /** 读设置（灵敏度 / 降噪 / 输出方式）与两个包的状态。 */
  async function loadSettings(): Promise<void> {
    try {
      const [setRes, modelRes] = await Promise.all([
        api<VoiceSettings>('/api/voice/settings'),
        api<{ models: VoiceModelSpec[] }>('/api/voice/models'),
      ])
      settings = setRes
      models = modelRes.models
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
  }

  /**
   * 轮询下载进度。
   *
   * ⚠️ 用 `setInterval` 而不是跟着 `ensure` 的响应走：`ensure` 是"下完才 resolve"的，
   *   等它回来时进度条已经没意义了。
   */
  function startProgressPolling(): void {
    stopProgressPolling()
    downloadPercent = 0
    progressTimer = setInterval(() => {
      void (async () => {
        try {
          const res = await api<{
            progress: { done: number; total: number; percent: number } | null
          }>('/api/voice/models/progress')
          if (res.progress === null) return
          downloadPercent = res.progress.percent
          downloadDoneMb = res.progress.done / 1048576
          downloadTotalMb = res.progress.total / 1048576
        } catch {
          // 轮询失败不打断下载（它还在跑），下一次再读
        }
      })()
    }, 500)
  }

  function stopProgressPolling(): void {
    if (progressTimer !== null) {
      clearInterval(progressTimer)
      progressTimer = null
    }
    downloadPercent = null
  }

  async function downloadModel(): Promise<void> {
    downloading = true
    downloadNote = ''
    error = ''
    startProgressPolling()
    try {
      /**
       * ⚠️ 请求体里**不再有 `model`**：流式包与离线包都要（一个出预览、一个出定稿），
       *   一次请求把两个都备齐。回来的是**数组**——两个包的体积与来源要分开说清。
       */
      const res = await api<{
        models: Array<{ modelId: string; bytes: number; downloaded: boolean; source?: string }>
      }>('/api/voice/models/ensure', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      /**
       * ★ 分批第 283 批：把**用的是哪条上游**说出来。直连官方不通时 daemon 会自动换
       *   镜像——不说的话，人会以为下的是官方的（下一次别人问"这文件哪来的"就没人答得上）。
       */
      downloadNote = res.models
        .map((m) => {
          const host = m.source === undefined ? '' : new URL(m.source).hostname
          const mb = String(Math.round(m.bytes / 1048576))
          return host === ''
            ? $t('chat.voiceSettingsDownloaded', { mb })
            : $t('chat.voiceSettingsDownloadedFrom', { mb, host })
        })
        .join('；')
      await loadCapability()
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    } finally {
      stopProgressPolling()
      downloading = false
    }
  }

  /**
   * 「试录 3 秒」：真的开一次麦克风、说三秒、看它认出什么。
   *
   * ★ 为什么值得做：这一条把**三件最容易坏的事**一次验完——麦克风权限、模型、写入口径
   *   （是不是把话变成字了）。分开验的话，人往往是在"点了没反应"之后才去逐个排查。
   * ⚠️ 3 秒是硬编码：自检要快，而"说完自动结束"靠的是 VAD（说话停顿两秒就会提前结束，
   *   那也是正常结果，不算失败）。
   */
  async function selfTest(): Promise<void> {
    selfTestNote = ''
    selfTestOk = true
    error = ''
    selftest = $t('chat.voiceSettingsSelfTestRecording')
    try {
      const started = await api<{ id: string }>('/api/voice/sessions', { method: 'POST' })
      await new Promise((r) => setTimeout(r, 3000))
      await api(`/api/voice/sessions/${encodeURIComponent(started.id)}/stop`, { method: 'POST' })
      for (let i = 0; i < 120; i += 1) {
        const snap = await api<{ state: string; text?: string; error?: string }>(
          `/api/voice/sessions/${encodeURIComponent(started.id)}`,
        )
        if (snap.state === 'done') {
          selfTestNote = $t('chat.voiceSettingsSelfTestHeard', { text: snap.text ?? '' })
          await loadCapability()
          return
        }
        if (snap.state === 'failed' || snap.state === 'cancelled') {
          selfTestOk = false
          selfTestNote = snap.error ?? $t('chat.voiceSettingsSelfTestFailed')
          return
        }
        await new Promise((r) => setTimeout(r, 250))
      }
      selfTestOk = false
      selfTestNote = $t('chat.voiceSettingsSelfTestTimeout')
    } catch (err) {
      selfTestOk = false
      selfTestNote = $t('chat.voiceSettingsSelfTestFailed') + '：' + (err instanceof Error ? err.message : String(err))
    } finally {
      selftest = ''
    }
  }

  let draft: string[] = []
  let last: string[] = []
  let input = ''
  let error = ''

  /**
   * 铺初值：只在"还没铺过"或"服务端那份变了"时覆盖草稿。
   * 无条件覆盖会把正在编辑的那份冲掉（加一半的词忽然消失）。
   */
  $: if ($identity !== null) {
    const fromServer = $identity.memoryPrefixes ?? []
    if (draft.length === 0 || JSON.stringify(draft) !== JSON.stringify(last)) {
      draft = [...fromServer]
      last = [...fromServer]
    }
  }

  /**
   * 写回服务端（全量替换），成功后重新读身份。
   *
   * ★ 没有"保存"按钮：这是"几个词"的开关式配置，不是一张表单——点掉一个词就该
   *   立刻生效。失败时保留旧值并**说清原因**（不拿本地状态假装成功）。
   */
  async function save(next: string[]): Promise<void> {
    error = ''
    try {
      const res = await api<{ prefixes: string[] }>('/api/workspace/memory-prefixes', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prefixes: next }),
      })
      draft = [...res.prefixes]
      last = [...res.prefixes]
      await loadIdentity()
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
  }

  async function add(): Promise<void> {
    const value = input.trim()
    if (value === '') return
    if (draft.includes(value)) {
      input = ''
      return
    }
    await save([...draft, value])
    input = ''
  }

  async function remove(index: number): Promise<void> {
    await save(draft.filter((_, i) => i !== index))
  }

  /** 「恢复默认」= 把平台那三个写回去。**清空**是另一件事（= 关掉这个功能）。 */
  async function reset(): Promise<void> {
    await save([...PLATFORM_DEFAULT])
  }
</script>

<!--
  ★ 分批第 295 批（使用者："聊天设置，智能体设置，都改成和沉淀设置一样，放在主区"）：
  **不再是右抽屉**，而是主区里的一块面板（与沉淀设置、技能/工具的「安装」同一族）。
  理由：抽屉会**盖住**正在编辑的那段对话，而设置恰恰是"对着它改"的；主区面板把右栏
  整块换掉、左栏还在，与沉淀页的做法完全同款。
  ⚠️ 返回入口必须**一直可见**（`.panel-back`）——列表被面板换掉了，"点列表回去"这条
    路此刻不存在；也**不再用 Esc**（它不是浮层，拦 Esc 会抢掉输入框的 Esc）。
-->
<SettingsPanel
  title={$t('chat.settingsTitle')}
  subtitle={$t('chat.settingsSubtitle')}
  onback={onclose}
>
  {#snippet body()}
  <section class="drawer-section" data-voice-settings>
    <h3>{$t('chat.voiceSettingsHeading')}</h3>
    <!-- ⚠️ D428：这里原来有一行解释（`chat.voiceSettingsHint`），删。 -->

    <!--
      ★ 分批第 279 批：状态行先说清"现在能不能用"。
        不能用时**原因 + 修法**一起给（下载模型 / 换机器 / 去系统设置勾权限）——
        "点了没反应"是这个功能最想避免的那种失败。
    -->
    <p class="voice-status ellipsis" data-voice-status>
      {#if capability === null}
        <span class="faint fs-xs">{$t('chat.voiceSettingsChecking')}</span>
      {:else if capability.available}
        <span class="ok-dot"></span>{$t('chat.voiceSettingsReady')}
      {:else}
        <span class="bad-dot"></span>{capability.reason}
      {/if}
    </p>

    <!--
      ★ 换引擎之后这里**不再有下拉**：引擎是两个包固定搭配（流式出预览、离线出定稿），
        不再让人选；语言也没有开关（X-ASR 是中英联合模型，混说由它自己处理）。
        所以这一块只剩"两个包各在不在"——它是状态，不是选项。
    -->
    <div class="voice-engines" data-voice-engines>
      <p class="voice-label">{$t('chat.voiceSettingsModel')}</p>
      {#each models as m (m.id)}
        <span class="voice-engine" data-voice-engine={m.role} title={m.dir}>
          <span class="mono">{m.label}</span>
          <span class="faint fs-xs">{m.note} · {m.approxMb} MiB</span>
          <span class={m.present ? 'ok-dot' : 'bad-dot'} data-voice-engine-present={String(m.present)}
            >{m.present
              ? $t('chat.voicePackageReady')
              : $t('chat.voicePackageMissing')}</span
          >
        </span>
      {/each}
    </div>

    <div class="field-row">
      <div class="field field--compact">
        <label for="set-voice-sensitivity">{$t('chat.voiceSettingsSensitivity')}</label>
        <select
          id="set-voice-sensitivity"
          data-voice-sensitivity
          onchange={(e) =>
            void saveSettings({ sensitivity: pick(e) as VoiceSettings['sensitivity'] })}
        >
          <option value="stable" selected={settings?.sensitivity === 'stable'}
            >{$t('chat.voiceSensitivityStable')}</option
          >
          <option value="normal" selected={settings?.sensitivity === 'normal'}
            >{$t('chat.voiceSensitivityNormal')}</option
          >
          <option value="quick" selected={settings?.sensitivity === 'quick'}
            >{$t('chat.voiceSensitivityQuick')}</option
          >
        </select>
      </div>
      <label class="voice-check" title={$t('chat.voiceSettingsDenoiseHint')}>
        <input
          type="checkbox"
          data-voice-denoise
          checked={settings?.denoise === true}
          onchange={(e) => void saveSettings({ denoise: (e.currentTarget as HTMLInputElement).checked })}
        />
        <span>{$t('chat.voiceSettingsDenoise')}</span>
      </label>
    </div>

    <!-- ★ 分批第 281 批：识别完之后走哪条路（回填输入框 / 先替你发一条消息） -->
    <div class="field field--compact" title={$t('chat.voiceSettingsOutputHint')}>
      <label for="set-voice-output">{$t('chat.voiceSettingsOutput')}</label>
      <select
        id="set-voice-output"
        data-voice-output
        onchange={(e) => void saveSettings({ outputMode: pick(e) as VoiceSettings['outputMode'] })}
      >
        <option value="input" selected={settings?.outputMode === 'input'}
          >{$t('chat.voiceOutputInput')}</option
        >
        <option value="via-skill" selected={settings?.outputMode === 'via-skill'}
          >{$t('chat.voiceOutputViaSkill')}</option
        >
      </select>
    </div>

    <!-- 模型没下时给一颗按钮；下的时候说"在下"（进度条是后面的事，现在只有一个状态） -->
    <div class="field-row">
      {#if capability !== null && capability.models.some((m) => !m.present)}
        <button
          type="button"
          class="btn btn--secondary"
          data-voice-download
          disabled={downloading}
          onclick={() => void downloadModel()}
        >{downloading
            ? downloadPercent === null
              ? $t('chat.voiceSettingsDownloading')
              : $t('chat.voiceSettingsDownloadPercent', { pct: String(downloadPercent) })
            : $t('chat.voiceSettingsDownload', {
                mb: String(capability.models.reduce((sum, m) => sum + m.approxMb, 0)),
              })}</button>
        <!-- ★ 282 批：进度条（"在动"与"卡死"必须分得开——一次 57 MiB 在慢网络下能跑几十秒） -->
        {#if downloading && downloadPercent !== null}
          <span class="voice-progress" data-voice-progress>
            <span class="voice-progress-bar" style:width={`${downloadPercent}%`}></span>
          </span>
          <span class="faint fs-xs" data-voice-progress-text
            >{downloadDoneMb.toFixed(1)} / {downloadTotalMb.toFixed(1)} MiB</span
          >
        {/if}
      {:else}
        <button
          type="button"
          class="btn btn--ghost"
          data-voice-selftest
          disabled={selftest !== ''}
          onclick={() => void selfTest()}
        >{selftest === '' ? $t('chat.voiceSettingsSelfTest') : selftest}</button>
      {/if}
      <span class="faint fs-xs mono voice-path ellipsis" title={capability?.paths?.asrRoot ?? ''}
        >{capability?.paths?.asrRoot ?? ''}</span
      >
    </div>

    {#if downloadNote !== ''}
      <p class="hint" data-voice-download-note>{downloadNote}</p>
    {/if}
    {#if selfTestNote !== ''}
      <p class="hint {selfTestOk ? '' : 'bad'}" data-voice-selftest-note>{selfTestNote}</p>
    {/if}
    {#if error !== ''}
      <p class="hint bad" data-voice-error>{error}</p>
    {/if}

  </section>

  <section class="drawer-section" data-memory-prefixes>
    <h3>{$t('chat.settingsMemoryHeading')}</h3>
    <!-- ⚠️ D428：这里原来有一整段机制说明（`chat.settingsMemoryHint`），删。 -->
    <div class="prefix-chips" data-prefix-chips>
      {#each draft as p, i (p)}
        <span class="prefix-chip">
          <span class="mono">{p}</span>
          <button
            type="button"
            class="prefix-x"
            data-prefix-remove
            aria-label={$t('chat.settingsMemoryRemove', { word: p })}
            onclick={() => void remove(i)}>×</button
          >
        </span>
      {/each}
      {#if draft.length === 0}
        <span class="faint fs-xs" data-prefix-empty>{$t('chat.settingsMemoryOff')}</span>
      {/if}
    </div>
    <div class="prefix-add">
      <input
        bind:value={input}
        placeholder={$t('chat.settingsMemoryAddPlaceholder')}
        aria-label={$t('chat.settingsMemoryAddPlaceholder')}
        data-prefix-input
        onkeydown={(e) => {
          if (e.key === 'Enter') void add()
        }}
      />
      <button
        type="button"
        class="btn btn--secondary btn--icon"
        data-prefix-add
        title={$t('chat.settingsMemoryAdd')}
        aria-label={$t('chat.settingsMemoryAdd')}
        onclick={() => void add()}>+</button
      >
      <button type="button" class="btn btn--ghost" data-prefix-reset onclick={() => void reset()}>
        {$t('chat.settingsMemoryReset')}
      </button>
    </div>
    {#if error !== ''}
      <p class="hint bad" data-prefix-error>{error}</p>
    {/if}
  </section>
  {/snippet}
</SettingsPanel>

<style>
  /*
   * 触发词的 chip 列表。样式原本住在 `SettingsDrawer.svelte`（第 240 批），
   * 第 242 批跟着这一节搬到聊天页——留在那边就是一段没人用的 CSS。
   */
  /* ⚠️ `.sub-block` 随「专有名词」那一节一起删了：那个子块本来是给它专用的层级样式，
     现在语音这一节里没有子块了（留着就是死样式）。 */

  .prefix-chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--sp-1);
    margin: var(--sp-2) 0;
  }
  .prefix-chip {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 0 var(--sp-1) 0 var(--sp-2);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-pill);
    font-size: var(--fs-xs);
    color: var(--text);
    /* ★ 不许折行（中文的 min-content 是一个字）：第 230 批那颗「浏览…」被挤成
       两行的教训，见 probe 里 `chat.pickerButtonLabels` 那条判据。 */
    white-space: nowrap;
  }
  .prefix-x {
    border: 0;
    background: none;
    color: var(--text-faint);
    cursor: pointer;
    font: inherit;
    padding: 0;
  }
  .prefix-x:hover {
    color: var(--text);
  }
  .prefix-add {
    display: flex;
    gap: var(--sp-2);
    align-items: center;
  }
  .prefix-add input {
    flex: 1 1 auto;
    min-width: 0;
  }
  /* 「加」「恢复默认」也不许折行 */
  .prefix-add button {
    white-space: nowrap;
    flex: none;
  }

  /**
   * ══════════ 语音那一节（分批第 279 批）══════════
   *
   * 两条布局规矩：
   *   · 一行里**最多两个控件**（下拉太宽，两个刚好铺满抽屉），第三个会挤成两行字；
   *   · 状态那一行**不折行**（"可用/不可用 + 一句原因"要一眼扫过去），太长就省略并
   *     把全文放进 `title`——这一节的第一件事是"我现在能不能用"。
   */
  .voice-status {
  /* D191：截断三条收进全局 `.ellipsis`（markup 已带） */
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    margin: var(--sp-2) 0;
    font-size: var(--fs-xs);
    color: var(--text-dim);
  }
  .ok-dot,
  .bad-dot {
    flex: none;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    display: inline-block;
  }
  .ok-dot {
    background: var(--good);
  }
  .bad-dot {
    background: var(--bad);
  }
  /* ★ D174：`.voice-row` / `.voice-field` 两套自写样式已删——行改用全局 `.field-row`
     （底对齐的理由写在 app.css 那一条里，批 308 的注释随定义一起搬过去了），
     字段改用全局 `.field.field--compact`（`.field > select { width: 100% }` 也在那里）。 */
  /* 两个引擎包：一行一个（名字 + 说明 + 在不在）。没有下拉——不再有可选的档。 */
  .voice-engines {
    display: flex;
    flex-direction: column;
    gap: var(--sp-1);
    margin-bottom: var(--sp-2);
  }
  .voice-engine {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
    font-size: var(--fs-xs);
    white-space: nowrap;
  }
  /* 引擎那一组的小标题（"引擎"三个字） */
  .voice-label {
    font-size: var(--fs-xs);
    color: var(--text-faint);
    margin: var(--sp-2) 0 var(--sp-1);
  }
  /* 下载进度条：与按钮同一行，吃掉剩下的宽度 */
  .voice-progress {
    flex: 1 1 8rem;
    min-width: 6rem;
    height: 6px;
    border-radius: var(--radius-pill);
    background: var(--surface-2);
    overflow: hidden;
  }
  .voice-progress-bar {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width 0.3s linear;
  }

  /* 输出方式那一行：整行给下拉（它有三档、字也长，挤在并排里会折行）。
     ★ D190：截断四行（`max-width:100%` + 那三条）收进全局 `.ellipsis`。 */
  .voice-path {
    /* 这个元素只多这一件事：它是行内 `<span>`，得先变成盒子才裁得动 */
    display: block;
  }
</style>
