<script lang="ts">
  import { onMount, type Component } from 'svelte'
  import Topbar from './components/Topbar.svelte'
  import Sidebar from './components/Sidebar.svelte'
  import InboxDrawer from './components/InboxDrawer.svelte'
  import { ConfirmDialog } from '@agentdeck/ui/components'
  import { t } from './lib/i18n.ts'
  import { dismissToast, openDrawer, toast, view, type ViewName } from './lib/view.ts'
  import {
    loadAgents,
    loadIdentity,
    loadInbox,
    loadConversations,
    snapshot,
    syncStatus,
  } from './lib/stores.ts'
  import { collectRecords, startSyncLoop } from './lib/sync.ts'
  import { remote } from './lib/remote.ts'

  /**
   * 应用外壳。
   *
   * 职责只有三件：挂上顶栏与侧边栏、按视图切换主区、管抽屉。
   * 具体内容全在各视图里——外壳一旦开始懂业务，改一个视图就要读整个外壳。
   */

  let settings: Record<string, unknown> | null = null
  let routeComponent: Component | null = null
  let requestedView: ViewName | '' = ''
  let routeRequest = 0
  let chatRequested = false
  let chatAgentsRequested = false
  let chatComponent: Component | null = null

  const routeLoaders: Record<Exclude<ViewName, 'chat'>, () => Promise<{ default: Component }>> = {
    tasks: () => import('./views/Tasks.svelte'),
    agents: () => import('./views/Agents.svelte'),
    skills: () => import('./views/Skills.svelte'),
    install: () => import('./views/Install.svelte'),
    triggers: () => import('./views/TriggerServices.svelte'),
    workflows: () => import('./views/Workflows.svelte'),
    settings: () => import('./views/Settings.svelte'),
    about: () => import('./views/About.svelte'),
  }

  $: if ($view === 'chat') {
    if (!chatRequested) {
      chatRequested = true
      void import('./views/Chat.svelte').then((module) => {
        chatComponent = module.default
      })
    }
  } else if ($view !== requestedView) {
    const requested = $view
    const request = ++routeRequest
    requestedView = requested
    routeComponent = null
    void routeLoaders[requested]().then((module) => {
      if (request === routeRequest) routeComponent = module.default
    })
  }

  // 聊天页自己按需打开当前对话；智能体清单供新对话选择执行者，首次进入聊天时再取。
  $: if ($view === 'chat' && !chatAgentsRequested) {
    chatAgentsRequested = true
    void loadAgents()
  }

  onMount(() => {
    // 外壳只取全局壳层必需的数据；各业务页进入时再拉自己的清单。
    void Promise.all([loadIdentity(), loadInbox()])

    // 同步循环独立于本机功能：远端挂了只影响侧边栏那一行状态
    const loop = startSyncLoop({
      getSettings: () => settings,
      getRecords: () => {
        const { issues, runs } = snapshot()
        return collectRecords(issues, runs)
      },
      onStatus: (s) => {
        syncStatus.set(s)
        // 远端设定里可能带同步配置，每轮读一次 ⇒ 改完**立即生效**，不要求重启
        void remote
          .settings()
          .then((v) => {
            settings = v
          })
          .catch(() => undefined)
      },
    })

    // 两个抽屉共用一个遮罩与 Esc 关闭——分别处理迟早会漏一个
    return () => loop.stop()
  })

  function closeDrawer(): void {
    openDrawer.set(null)
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape' && $openDrawer) closeDrawer()
  }
</script>

<svelte:window onkeydown={onKeydown} />

<Topbar />

<div class="shell">
  <Sidebar />

  <main class="main">
    <!-- ⚠️ 这里**没有** `new` 这一支（2026-10 / D58）：建任务不再是独立一页，
         它是「任务」页右栏的一个状态（`$creating`），由 `Tasks.svelte` 自己画。
         留着一条 `{#if $view === 'new'}` 的后果是"页面有几个"有两份答案——
         而 `ViewName` 里已经没有它了，写出来是编译错误。 -->
    <!--
      ★ 聊天页常驻：242 轮这种长对话每次切走都销毁、切回来又重建整棵 DOM，
        正在跑时还要重连日志流，页面会明显卡住。隐藏而不是卸载，保留已渲染的
        消息、文件树和 RunLog 连接；其他页面仍按视图正常挂载/销毁。
    -->
    {#if chatComponent}
      <div
        class="view-keepalive"
        class:is-active={$view === 'chat'}
        aria-hidden={$view !== 'chat'}
      >
        <svelte:component this={chatComponent} active={$view === 'chat'} />
      </div>
    {/if}

    {#if $view === 'chat'}
      {#if chatComponent === null}
        <div class="view-loading" aria-busy="true"></div>
      {/if}
    {:else if routeComponent !== null}
      <svelte:component this={routeComponent} />
    {:else}
      <div class="view-loading" aria-busy="true"></div>
    {/if}
    <!--
      ⚠️ 2026-11（D123）：这里原来还有一个 `{:else} <Tools />`（工具包页）。
      「工具」这个视图随**动作能力退场**一起删了（`VIEWS` 里没有它了），所以不再有
      兜底那一支——`VIEWS` 的每一项上面都有一支显式的，地址不认识时是 `parseHash`
      回落成 `chat`，不该再有"剩下的都送到某页"这种兜底（它会把打错的地址静默
      送到一个看似正常的页面）。 -->

  </main>
</div>

{#if $openDrawer}
  <div class="drawer-backdrop" onclick={closeDrawer} role="presentation"></div>
  <!-- ★ 2026-11：设置从抽屉改主窗口视图——抽屉只剩「通知」（inbox）；
     设置/登录都在「设置」页（`views/Settings.svelte`）。 -->
  <InboxDrawer onclose={closeDrawer} />
{/if}

{#if $toast}
  <!-- ★ 用 `.toast`，不再借 `.drawer`（理由见 `app.css` 里那一段：一个会过期的提示
       不该被当成抽屉，"每个抽屉都得有 drawer-head"那条判据会被它误伤）。 -->
  <!--
    ★ D427：toast 里除了那句话，还可能有**一件事**（现在只有"撤销"用它，写记忆那条）。
      点它 = 做完并收起浮层；浮层自己到时会消失，所以那件事的可操作窗口就是它活着的那几秒。
  -->
  <div class="toast" data-toast>
    <div class="toast-row">
      <span>{$toast.text}</span>
      {#if $toast.action}
        <button
          type="button"
          class="btn btn--link"
          data-toast-action
          onclick={() => {
            $toast?.action?.run()
            dismissToast()
          }}>{$toast.action.label}</button
        >
      {/if}
    </div>
  </div>
{/if}

<!--
  ★ 确认框挂在**外壳这一层**、只有一份（`askConfirm()` 弹出来的是它）。
    不放进各视图：四个调用点（删对话/删任务/卸技能/卸工具包）里有两个会
    把当前视图整个换掉，弹窗跟着视图卸载就会闪一下。
-->
<ConfirmDialog
  cancelLabel={$t('common.cancel')}
  closeLabel={$t('common.close')}
/>
