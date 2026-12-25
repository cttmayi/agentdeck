<script lang="ts">
  import { afterUpdate, onDestroy } from 'svelte'
  import type { RunMessage } from '../lib/api.ts'
  import { t, tx } from '../lib/i18n.ts'
  import { openRunEventStream } from '../lib/run-events.ts'

  export let runId: string
  export let active: boolean = true
  export let onterminal: (status: string) => void = () => {}
  /**
   * ★ run 的**状态变化**（2026-10-21 加，起因是一次实测）。
   *
   * 沉淀页的审核面板原来把状态写成"打开面板那一刻从接口读到的快照"：点「开始审核」时
   * run 还是 `queued`，于是徽标**一直显示「排队中」**，而日志已经在流了——使用者的原话
   * 是"审核的过程看不到，感觉一直没结束呢"，一张永远停在"排队中"的徽标正是这句话的
   * 一半来源。探针量到了它（`crystal.auditLiveBadge` 实测 `排队中`）。
   *
   * 事件流本来就把每次状态变化送过来了（下面的 `case 'status'`），所以这里只需把它
   * 转告调用方——**不装轮询**：轮询只会让"看起来在动"变成假象。
   */
  export let onstatus: (status: string) => void = () => {}
  /**
   * ★ D69.11：日志吃满一屏（详情页主视图用）。
   *   默认 `max-height: 26rem`——聊天轮次里那是"一段辅助输出"，够了；任务详情里
   *   点「看完整日志」时日志就是**主内容**，26rem 是"固定高低"、浪费可用屏。
   *   `fill` 后按视口定高（`calc(100vh - 19rem)`），不设 max-height。
   */
  export let fill: boolean = false

  /**
   * 实时日志。
   *
   * ══════════════════════════════════════════════════════════════════
   * seq 驱动，不靠时间戳（FR-BRIDGE-18）
   * ══════════════════════════════════════════════════════════════════
   *
   * 补历史用**序号**而不是时间：时间戳做不到"补齐错过的消息"——同一毫秒
   * 可能有多条，本地时钟还可能回拨。序号单调，`since=N` 就是"把 N 之后的
   * 都给我"。
   *
   * ══════════════════════════════════════════════════════════════════
   * ★ 订阅游标由**组件自己**持有，不接受外部传入
   * ══════════════════════════════════════════════════════════════════
   *
   * 这里原来有一个 `since` 属性，而父组件传的是 `runs` 接口给的那条 run 的
   * `lastSeq`。那个字段的语义是"**库里已有的最后一条消息的序号**"，
   * 而 `since=N` 的语义是"**跳过 N 及之前的一切**"——两者刚好相反。
   *
   * 后果：打开一条**已经跑完**的任务，订阅变成 `?since=69`，服务端把 0~69
   * 全部跳过，只补发一个终态事件。**日志是空的**，而 agent 的最后产出
   *（那条 `text` 消息）明明就在库里。
   *
   * 它看起来"能用"，是因为任务正在跑的时候 `lastSeq` 还小、后面新产生的
   * 消息照样会流进来——只有"事后回看"才什么都看不到，而那正是最常见的用法。
   *
   * 所以：**起点永远是 -1（从头发）**，游标只用于重连时接着上次的地方要，
   * 而且只有组件自己知道这个游标是什么。父组件再也没机会传错。
   */
  /**
   * 日志行。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么必须带上 `input` 与 `output`
   * ══════════════════════════════════════════════════════════════════
   *
   * 它们**一直在数据里**：解析器抓了、执行器落库了、接口也发了——
   * 只有界面从来没用过。于是日志里只有一行"调用工具 Bash"，
   * **看不到它到底跑了什么命令**。而排查时那正是要看的东西。
   *
   * 这个缺失很隐蔽：数据链路每一段都是对的，只有最后一段没接上，
   * 所以任何后端测试都发现不了。
   */
  let rows: Array<{
    seq: number | null
    kind: string
    text: string
    tool: string | null
    input: Record<string, unknown> | null
    output: string | null
    outputTruncated: boolean
  }> = []

  /** 展开的行（长输入/输出默认折叠）。 */
  let expanded = new Set<number>()

  function toggleRow(i: number): void {
    const next = new Set(expanded)
    if (next.has(i)) next.delete(i)
    else next.add(i)
    expanded = next
  }

  /** 把结构化输入渲染成人能读的样子。 */
  function formatInput(input: Record<string, unknown> | null): string {
    if (!input) return ''
    const keys = Object.keys(input)
    // 单键且值是短字符串时直接给值——`{"command": "ls"}` 那种包一层反而难读
    if (keys.length === 1) {
      const only = input[keys[0]!]
      if (typeof only === 'string') return only
    }
    try {
      return JSON.stringify(input, null, 2)
    } catch {
      return String(input)
    }
  }

  /**
   * 「还有没有更多内容」的判据（★ D355 定，★ D447 改了含义）。
   *
   * ⚠️ D447（使用者："过程描述很容易被截断，明明还有很多空间"）：这个数字**不再**用来
   *   截显示文本——可用宽度是运行时才知道的（侧栏窄、过程弹窗宽，同一个组件两种宽度），
   *   在 JS 里按字数截必然在宽处浪费。现在摘要原样进 DOM，由 CSS
   *   （`white-space: nowrap` + `text-overflow: ellipsis`）按**真实宽度**截。
   *   这个数字只剩一个用途：判断"提示词/输出是不是比一行可能装下的更多"，以决定要不要
   *   给那颗「展开」按钮——比一行短的多半装得下，不给按钮免得噪声。
   *
   * 原本的理由（留着，因为它解释了为什么是"一行"而不是"几行"）：
   *
   * 原来这里是 `PREVIEW_CHARS = 160`，而且预览是塞进 `<pre>` 里的——`pre` 会**换行**，
   * 160 字在窄栏里就是 2–3 行；而真机上量到：工具调用 257 条（命令首行**中位 145 字**、
   * 最长 709 字）、工具输出 261 条（平均 3.5 KB、占全部日志字节的 **49%**）。
   * 于是"过程"里绝大部分高度花在这两类上，而它们恰恰是"要点开才看"的那部分。
   *
   * 现在：**一次工具调用 = 一行**（工具名 + 命令首行前 60 字），要全文再展开。
   * 60 是按"一行里放得下工具名 + 一句命令首行"定的，不是随手取的。
   */
  const SUMMARY_CHARS = 60

  /**
   * ★★ D364（使用者对着一条 run 的"18 行"说："可以增加展开功能吗"）：
   *   **正文（`text` 行）超过这个长度就折叠**，默认只给前几行，点「展开」看全文。
   *
   * 为什么是这条阈值：过程弹窗里 agent 的每次回复都是一整段（真机常见 300–2000 字），
   * 一次 run 有好几段，全展开时"过程"被正文淹没、工具调用与帧摘要反而看不见——
   * 而"过程"要的正是**骨架**（发了什么、调了什么），正文是结论、它在上面的气泡里已经有了。
   * 600 字 ≈ 十几个换行 ≈ 半屏，够判断"这段大概说了什么"。
   */
  const TEXT_FOLD_CHARS = 600
  /**
   * ★ D364 补：**行数**也算"长"。真机上一条 205 字、10 行的回复（使用者点名要看折叠的
   *   就是它）既不到 600 字、却占掉十行——扫描"过程"时最碍事的是高度，不是字数。
   */
  const TEXT_FOLD_LINES = 6
  /** 折叠时露出来的前缀：前几行 + 字符上限（够看清开头两三句）。 */
  const TEXT_FOLD_HEAD = 240
  const TEXT_FOLD_HEAD_LINES = 3

  /**
   * 多行内容 → 一行摘要：取**第一个带信息的行**、把连续空白压成一个空格、超长截断。
   *
   * 三条都是踩出来的（D356，使用者："比如 command，只显示了一个 `{`，什么信息都没有"）：
   *   ① 跳过空白行（heredoc / 缩进脚本开头常常是空的）；
   *   ② **跳过纯结构符号行**（`{` / `[`）——工具的 `input` 被 `JSON.stringify(…, null, 2)`
   *      格式化之后，第一行永远是一个 `{`，摘要就成了一个花括号；
   *   ③ 超长才截断（截在字数上，不是切成一行空白）。
   */
  function oneLine(value: string, limit = Number.POSITIVE_INFINITY): string {
    if (!value) return ''
    for (const raw of value.split('\n')) {
      const line = raw.trim().replace(/\s+/g, ' ')
      if (line === '') continue
      // 纯结构符号（`{` `[` `}` `]` 以及它们的组合）不带任何信息
      if (line.length < 4 && /^[{}[\]]+$/.test(line)) continue
      // D447：默认不截——显示长度由 CSS 按真实宽度决定（见 SUMMARY_CHARS 的注释）
      return line.length > limit ? `${line.slice(0, limit)}…` : line
    }
    return ''
  }

  /**
   * ★★ D356：从工具的 `input` 里挑**信息量最大的那一个字段**做摘要。
   *
   * 为什么不能直接 `formatInput` 再取首行：真机上出现最多的一种 input 是 codex 的
   * `command`，它有 **13 个键**（`type` / `id` / `command` / `cwd` / `exitCode` / `status` …），
   * 于是 `formatInput` 走"美化 JSON"那条路，首行是 `{` —— 界面上就只剩一个花括号。
   * 而人要看的是"这条命令在干什么"：那个字段几乎总是 `command`。
   *
   * 顺序是按真机里出现频次排的（`command` 11178 次、`file_path` 900+、`query`/`url`/`prompt` 若干）。
   * 一个都对不上时退回**单行 JSON**（至少能看出键与值，不是空的）。
   */
  const SUMMARY_KEYS = [
    'command',
    'cmd',
    'file_path',
    'filePath',
    'path',
    'notebook_path',
    'url',
    'query',
    'pattern',
    'description',
    'prompt',
    'goal',
  ] as const

  /** 把任意值压成一行文字（数组拼起来、对象走单行 JSON）。 */
  function flatValue(value: unknown): string {
    if (value === null || value === undefined) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    if (Array.isArray(value)) {
      return value.map((v) => flatValue(v)).filter((v) => v !== '').join(' ')
    }
    try {
      return JSON.stringify(value)
    } catch {
      return ''
    }
  }

  /**
   * ★ D356：命令里那层 shell 包装（`/bin/zsh -lc …`）剥掉——60 字的上限里它要吃掉十几个，
   * 而"这是一条 shell 命令"这件事工具名（`command`/`Bash`）已经说了。全文仍在展开里。
   */
  function stripShellWrapper(command: string): string {
    return command.replace(/^\S*\/(?:zsh|bash|sh)\s+-\w*c\s+/, '')
  }

  function summarizeInput(input: Record<string, unknown> | null): string {
    if (!input) return ''
    for (const key of SUMMARY_KEYS) {
      const flat = flatValue(input[key])
      if (flat.trim() === '') continue
      return key === 'command' || key === 'cmd' ? stripShellWrapper(flat) : flat
    }
    try {
      return JSON.stringify(input)
    } catch {
      return ''
    }
  }

  /**
   * 是否显示模型的**思考过程**（`thinking` 消息）。
   *
   * ══════════════════════════════════════════════════════════════════
   * 这是从一次"这段文字是从哪来的"的疑问里加上的
   * ══════════════════════════════════════════════════════════════════
   *
   * Claude Code 会在 stream-json 里输出 `thinking` 块（它的内部推理），
   * 我们如实解析并落库——但它原来在界面上**和普通输出长得一模一样**
   *（没有 `.log-text.thinking` 这条样式规则，落到了默认色）。
   *
   * 于是使用者看到一段第一人称、英文、还在斟酌"这个任务到底要什么"的文字，
   * 而它看起来就是 agent 的正式回答。**看不出这是思考，就会以为它是结论。**
   *
   * 两件事一起做：**样式上区分开**，并且**默认折叠**——思考过程通常很长
   *（一次 run 里占掉大半篇幅），把它和真正的产出混排会把产出淹掉。
   * 要排查时打开即可，选择记在本地。
   */
  /** 断线重连的退避：从 0.5s 起翻倍，封顶 10s。 */
  const INITIAL_RETRY_MS = 500
  const MAX_RETRY_MS = 10_000

  const THINKING_KEY = 'agentdeck.show-thinking'
  let showThinking = localStorage.getItem(THINKING_KEY) === '1'

  function toggleThinking(): void {
    showThinking = !showThinking
    localStorage.setItem(THINKING_KEY, showThinking ? '1' : '0')
  }

  /**
   * ★★ D355（使用者："你帮忙审视一下，当前哪些过程显示是必要的，我想尝试精简一些"）：
   * **平台记录默认收起**（`status` 那一类）。
   *
   * 为什么要它：真机上量到 39 轮聊天共 1787 行，其中 **1160 行是 `status`（65%）**——
   * 而且每一轮都重复同样几条：工作目录、宿主级技能（3 条）、codex 平台配置、命令行、
   * 沙箱、`initialize`、超时上限，还有 5% 是**把「第一句话」三块（框架/身份/任务）原样
   * 回显进日志**。这些是"平台对 CLI 说了什么"，不是"这一轮发生了什么"。
   *
   * 但它不是废数据：查"为什么它这么说"（第一句话）、"环境是不是配错了"（平台注记）时
   * 就要看它。所以**默认收起 + 一个开关**，与上面「显示思考过程」同一套做法（本地记住）。
   */
  const PLATFORM_KEY = 'agentdeck.show-platform'
  let showPlatform = localStorage.getItem(PLATFORM_KEY) === '1'

  function togglePlatform(): void {
    showPlatform = !showPlatform
    localStorage.setItem(PLATFORM_KEY, showPlatform ? '1' : '0')
  }

  $: thinkingCount = rows.filter((r) => r.kind === 'thinking').length
  $: statusCount = rows.filter((r) => r.kind === 'status').length
  $: visibleRows = rows.filter(
    (r) => (showThinking || r.kind !== 'thinking') && (showPlatform || r.kind !== 'status'),
  )
  /** 有几条是被开关收起来的（空态时要说出来，否则一个空日志看着像坏了）。 */
  $: hiddenCount = rows.length - visibleRows.length
  /**
   * 日志容器。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么必须自动滚到底
   * ══════════════════════════════════════════════════════════════════
   *
   * 原来**一点滚动都没有**：容器是 `max-height: 26rem; overflow-y: auto`，
   * 而打开一条已经跑完的任务时它是从**顶部**开始显示的。
   *
   * 于是一次 69 条消息的执行，使用者看到的是开头那几行，而**最后的产出**
   * （agent 那段正式的 `text`）在很下面——「任务执行完了，点进去看不到结果」
   * 有一半原因是这个（另一半是订阅参数用错，见文件头的说明）。
   *
   * 所以：新内容到达时自动贴底。
   */
  let logEl: HTMLDivElement
  /**
   * 使用者是不是"还在跟着看"。
   *
   * ★ 不能无条件贴底：他往上翻着读的时候，每来一条新输出就把他拽回去，
   *   等于**没法读**。所以只有他本来就在底部附近时才跟随。
   */
  let stick = true

  function onScroll(): void {
    if (!logEl) return
    const gap = logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight
    stick = gap < 40
  }

  let source: EventSource | null = null
  /** 已经收到的最大 seq。**只用于重连时接着要**，不用于决定"从哪开始"。 */
  let lastSeq = -1
  let live = true
  let retryMs = INITIAL_RETRY_MS
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  /** 当前连的是哪条 run——用来判断"换了目标要整个重来"。 */
  let connectedRunId: string | null = null

  function connect(id: string): void {
    if (!active) return
    close()
    // 从组件自己的游标接着要。首次是 -1 ⇒ 服务端补发全部历史（FR-BRIDGE-04）。
    source = openRunEventStream(id, lastSeq)
    source.onmessage = (event) => {
      let payload: { seq?: number; t?: string; [k: string]: unknown }
      try {
        payload = JSON.parse(event.data)
      } catch {
        return
      }
      retryMs = INITIAL_RETRY_MS // 收到东西了 ⇒ 退避复位
      apply(payload)
    }
    source.onerror = () => {
      // ══════════════════════════════════════════════════════════════
      // ★ 已经结束了就**不要再重连** —— 这是"一直重连"那个 bug 的客户端侧
      // ══════════════════════════════════════════════════════════════
      //
      // `EventSource` 在任何一次断开后都会**自动重连**，我们拦不住它——
      // 唯一能做的是 `close()`。所以只要已经收到终态，就必须关掉。
      //
      // 服务端那边也修了（晚订阅会补发 terminal 并结束流），两边一起
      // 才能保证：断一次 → 重连 → 拿到终态 → 关闭 → 停。
      if (!live) {
        close()
        return
      }

      // 没结束就真的断了（daemon 重启、网络抖动）：记录一行，但要**去重**。
      // 刷屏的"连接中断"会把有用的日志冲掉，而重复的行没有任何信息量。
      const last = rows[rows.length - 1]
      if (last?.kind !== 'disconnected') {
        rows = [
          ...rows,
          {
            seq: null,
            kind: 'disconnected',
            text: tx('runs.logDisconnected'),
            tool: null,
            input: null,
            output: null,
            outputTruncated: false,
          },
        ]
      }

      // ★ 自己接管重连：`close()` 之后浏览器就**不会**再自动重连了，
      //   于是重连的时机、间隔、以及从哪个序号接着要，全在我们手里。
      close()
      scheduleReconnect()
    }
  }

  function apply(event: { seq?: number; t?: string; [k: string]: unknown }): void {
    const seq = typeof event.seq === 'number' ? event.seq : null
    if (seq !== null) {
      if (seq <= lastSeq) return // 去重
      lastSeq = seq
    }
    const push = (
      kind: string,
      text: string,
      extra: Partial<{
        tool: string | null
        input: Record<string, unknown> | null
        output: string | null
        outputTruncated: boolean
      }> = {},
    ): void => {
      rows = [
        ...rows,
        {
          seq,
          kind,
          text,
          tool: extra.tool ?? null,
          input: extra.input ?? null,
          output: extra.output ?? null,
          outputTruncated: extra.outputTruncated ?? false,
        },
      ]
    }

    switch (event['t']) {
      case 'message': {
        const m = event['message'] as RunMessage
        // ★ 折叠**连续重复的 status**（2026-10-18）：claude 2.1.302 的
        //   `thinking_tokens` 流式事件曾被旧解析器当成"会话已启动"落库——
        //   一次审核 run 积了 3914 条一模一样的 status（54R25G6R），渲染
        //   4000 个 DOM 节点让浏览器直接卡死（parser 已修，新 run 不再产生；
        //   这一层兜住**存量** run，打开不卡）。
        //
        //   折叠条件只碰"**与上一条完全相同**"的 status：平台 note 也走
        //   status 通道，但它的内容不会自己连续重复——真正的重复信息
        //   没有任何信息量，留一条就够。seq 照常推进，重连去重不受影响。
        const last = rows[rows.length - 1]
        if (m.type === 'status' && last?.kind === 'status' && last.text === m.content) {
          break
        }
        // ★ 把 input / output 一起带上——它们本来就在消息里，只是原来被丢掉了
        push(m.type, m.content, {
          tool: m.tool,
          input: m.input,
          output: m.output,
          outputTruncated: m.outputTruncated,
        })
        break
      }
      case 'status': {
        push('status', tx('runs.logStatus', { status: String(event['status']) }))
        onstatus(String(event['status']))
        break
      }
      case 'progress':
        push(
          'status',
          tx('runs.logProgress', {
            summary: String(event['summary']),
            step: String(event['step']),
            total: String(event['total']),
          }),
        )
        break
      case 'usage': {
        const u = event['usage'] as { inputTokens: number; outputTokens: number; costUsdMicros: number; costSource: string }
        push(
          'status',
          tx('runs.logUsage', {
            input: u.inputTokens,
            output: u.outputTokens,
            cost: (u.costUsdMicros / 1e6).toFixed(4),
            source: tx(u.costSource === 'provider' ? 'runs.costSourceProvider' : 'runs.costSourceEstimated'),
          }),
        )
        break
      }
      case 'terminal': {
        const err = event['error'] as { message?: string } | null
        push(
          'terminal',
          tx('runs.logFinished', { status: String(event['status']) }) +
            (err?.message ? ` — ${err.message}` : ''),
        )
        live = false
        close()
        onterminal(String(event['status']))
        break
      }
      default:
        break
    }
  }

  function close(): void {
    source?.close()
    source = null
  }

  function cancelRetry(): void {
    if (retryTimer !== null) clearTimeout(retryTimer)
    retryTimer = null
  }

  /**
   * 断线后台重连。
   *
   * ══════════════════════════════════════════════════════════════════
   * 为什么自己重连，而不是让 `EventSource` 自动重连
   * ══════════════════════════════════════════════════════════════════
   *
   * 浏览器的自动重连**只会重发同一个 URL**，而那个 URL 里的 `since` 是第一次
   * 连接时的值。跑得久了以后，重连会把整段日志**再replay一遍**（客户端靠
   * 去重挡住，但流量白费）。而且它的退避策略我们看不见、也拦不住——
   * 之前那个"日志刷屏『连接中断，正在重连…』"就是这么来的。
   *
   * 自己重连可以做对两件事：**带自己的游标**（不重复拉），以及**退避**
   *（daemon 没起来时不打空转）。
   */
  function scheduleReconnect(): void {
    if (!live || !active) return
    cancelRetry()
    retryTimer = setTimeout(() => {
      retryTimer = null
      if (live && active) connect(runId)
    }, retryMs)
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS)
  }

  // ★ 换了一条 run 就**整个重来**：清空已显示的行、把游标归零、重新从头发。
  //
  //   这个组件是复用的（在任务详情里点另一条执行，`runId` 变了但组件实例
  //   没变）。不重置的话会有两种静默错误：上一条 run 的行留在屏幕上，
  //   而且游标停在上一条的序号上——新 run 的 `seq` 比它小，会被去重直接
  //   丢掉，于是**日志一片空白**。
  $: if (runId && runId !== connectedRunId) {
    connectedRunId = runId
    rows = []
    expanded = new Set()
    lastSeq = -1
    live = true
    retryMs = INITIAL_RETRY_MS
    stick = true // 新的一条 run：从底部开始跟
    cancelRetry()
    if (active) connect(runId)
  }

  $: if (!active) {
    cancelRetry()
    close()
  } else if (runId && connectedRunId === runId && live && source === null) {
    connect(runId)
  }

  // 每次渲染后：如果使用者还在跟着看，就贴到底部。
  // 首次渲染（打开一条已完成的任务）也走这里 —— 正是"要看到最后结果"的那一次。
  afterUpdate(() => {
    if (stick && logEl) logEl.scrollTop = logEl.scrollHeight
  })

  onDestroy(() => {
    cancelRetry()
    close()
  })
</script>

<div class="log-wrap" class:fill={fill}>
  {#if thinkingCount > 0 || statusCount > 0}
    <div class="log-toolbar">
      <!--
        ★ D355：两个开关并排——**平台记录**（默认收起，占行数 65%）与**思考过程**
        （默认收起，本来就有）。都是"要查才打开"的东西，也都本地记住选择。
      -->
      {#if statusCount > 0}
        <button type="button" class="btn btn--ghost btn--sm" onclick={togglePlatform}>
          {$t(showPlatform ? 'runs.hidePlatform' : 'runs.showPlatform', { count: statusCount })}
        </button>
      {/if}
      {#if thinkingCount > 0}
        <button type="button" class="btn btn--ghost btn--sm" onclick={toggleThinking}>
          {$t(showThinking ? 'runs.hideThinking' : 'runs.showThinking', { count: thinkingCount })}
        </button>
        <span class="faint fs-xs">
          {$t('runs.thinkingNote')}
        </span>
      {/if}
    </div>
  {/if}

  <div class="log" class:fill={fill} bind:this={logEl} onscroll={onScroll}>
    {#if visibleRows.length === 0}
      <div class="log-row">
        <span class="log-seq">·</span>
        <span class="hint" data-log-empty>
          <!--
            ★ D351：**已经收尾却一条都没有**要说实话。原来这里一律写「等待输出…」，
               而"跑完了但 `logs/` 被清过"（那份目录按 D281 只为排查、可随时删）也会落到
               这一句上——它看起来像"还在跑"，使用者会一直等。`live` 在收到终态时置 false，
               所以这个区分不需要调用方传任何东西。
          -->
          {$t(
            hiddenCount > 0
              ? 'runs.hiddenByToggles'
              : live
                ? 'runs.waitingOutput'
                : 'runs.logGone',
            { count: hiddenCount },
          )}
        </span>
      </div>
    {/if}
    {#each visibleRows as row, i (i)}
      {@const open = expanded.has(i)}
      <!--
        ★★ D355（使用者："哪些过程显示是必要的，我想尝试精简一些"）：
          **一次工具调用 = 一行**（工具名 + 命令首行前 60 字）、**一条工具输出 = 一行**
          （首行摘要），要全文点「展开全部」。
        为什么必须这么改（真机 39 轮聊天量出来的）：
          · `tool_result` 占全部日志字节的 **49%**（平均 3.5 KB/条），而 `content` 与
            `output` 是**同一段文本** ⇒ 旧写法把每条输出显示了**两遍**（正文全文 + pre 预览）；
          · `tool_use` 占 26.7%（命令首行中位 145 字、最长 709 字），预览塞在会换行的 `pre` 里
            ⇒ 一条调用 2–4 行；
          · 真正要读的 `text`（agent 中途说的话）只占 4.6%。
      -->
      {@const detail = row.kind === 'tool_use' ? formatInput(row.input) : row.kind === 'tool_result' ? row.text : ''}
      {@const flat = row.kind === 'tool_use' ? oneLine(summarizeInput(row.input)) : oneLine(detail)}
      {@const canExpand = detail.trim() !== '' && (detail.length > SUMMARY_CHARS || detail.includes('\n'))}
      <!--
        ⚠️ ★ D364：这里**必须是 HTML 注释**，不能写 JS 的块注释——它不在 script 里，
        Svelte 会把注释体当**文本**原样渲染，于是每一行前面都多出一段乱码
        （使用者连着报了两轮"莫名奇妙出了一堆乱乱的文字"）。
        ⚠️ 而且**注释体里不许再出现注释的起止符号**：第一版修订时我在注释里写了
        一对起止符号举例，那一对内层的结束符号直接把注释提前截断，剩下的半截又漏成了
        文本（同一个症状的第二形态）。举例就用说的，别写符号。
        正文（text）行也可能是几屏长的，所以折叠它并给一个展开按钮；
        与 tool_use / tool_result 的 canExpand 是两件事（那两个是输入输出）。
      -->
      {@const textFold =
        row.kind === 'text' &&
        (row.text.length > TEXT_FOLD_CHARS || row.text.split('\n').length > TEXT_FOLD_LINES)}
      {@const textOpen = !textFold || expanded.has(i)}
      <div class="log-row">
        <!--
          ★★ D370（使用者："隐藏平台显示记录后，行数重新计算"）：
          左列的数字现在是**当前显示的行的序号**（1 起、连续），不是消息流里的 `seq`。
          隐藏平台记录/思考之后，用原始 seq 会留下一串空洞（0、1、2、7、8、12…），
          而人在"过程"里说的"第几行"指的是**眼前这个列表**的第几行。
          ⚠️ 原始 seq 仍留在 `title` 上：要与磁盘上那份 jsonl 对照时还找得到。
        -->
        <span class="log-seq" title={row.seq === null ? '' : `原始序号 ${String(row.seq)}`}
          >{i + 1}</span
        >
        <div class="log-body">
          <span class="log-text {row.kind}">
            {#if row.kind === 'thinking'}<span class="thinking-tag">{$t('runs.thinkingTag')}</span>{/if}
            {#if row.kind === 'tool_use'}
              <span class="tool-name">{row.tool ?? ''}</span>
              {#if !open && flat}<span class="tool-arg ellipsis">{flat}</span>{/if}
            {:else if row.kind === 'tool_result' && !open}
              <!-- ★ D447：一行由 CSS 按宽度截（原来在 JS 里按 60 字截，宽处浪费） -->
              <span class="ellipsis">{flat}</span>
            {:else if textFold && !textOpen}
              {(row.text.split('\n').slice(0, TEXT_FOLD_HEAD_LINES).join('\n').slice(0, TEXT_FOLD_HEAD) + '…')}
            {:else}
              {row.text}
            {/if}
          </span>

          <!--
            ★★ D371（使用者："展开按钮在右侧，展开后收起按钮跑到左侧最下，不合理；
               位置要保持在右侧最上的位置，方便用户操作"）：
            **按钮块必须排在正文块之前**。`.log-body` 是 flex-wrap：
            正文 `pre` 是 `flex-basis: 100%`（独占一整行），排在按钮**前面**时按钮会被挤到
            下一行的行首（= 左下）；排在**前面**时按钮留在第一行右侧，正文在它下面。
            ⚠️ 展开与收起是同一个按钮（只是文案变），位置不动。

            ★ 2026-10（紧凑性）：折叠按钮与"输出已被截断"提示原来各占一行
              ——合并进同一行（按钮左、提示右，中间留 gap）。
          -->
          {#if canExpand || textFold || row.outputTruncated}
            <span class="payload-meta">
              {#if canExpand}
                <button type="button" class="btn btn--ghost btn--sm tiny" onclick={() => toggleRow(i)}>
                  {$t(open ? 'runs.collapsePayload' : 'runs.expandPayload', { count: detail.length })}
                </button>
              {:else if textFold}
                <button type="button" class="btn btn--ghost btn--sm tiny" onclick={() => toggleRow(i)}>
                  {$t(textOpen ? 'runs.collapsePayload' : 'runs.expandText', { count: row.text.length })}
                </button>
              {/if}
              {#if row.outputTruncated}
                <span class="faint fs-xs">{$t('runs.outputTruncated')}</span>
              {/if}
            </span>
          {/if}

          <!-- 展开之后才铺全文（`pre` 会保留换行；默认收起时**一个字都不多占**） -->
          {#if row.kind === 'tool_use' && open && detail.trim()}
            <pre class="payload">{detail}</pre>
          {/if}
        </div>
      </div>
    {/each}
  </div>
</div>

<style>
  .log-wrap {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    overflow: hidden;
  }

  /* ★ D69.12：fill（详情页日志主视图）——作为 flex 链的中间环：
     run-section(flex col) → log-wrap(flex 1) → .log(flex 1 内部滚动)。
     `overflow: hidden` 保住圆角，内部滚动由 .log 自己负责。 */
  .log-wrap.fill {
    flex: 1 1 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .log-toolbar {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-2) var(--sp-3);
    background: var(--surface);
    border-bottom: 1px solid var(--line);
  }

  .log-toolbar .btn--ghost {
    padding: var(--sp-1) var(--sp-2);
  }

  .log {
    border: 0;
    border-radius: var(--radius-none);
    max-height: 26rem;
    overflow-y: auto;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: var(--sp-2) var(--sp-3);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    line-height: 1.55;
  }

  /* ★ D69.12：详情页主视图的日志吃满剩余空间（flex:1 + min-height:0 内部滚动）。
     D69.11 用 `calc(100vh - 19rem)` 定高——但下面的判决/元数据区还在，整栏
     仍然溢出、出现**外置滚动条**（使用者报双滚动条）；flex 链精确吃掉剩余
     空间，外置滚动消失。 */
  .log.fill {
    max-height: none;
    height: auto;
    flex: 1 1 0;
    min-height: 0;
  }

  .log-row {
    display: flex;
    gap: var(--sp-3);
    padding: var(--sp-1) 0;
  }

  /* 序号用固定宽度并右对齐：运行中它会不断变宽，不定宽会让整列文字
     在每一行重排时轻微横移，看久了很晃 */
  .log-seq {
    flex: 0 0 2.5rem;
    text-align: right;
    color: var(--text-faint);
    user-select: none;
  }

  /**
   * ★★ D355：正文这一格改成**横排**：一行摘要 + 右侧那颗「展开全部」挤在**同一行**里。
   *
   * 原来按钮是块级的、自己占一行 ⇒ 每条工具调用/输出实际占**两行**（摘要一行、按钮一行），
   * 一屏能看见的条数直接少一半——这与"精简"正好相反。展开之后铺全文的 `pre` 用
   * `flex-basis: 100%` 换到下一行，所以"展开"仍然是一整块。
   */
  .log-body {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--sp-2);
  }

  .log-body > .log-text {
    flex: 1 1 12rem;
    min-width: 0;
  }

  /* 展开之后的全文（多行 pre）独占一整行 */
  .log-body > .payload {
    flex: 1 1 100%;
  }

  .log-text {
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-dim);
    display: block;
  }

  /* 工具名单独一个标签：它与"调用工具 X"那句是重复信息，
     但重复在这里有用——扫一眼就能定位到用了哪个工具 */
  .tool-name {
    display: inline-block;
    margin-left: var(--sp-2);
    padding: 0 var(--sp-1);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-sm);
    color: var(--accent);
    font-size: var(--fs-sm);
    user-select: none;
  }

  /**
   * 工具输入 / 输出的正文。
   *
   * 用 `<pre>` 是因为它们本质上是**结构化数据的原文**（JSON、文件内容、
   * 命令输出）——按普通文字排版会把缩进和换行吃掉，而那恰恰是排查时
   * 最需要保留的东西。
   */
  .payload {
    margin: var(--sp-1) 0 0;
    padding: var(--sp-2);
    background: var(--bg);
    border-left: 2px solid var(--line-strong);
    border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
    white-space: pre-wrap;
    word-break: break-word;
    color: var(--text-dim);
    font-size: var(--fs-sm);
    max-height: 22rem;
    overflow-y: auto;
  }

  .log-row + .log-row {
    /* ⚠️ 原来是 rgba(255,255,255,0.03)——暗色专用，亮色底下看不见分隔线 */
    border-top: 1px solid var(--line);
  }

  /* 这一格是「展开/收起」的小三角：只留横向内距，字号由 `btn--sm` 给 */
  .tiny {
    padding: 0 var(--sp-2);
  }

  .payload-meta {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    flex: none;
  }

  /* 用颜色区分消息类型，但**克制**：只有真正需要区分的才上色 */
  .log-text.text { color: var(--text); }

  /**
   * ★ D355：工具调用的**命令摘要**（工具名后面那一截）。等宽 + 副信息色：
   * 它和命令本身同一族，但**不是**要读的正文（正文是 `text` 那几段）。
   */
  .tool-arg {
    margin-left: var(--sp-2);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    color: var(--text-faint);
  }

  /**
   * ★★ D447（使用者："过程描述很容易被截断，明明还有很多空间"）：
   *   折叠预览**不再在 JS 里按字数截**，改成"占满这一行、超出才省略号"。
   *
   * 为什么必须这么改：可用宽度是**运行时**才知道的——同一个组件在侧栏是窄的、在过程
   * 弹窗里是全宽的，而原来固定 60 字，于是宽处一大片空白、窄处正好。
   * 高度仍然是**一行**（D355 的意图：一次工具调用不许多占行），只是这一行用满了。
   *
   * 实现细节（踩过的坑）：
   *   · `text-overflow` 只对**受宽度约束**的盒子生效 ⇒ tool_use 那一行先变成 flex
   *     （`.log-text.tool_use`），摘要 `flex: 1 1 auto`；三件套（nowrap / hidden / ellipsis）
   *     与 `min-width: 0` **一律走全局 `.ellipsis`**（D190 的纪律：截断只有一种写法，
   *     组件样式里只留自己的 flex/布局）。
   *   · tool_result 的折叠预览是纯文本，直接挂 `.ellipsis`（包一层 span 才有盒子可裁）。
   */
  .log-text.tool_use {
    display: flex;
    align-items: baseline;
  }

  .tool-name {
    flex: 0 0 auto;
  }

  /* 摘要吃掉这一行剩下的宽度（`min-width: 0` 由全局 `.ellipsis` 给） */
  .tool-arg {
    flex: 1 1 auto;
  }

  /**
   * tool_result 的折叠预览：**与 tool_use 同一套排法**（这一行也要能容下右边的展开按钮）。
   *
   * ⚠️ 两处都不是"随手加的"：
   *   · `.ellipsis` 的三件套（nowrap / hidden / ellipsis）在**行内非置换元素上不生效**
   *     （没有盒子可裁），所以预览要块级化——作为 flex 子项已经会被 blockify，这里
   *     显式写出来是为了不依赖"父元素恰好是 flex"这个巧合；
   *   · ★ 探针实测踩到的（`chat.turnDetailCompact` 的「输出行高」从 22 变 37）：预览
   *     不截字符之后它的 max-content 有整段输出那么宽，`.log-text.tool_result` 作为
   *     `.log-body`（flex-wrap）的子项就会被撑到**整行宽**，右边那颗「展开」被挤到下一行
   *     ——一次工具输出变成两行高。所以这一格自己也要能**跟着让位**：容器 `flex: 1 1 auto`
   *     + `min-width: 0`，预览再 `flex: 1 1 auto`，截断交给全局 `.ellipsis`。
   */
  .log-text.tool_result {
    display: flex;
    align-items: baseline;
    flex: 1 1 auto;
    min-width: 0;
  }

  .log-text.tool_result > .ellipsis {
    flex: 1 1 auto;
  }

  /**
   * ★ 思考过程必须**看得出来是思考**。
   *
   * 原来没有这条规则，于是它落到默认色，和正式输出长得一样——
   * 而它读起来是第一人称、还在斟酌任务的内部独白。**看不出这是思考，
   * 就会把它当成结论。**
   *
   * 用"更暗 + 斜体 + 左侧色条 + 前缀标签"四重区分：单靠颜色不够
   *（色弱、或者屏幕对比度低时就没了）。
   */
  .log-text.thinking {
    color: var(--text-faint);
    font-style: italic;
    border-left: 2px solid var(--line-strong);
    padding-left: var(--sp-3);
  }

  .thinking-tag {
    display: inline-block;
    margin-right: var(--sp-2);
    padding: 0 var(--sp-1);
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-sm);
    font-style: normal;
    font-size: var(--fs-xs);
    color: var(--text-faint);
    user-select: none;
  }
  .log-text.tool_use { color: var(--accent); }
  .log-text.tool_result { color: var(--text-faint); }
  .log-text.status { color: var(--text-faint); font-style: italic; }
  /* 断连用 warn 色：它是"需要注意"而不是"出错"——而且重复的那几行已被去重 */
  .log-text.disconnected { color: var(--warn); }
  .log-text.terminal { color: var(--good); }
  .log-text.error { color: var(--bad); }
</style>
