<script lang="ts">
  /**
   * 文件查看器：一份文件能看两面的浮层。
   *
   * ══════════════════════════════════════════════════════════════════
   * 「渲染」只许加标记，「原文」一个字都不许动
   * ══════════════════════════════════════════════════════════════════
   *
   * 这一栏里的文件是 **agent 写的**，而使用者要靠它判断"到底做成了什么"。
   * 所以这个查看器必须能回答一个很具体的问题：**我现在看到的，是不是磁盘上那个
   * 文件？** 于是「原文」的定义是死板的：服务端 `/file` 发回来的那串字节，按
   * UTF-8 解出来的文本——不格式化、不重排、不加行号、不加颜色。唯一动过的一层是
   * 浏览器必须转义 `< > &`（否则文件里一个 `</textarea>` 就能把页面搞坏）。
   *
   * 判断（分类、默认哪一面、要不要着色、语言映射）全在 `lib/file-view.ts` 里，
   * 由 `file-view.test.ts` 钉住——`apps/web` 没有组件级测试，写在这里的判断只能
   * 靠手点界面验证，而"Markdown 被当纯文本显示"这种错**不报错**。
   *
   * ══════════════════════════════════════════════════════════════════
   * 音视频：**一个字节都不自己下载**，URL 直接交给播放器
   * ══════════════════════════════════════════════════════════════════
   *
   * 使用者报的是「展示页面目前不支持视频文件显示」，而根因有两层（服务端
   * 把 `.mp4` 认成 octet-stream；这条路由又把整份文件读进内存）。修法见
   * `workdir-files.ts` 顶上第三段。**这里**那一层的要点是：
   *
   * 查看器**不许**去 `fetch` 一段视频——那会把几百 MB 拉进页面内存（`fetch`
   * 拿的是完整 body，`<video>` 才会按 Range 去取）。所以取字节还是交 URL 给
   * 播放器，由 `lib/file-view.ts` 的 `previewMode` 按后缀分流（那里的注释写了
   * 为什么这条判断只能按后缀）。
   *
   * ⚠️ 「原文」面对音视频**不存在**（`hasFace`）：把几百 MB 拉回来 hex dump
   *    前 512 字节是荒谬的。要看字节请用右侧的「在新标签页打开」。
   *    ⚠️ 而"画不画那对切换按钮"必须**按后缀当场算**（`shownKind`），不能等
   *    `load()` 赋的 `kind`——那会晚一拍，实测症状是"视频能放，标题栏上却还挂着
   *    「渲染 | 原文」"（布局探针抓到的）。
   *
   * ══════════════════════════════════════════════════════════════════
   * HTML 那一面沿用文件响应自己的 CSP，不放宽
   * ══════════════════════════════════════════════════════════════════
   *
   * `iframe sandbox="allow-scripts"`，**没有** `allow-same-origin`：脚本能跑、
   * 页面能画出来（那次任务的产出是一个 p5.js 画布页，禁脚本时点开是一片空白），
   * 但它落在不透明源里，读不到 daemon 的任何接口。这与"在新标签页打开"是**同一
   * 套属性**——就地看只是省一次跳转，安全边界一个字不动。
   *
   * ⚠️ **PDF 是唯一的例外**（D503）：它的 iframe **不带** `sandbox` 属性，
   *    否则 Chrome 的内置阅读器根本不启动（点开是一块灰）。放宽的只是这一层，
   *    响应那条 CSP 原样保留 ⇒ PDF 仍然在不透明源里。量过的六种组合见 `pdf`
   *    那一支上面的注释。
   */
  import { tick } from 'svelte'
  import { highlightCode } from '../lib/highlight.ts'
  import { enhanceMarkdownAction } from '../lib/markdown-enhance.ts'
  import { Modal } from '@agentdeck/ui/components'
  import { t } from '../lib/i18n.ts'
  import { renderMarkdown, stripFrontmatter } from '../lib/markdown.ts'
  import { markdownHtmlMode } from '../lib/markdown-html.ts'
  import { humanSize } from '../lib/workdir-view.ts'
  import {
    CSV_MAX_COLS,
    HEX_PEEK_BYTES,
    absolutePathForReveal,
    fileKindOf,
    faceForOpening,
    fillsViewerBody,
    fileBrowserUrl,
    fileTabUrl,
    fileUrl,
    hasFace,
    showsFaceSwitch,
    mediaFailureReason,
    mediaKindOf,
    pathForCopy,
    previewMode,
    hexDump,
    languageOf,
    parseCsv,
    refineKind,
    rawFaceIsHex,
    highlightDecision,
    splitPath,
    isHomePath,
    resolveRelativePath,
    type FileFace,
    type FileKind,
  } from '../lib/file-view.ts'
  import { readApi, type WorkDirFile } from '../lib/api.ts'
  import {
    performFileOpen,
    readFileOpenPlan,
    readFileResponse,
    revealPath,
    saveTextFile,
  } from '../lib/file-actions.ts'
  import {
    FILE_VIEWER_EDIT_MAX_BYTES,
    type FileOpenPlan,
  } from '../lib/file-open-policy.ts'
  import { showToast } from '../lib/view.ts'
  import { askConfirm } from '../lib/confirm.ts'
  import FileLinesView from './FileLinesView.svelte'

  /** 接口前缀：`/api/runs/<id>` 或 `/api/conversations/<id>`。 */
  export let base: string
  /**
   * ★★ D467（使用者："FileViewer 增加行号，对 `…/SKILL.md:129`，可以跳转到 129 的位置"）：
   * 从正文点进来时带的行号（`null` = 不跳）。
   *
   * 两件事都靠它：**开面就切到"原文"**（渲染后的 Markdown 没有行号概念，跳不过去），
   * 以及滚到那一行并高亮。
   */
  export let focusLine: number | null = null
  /** HTML 渲染页要跳到的片段（例如 `#L40`）；Markdown/代码的行号仍走 `focusLine`。 */
  export let focusFragment: string | null = null
  /** 要看的那个文件；`null` = 关着。 */
  export let entry: WorkDirFile | null = null
  export let onclose: () => void = () => {}

  /**
   * ★★ D505：工作目录的**绝对路径**（聊天页传 `actualWorkDir`、任务页传 `WorkDirTree` 的
   *    `path`）。**只有目录链接用得上**（`POST /api/fs/reveal` 要绝对路径）；文件链接走
   *    接口基址就够。空串 = 还不知道 ⇒ 点目录链接时如实说一句，而不是静默没反应。
   */
  export let workDir = ''

  /**
   * ══════════════════════════════════════════════════════════════════
   * ★★ D505：**查看器自己能往下走**——文档里的链接就地打开，还能回来
   * ══════════════════════════════════════════════════════════════════
   *
   * 使用者的原话：「打开 pstack-zh/README.md，在 FileViewer 中，我点击 bug-fix，
   * 我也期待用 FileViewer 打开，但有办法回到 pstack-zh/README.md 的状态」。
   *
   * 原来点了是**新标签页里的原始 Markdown 文本**：排版没了、链接没了，要回去只能关标签页。
   *
   * 为什么是栈而不是"面包屑"：问的是"回到**那个状态**"，而状态不只是哪个文件——
   * 还包括**滚到哪儿、在渲染面还是原文面、从哪一行点进来的**。所以栈帧把这四样一起存。
   *
   * ⚠️ `viewed` 与 `entry` 分开：就地跳转只改这里，父组件的状态不动（它只想说"打开这一个"）。
   *    父组件换了一份文件时，下面那个同步块会把现场重置（栈清空、行号跟过去）。
   */
  let viewed: WorkDirFile | null = null
  /** 当前这一份要跳到第几行（`null` = 不跳）。来源是父组件的 `focusLine` 或链接里的 `:129`。 */
  let navLine: number | null = null
  /** 当前 HTML 渲染页要保留的 URL 片段（`null` = 无片段）。 */
  let navFragment: string | null = null
  interface NavFrame {
    entry: WorkDirFile
    /** 离开时的滚动位置——不存它，"回到 README.md"只是又打开一次，不是回到原处。 */
    scrollTop: number
    face: FileFace
    line: number | null
    fragment: string | null
    plan: FileOpenPlan | null
  }
  /** 走过的路（栈底是父组件打开的那一份）。 */
  let navStack: NavFrame[] = []
  /** 正在回退到的那一帧；`load()` 收尾时用它把滚动位置与面还原。 */
  let restore: NavFrame | null = null
  /** `entry` 上一次的样子——用它判"是父组件换了文件"还是"我们自己跳的"。 */
  let entryFromParent: WorkDirFile | null = null

  $: canGoBack = navStack.length > 0
  $: if (entry !== entryFromParent) {
    entryFromParent = entry
    viewed = entry
    navLine = focusLine
    navFragment = focusFragment
    navStack = []
    restore = null
  }

  let loading = false
  /** 能不能写由 daemon 的打开计划决定；前端不再按路径或 base 猜。 */
  $: editBlockedBySize =
    viewed !== null &&
    openPlan !== null &&
    planPath === viewed.path &&
    openPlan.canWrite &&
    openPlan.sizeBytes > FILE_VIEWER_EDIT_MAX_BYTES &&
    !readonlyLines
  $: canEdit =
    viewed !== null &&
    openPlan !== null &&
    planPath === viewed.path &&
    openPlan.canWrite &&
    !editBlockedBySize &&
    !readonlyLines
  $: canEditText =
    canEdit &&
    !loading &&
    viewed !== null &&
    hasFace(kind, 'raw') &&
    !rawFaceIsHex(kind, viewed.path)
  let edited = ''
  let saving = false
  let saveError = ''
  let editorElement: HTMLTextAreaElement | null = null
  let editorGutterElement: HTMLPreElement | null = null
  $: dirty = canEdit && edited !== text
  $: editedTooLarge = canEdit && new TextEncoder().encode(edited).byteLength > FILE_VIEWER_EDIT_MAX_BYTES
  let error = ''
  /** 原始字节——二进制那一面要用它（十六进制）。 */
  let raw = new Uint8Array()
  let bytes = 0
  let text = ''
  let contentType = ''
  let kind: FileKind = 'text'
  let readonlyLines = false
  /** 后缀当场能看出来的那一类（音视频）；其余是 `null`。见下面 `shownKind` 的注释。 */
  let mediaKind: 'video' | 'audio' | null = null
  /** 渲染时真正该用的类别：媒体看后缀，其余看 `load()` 取回来的结论。 */
  let shownKind: FileKind = 'text'
  let face: FileFace = 'rendered'
  /** 高亮之后的 HTML（空串 = 这一面没有高亮）。 */
  let highlighted = ''
  /** 没高亮时给一句解释（太大 / 认不出语言）——不解释的话使用者只会以为坏了。 */
  let noHighlight: '' | 'tooBig' | 'unknownLanguage' = ''
  let jsonBroken = false
  let copied = ''
  let pathCopied = ''
  /**
   * 播放器报错了吗。
   *
   * ⚠️ 要有这个：`.mkv` / `.avi` 这类容器 Chrome 放不了，而"黑框里什么都没有"
   *    看起来像**我们**坏了。所以放不出来时如实说一句"这个容器/编码浏览器放不了，
   *    可以到新标签页或磁盘上打开"。
   */
  let mediaFailed = false
  /**
   * 放不出来时**是谁的事**（决定说哪一句话）。
   *
   * ⚠️ 两种失败长得一模一样（一口黑框 + 播放器 error），但处置完全不同：daemon 还是
   *    旧的那份 ⇒ "重启 daemon 之后就能放"；接口是对的而浏览器不认这个容器/编码 ⇒
   *    "不是文件坏了，去新标签页或磁盘上看"。判据在 `mediaFailureReason`（纯函数、有
   *    测试）。⚠️ 探测只在**已经失败之后**才发：正常播放那条路上一次多余的请求都没有。
   */
  let mediaReason: 'unsupportedByDaemon' | 'unsupportedByBrowser' = 'unsupportedByBrowser'

  $: parts = viewed === null ? { dir: '', name: '' } : splitPath(viewed.path)
  $: pathToCopy = viewed === null ? '' : pathForCopy(workDir, viewed.path)
  /** 原文按行拆开——行号槽、逐行高亮都用它（`text` 是解码后的文本）。 */
  $: lines = text === '' ? [] : text.split('\n')
  /** 可编辑原文以编辑缓冲为准，增删行时行号槽同步变化。 */
  $: gutterLines = face === 'raw' && canEdit ? (edited === '' ? [] : edited.split('\n')) : lines

  function syncEditorScroll(): void {
    if (editorElement !== null && editorGutterElement !== null) {
      editorGutterElement.scrollTop = editorElement.scrollTop
    }
  }

  /**
   * 跳到 `focusLine`：高亮那一行（`data-fv-line`）并滚到视野中间。
   *
   * `scrollIntoView` 而不是算 scrollTop：行号槽与正文是**同高的两列**，把槽里那一行
   * 滚到中间，正文里同一行也就落在中间（两侧 line-height 相同）——比按行高做乘法稳。
   */
  async function jumpToFocusLine(): Promise<void> {
    if (navLine === null) return
    await tick()
    if (face === 'raw' && canEdit && editorElement !== null) {
      const lineHeight = Number.parseFloat(getComputedStyle(editorElement).lineHeight) || 18
      editorElement.scrollTop = Math.max(
        0,
        (navLine - 1) * lineHeight - (editorElement.clientHeight - lineHeight) / 2,
      )
      syncEditorScroll()
      return
    }
    const el = document.querySelector(`[data-fv-line="${navLine}"]`)
    el?.scrollIntoView({ block: 'center' })
  }
  /**
   * 这一份文件**按哪一类渲染**。
   *
   * ══════════════════════════════════════════════════════════════════
   * 音视频按**后缀当场**定，不押在 `kind` 上（探针抓过一次）
   * ══════════════════════════════════════════════════════════════════
   *
   * `kind` 是在 `load()` 里赋的，而 `load()` 对普通文件是**异步的**（要 `await
   * fetch`）。把"要画哪些按钮、画哪个分支"押在它上面，就会出现"这一轮渲染用着
   * 上一份文件的类别"的时间差——实测到的症状是：一段视频**放出来了**（分支对了），
   * 而标题栏上**还挂着「渲染 | 原文」那对按钮**（那是上一份代码文件的类别算出来的）。
   * 使用者看到的是"这段视频居然能切回原文"，点进去只会得到一屏十六进制。
   *
   * 后缀**同步可得**（`mediaKindOf`），所以用它做渲染判据就没有这个时间差；
   * 其余类别的判据必须等字节回来（`.md` 与 `.txt` 在服务端都是 `text/plain`），
   * 那些照旧用 `kind`。
   */
  $: mediaKind = viewed === null ? null : mediaKindOf(viewed.path)
  $: shownKind = mediaKind ?? kind
  /** 有独立承载面的预览吃满正文余量；不会改变弹窗本身固定的外层高度。 */
  $: contentFillsViewerBody =
    viewed !== null && fillsViewerBody(kind, face, readonlyLines)
  /*
   * ★ D309：只有**两面都真有东西**时才画切换器（`showsFaceSwitch`）。纯文本的
   *   「渲染」面与「原文」面逐字相同，画一个切了也不变的按钮是噪声——使用者的原话
   *   "把没有支持渲染的格式上面的渲染模式选项去掉"。二进制/PDF/音视频只有一面，
   *   本来就不画（见 file-view.ts 的 hasFace）。
   */
  $: canSwitchFace = viewed !== null && !readonlyLines && showsFaceSwitch(shownKind)
  $: sizeText = bytes === 0 ? '' : humanSize(bytes)
  /** 已经为哪个路径取过——`viewed` 变了就重取。 */
  let loadedPath: string | null = null
  let openPlan: FileOpenPlan | null = null
  let planPath = ''
  let openingExternal = false
  let navigating = false
  $: if (viewed !== null && viewed.path !== loadedPath) void load(viewed)

  /** 关掉浮层时把上一份内容清掉——不然下次打开会先闪一下上一个文件。 */
  $: if (viewed === null && loadedPath !== null) {
    loadedPath = null
    text = ''
    raw = new Uint8Array()
    bytes = 0
    highlighted = ''
    error = ''
    copied = ''
    pathCopied = ''
    openPlan = null
    planPath = ''
    readonlyLines = false
  }

  function externalMode(plan: FileOpenPlan): 'default' | 'reveal' {
    return plan.canOpenDefault ? 'default' : 'reveal'
  }

  async function openExternal(path: string, plan: FileOpenPlan, name: string): Promise<void> {
    const mode = externalMode(plan)
    await performFileOpen(base, path, mode)
    showToast(
      $t(mode === 'default' ? 'files.openedDefault' : 'files.revealedInFileManager', { name }),
    )
  }

  async function load(target: WorkDirFile): Promise<void> {
    loadedPath = target.path
    loading = true
    readonlyLines = false
    // 换了一份文件 ⇒ 存在性的结论要重新问（同一个写法在不同目录下指向不同文件）
    missingPaths = new Set()
    verifiedPaths = new Set()
    /** 这一次要看的是哪一帧（回退）——`null` = 前进/首次打开。 */
    let restoreFrame: NavFrame | null = null
    error = ''
    /*
     * ★★ D464（使用者报的"文件打不开"）：**`base` 必须是接口基址**，不是磁盘路径。
     *
     * `fileUrl()` 直接拼 `${base}/file?path=…`，所以传一个 `/Users/…/chat-<id>` 进来时，
     * 请求会打到 `/api/Users/…/file` ⇒ 404 ⇒ 界面上是一句"HTTP 404"，而使用者读成
     * "这个文件打不开"。那种错只有真去点一次才看得见（类型检查完全看不出来），
     * 所以这里当场截住并把话说白：错的是**调用方传的 base**，不是文件。
     */
    if (!base.startsWith('/api/')) {
      error = `FileViewer 的 base 必须是接口基址（形如 /api/…），拿到的是「${base}」`
      loading = false
      return
    }
    try {
      const plan =
        openPlan !== null && planPath === target.path
          ? openPlan
          : await readFileOpenPlan(base, target.path)
      if (loadedPath !== target.path) return
      openPlan = plan
      planPath = target.path
      if (plan.action !== 'viewer') {
        await openExternal(target.path, plan, target.name)
        if (loadedPath === target.path) onclose()
        loading = false
        return
      }
    } catch (err) {
      if (loadedPath === target.path) {
        error = err instanceof Error ? err.message : String(err)
        loading = false
      }
      return
    }
    bytes = 0
    text = ''
    highlighted = ''
    noHighlight = ''
    jsonBroken = false
    copied = ''
    pathCopied = ''
    mediaFailed = false
    mediaReason = 'unsupportedByBrowser'

    if (openPlan?.viewerMode === 'readonly-lines') {
      readonlyLines = true
      kind = 'text'
      contentType = ''
      text = ''
      raw = new Uint8Array()
      bytes = target.sizeBytes
      face = 'raw'
      noHighlight = ''
      jsonBroken = false
      loading = false
      return
    }

    // ── 音视频：不下载，URL 交给播放器（见文件顶上那一段）──
    //
    // 类型由**后缀**定（`mediaKindOf`），因为这正是 `previewMode` 分流的依据，
    // 两者必须一致；真实类型仍在服务端给的 content-type 里，而播放器自己会去读它。
    // 大小直接用目录列表里的那个数——不必为了显示"多大"去下载整份文件。
    const media = mediaKindOf(target.path)
    if (previewMode(target.path) === 'stream' && media !== null) {
      kind = media
      contentType = ''
      text = ''
      raw = new Uint8Array()
      bytes = target.sizeBytes
      face = 'rendered'
      loading = false
      return
    }

    try {
      const res = await readFileResponse(fileUrl(base, target))
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        let detail = body.slice(0, 200)
        try {
          const parsed = JSON.parse(body) as { error?: unknown }
          if (typeof parsed.error === 'string') detail = parsed.error
        } catch {
          // 非 JSON 响应就保留原始文本，至少让 HTTP 状态与正文都可见。
        }
        throw new Error(detail === '' ? `HTTP ${res.status}` : detail)
      }
      const buf = new Uint8Array(await res.arrayBuffer())
      raw = buf
      bytes = buf.length
      contentType = res.headers.get('content-type') ?? ''
      // 扩展名会说谎：字节含 NUL 或不是合法 UTF-8 就说明它其实是二进制——但**只对
      // 文本类问**这个问题（image / pdf 是服务端的明确表态，PNG 天然不是 UTF-8）。
      // 判定必须在解码之前基于原始字节完成，否则非法序列已经被替换成 U+FFFD。
      kind = refineKind(fileKindOf(contentType, target.path), buf)
      text = kind === 'binary' ? '' : new TextDecoder('utf-8', { fatal: false }).decode(buf)
      // ★ D245：编辑缓冲与只读文本**同一刻**同步——漏了这一行，原文面是空的、
      //   dirty 恒真（"没改动也提示"就是这个）
      edited = text
      saveError = ''
      face = faceForOpening(kind, navLine !== null)
      await prepare(kind, target.path)
      restoreFrame = restore
      restore = null
      // 面要先定下来（它决定内容高度），再还原滚动位置
      if (restoreFrame !== null) face = restoreFrame.face
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    } finally {
      loading = false
    }
    /*
     * ★★ D505：回退时把**滚动位置与面**一起还原（问的是"回到那个状态"，不是"又打开一次"）；
     *    前进时把滚动拉到顶部（内容就地替换，不重置会停在上一份文件的位置）。
     *
     * ⚠️ 这两行必须在 `finally` **之后**：`loading` 期间模板画的是一副骨架
     *    （`{:else if loading}`），浮层里**没有任何内容**——那时读 `scrollHeight` 得到
     *    的就是视口高度（实测 681px，而真内容是 6663px），写 `scrollTop = 900` 会被
     *    钳成 **0**。第一版把它写在 `try` 里，于是"返回之后永远回到顶部"，
     *    日志里连着三十帧都是 681px 的空壳。
     */
    await restoreScroll(restoreFrame === null ? 0 : restoreFrame.scrollTop)
    void jumpToFocusLine()
  }

  /** 算出「渲染」面要用的东西：高亮、JSON 能不能解析。 */
  async function prepare(k: FileKind, path: string): Promise<void> {
    if (k === 'json') {
      try {
        JSON.parse(text)
      } catch {
        // 解析不了就按原文显示，并说出来——不假装它是合法 JSON
        jsonBroken = true
        return
      }
    }
    if (k === 'code' || k === 'json') {
      const decision = highlightDecision(k, bytes)
      if (decision === 'empty' || decision === 'plain') return
      const lang = k === 'json' ? 'json' : languageOf(path)
      if (lang === null) {
        noHighlight = 'unknownLanguage'
        return
      }
      if (decision === 'too-large') {
        noHighlight = 'tooBig'
        return
      }
      const html = await highlight(text, lang)
      if (html === null) noHighlight = 'unknownLanguage'
      else highlighted = html
      return
    }
  }

  /**
   * 播放器报错之后，问一次"接口那一层对不对"。
   *
   * `Range: bytes=0-0` 在支持它的 daemon 上只回 1 个字节（206），而老 daemon 会回
   * 200 + **整份文件**——所以拿到响应头就立刻把 body 掐掉，别真的下下来。
   */
  async function diagnoseMedia(target: WorkDirFile): Promise<void> {
    try {
      const res = await readFileResponse(fileUrl(base, target), { Range: 'bytes=0-0' })
      const probe = {
        status: res.status,
        contentType: res.headers.get('content-type') ?? '',
      }
      await res.body?.cancel().catch(() => {})
      mediaReason = mediaFailureReason(probe)
    } catch {
      // 探测本身失败：保持默认那句（"浏览器放不了"）——它不会把人引到错的方向
      mediaReason = 'unsupportedByBrowser'
    }
  }

  /** 播放器 error ⇒ 记下来，并问一次是谁的事。 */
  function onMediaError(target: WorkDirFile): void {
    mediaFailed = true
    void diagnoseMedia(target)
  }

  /*
   * ★ D472：高亮那段**搬去 `lib/highlight.ts` 了**（唯一一份）。
   * 理由：聊天里的 Markdown 代码块此前完全没有高亮，而这里已经有一套完整实现——
   * 两处各写一份就会漂。这里只保留调用。
   */
  const highlight = (code: string, lang: string): Promise<string | null> => highlightCode(code, lang)

  // ── Markdown 里的相对图片 ──
  //
  // 相对路径按**这个文件所在的目录**解析（不是按工作目录）：一份放在 `notes/`
  // 里的 Markdown 写 `![](img/a.png)`，指的是 `notes/img/a.png`。
  function resolveAsset(href: string): string {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#') || href.startsWith('//')) {
      return href
    }
    const target = resolveRelativePath(parts.dir, href)
    if (fileKindOf('text/plain', target) === 'markdown') return fileTabUrl(base, target)
    return target === '' ? href : `${base}/file?path=${encodeURIComponent(target)}`
  }

  $: csvView = kind === 'csv' ? parseCsv(text) : { rows: [] as string[][], truncated: false }
  $: {
    // 显式读一下：查过存在性之后要重画（legacy 反应式的依赖是静态分析的，写在 missingOf() 里看不见）
    void missingTick
    renderedMarkdown =
      kind === 'markdown' && face === 'rendered'
        ? renderMarkdown(stripFrontmatter(text), {
          resolveAsset,
          html: $markdownHtmlMode,
          /*
           * ★★ D505：文档里的相对链接与路径就地打开（渲染器给它们打 `data-file-path`）。
           * `href` 照旧留着（中键、右键复制、脚本没跑起来时仍然可用）——与聊天那边同一套。
           * `missing` 恒 `false`：查看器里不做存在性预检（那条去抖批量查询在聊天页，
           * 这里每跳一次就是一次请求，不值得；真不存在时查看器会如实报错）。
           */
          filePaths: { href: resolveAsset, missing: missingOf },
          })
        : ''
  }

  /**
   * 关窗守卫（D245）：原文面有未保存改动时先问一句——别让人一按 Esc 丢掉刚写的字。
   * 弹的是平台自己的居中确认框（`askConfirm`），不是 `window.confirm`。
   */
  async function requestClose(): Promise<void> {
    if (dirty && !(await askConfirm({
      title: $t('common.save'),
      message: $t('files.unsavedConfirm'),
      confirmLabel: $t('files.discardChanges'),
      danger: true,
    }))) {
      return
    }
    onclose()
  }

  /* ══════════════════════════════════════════════════════════════════
     D505：就地跳转（链接 → 本查看器）、回退（栈）
     ══════════════════════════════════════════════════════════════════ */

  /** 浮层里真正滚动的那一层（`app.css` 的 `.modal-body`；这里不认别的容器）。 */
  function modalBody(): HTMLElement | null {
    /*
     * ⚠️ **每次现查**，不要缓存节点、也不要靠 `bind:this` 记下来：跳转时浮层里的内容
     *    会被重画，之前那个引用可能已经**从文档里摘掉**了——读它的 `scrollHeight`
     *    永远是那一份旧内容的高度（实测：返回后一直读到 681，而真浮层是 6663），
     *    写它的 `scrollTop` 更不会生效。所以用**栏头**当场定位最近的那一层
     *    （`.fv-bar` 只可能在查看器里出现，不会抓错别人的浮层）。
     */
    /*
     * ⚠️ D512：工具栏搬进**标题栏**之后，不能再从它往上找 `.modal-body` 了
     *    （`.fv-bar` 现在是 `.modal-head` 的孩子，`closest('.modal-body')` 返回 null，
     *    症状是"返回之后滚动位置没了"——探针 `chat.fileViewerLinkNav` 当场抓到）。
     *    改成先定位**这个查看器的对话框**，再在它里面找滚动层。
     */
    const dialog = document.querySelector('.fv-bar')?.closest('[role="dialog"]') ?? null
    return (dialog?.querySelector('.modal-body') as HTMLElement | null) ?? null
  }

  /**
   * ★★ D507（使用者："如果它被误指向了 `pstack-zh/~/.claude/rules/…`，那应该会发现文件
   *    不存在，就不应该可以点才合理"）：**不存在的路径淡化、不可点**。
   *
   * 这是 D466 早就定下的规矩（聊天页一直在做：批量问 `/exists`，确认没有的就不再是链接），
   * 但查看器这边当时传的是 `missing: () => false`（等于"全都当存在"）——于是文档里
   * 一条点开必然 404 的路径照样是蓝色的。
   *
   * `missingPaths` 存**文档里怎么写的那串**（`data-file-path` 的值），因为渲染器问的就是它；
   * 发给服务端的则是换算成工作目录相对路径之后的那串（`resolveRelativePath`）。
   */
  let missingPaths: ReadonlySet<string> = new Set()
  /** 已经问过的原始写法（避免"渲染 → 问 → 重画 → 再问"的循环）。 */
  let verifiedPaths = new Set<string>()
  /** 查过存在性之后要重画一遍渲染面——`$:` 的依赖是静态看的，所以要用它当触发器。 */
  let missingTick = 0
  /** 「渲染」面那一段 HTML（本来是 `$:` 隐式声明的，现在搬进块里 ⇒ 得自己声明）。 */
  let renderedMarkdown = ''

  /** 这条路径该不该**淡化、不可点**。 */
  function missingOf(path: string): boolean {
    return missingPaths.has(path)
  }

  /**
   * 渲染面出来之后问一次"这些路径到底在不在"。
   *
   * 只问**还没问过**的；确认不在的进 `missingPaths` 并触发重画。查不到（网络/旧 daemon）
   * 就当作"没查过"，路径照旧可点——这条是锦上添花，不该因为一次请求失败就把链接都灰掉。
   */
  async function verifyPaths(): Promise<void> {
    if (viewed === null) return
    await tick()
    const root = document.querySelector('.fv-md')
    if (root === null) return
    const raws = [...root.querySelectorAll('[data-file-path]')].map(
      (el) => el.getAttribute('data-file-path') ?? '',
    )
    const wanted = new Map<string, string>()
    let changed = false
    for (const raw of raws) {
      if (raw === '' || verifiedPaths.has(raw)) continue
      verifiedPaths.add(raw)
      const resolved = resolveRelativePath(parts.dir, raw)
      if (resolved === '') {
        if (!missingPaths.has(raw)) {
          missingPaths = new Set([...missingPaths, raw])
          changed = true
        }
        continue
      }
      wanted.set(raw, resolved)
    }
    if (wanted.size > 0) {
      const qs = [...wanted.values()].map((p) => `path=${encodeURIComponent(p)}`).join('&')
      try {
        const answer = await readApi<{ paths: Record<string, boolean> }>(`${base}/exists?${qs}`)
        const next = new Set(missingPaths)
        for (const [raw, resolved] of wanted) {
          if (answer.paths[resolved] === false) next.add(raw)
        }
        if (next.size !== missingPaths.size) {
          missingPaths = next
          changed = true
        }
      } catch {
        for (const raw of wanted.keys()) verifiedPaths.delete(raw)
      }
    }
    if (changed) missingTick += 1
  }

  /** 渲染面出现（打开文档 / 从原文切回渲染）时问一次存在性。 */
  $: if (viewed !== null && kind === 'markdown' && face === 'rendered') void verifyPaths()

  /**
   * 把浮层的滚动位置放回 `want`。
   *
   * ⚠️ 不能"`await tick()` 之后写一次"就完事——实测的坑：那一刻 `.modal-body` 的
   *    `scrollHeight` 还是**上一份文件**的高度（量到 681，而新内容有 6663），于是
   *    `scrollTop = 900` 被浏览器钳成 **0**，返回之后停在顶部（"回到原处"没做到）。
   *    所以逐帧重试，直到位置真的落下去。
   */
  async function restoreScroll(want: number): Promise<void> {
    await tick()
    for (let attempt = 0; attempt < 8; attempt++) {
      const scroller = modalBody()
      if (scroller !== null) scroller.scrollTop = want
      if (scroller !== null && Math.abs(scroller.scrollTop - want) <= 1) return
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)))
    }
  }

  /** 离开当前这一份之前的守卫（原文面有未保存改动时先问一句，D245 那套）。 */
  async function confirmLeave(): Promise<boolean> {
    if (!dirty) return true
    return askConfirm({
      title: $t('common.save'),
      message: $t('files.unsavedConfirm'),
      confirmLabel: $t('files.discardChanges'),
      danger: true,
    })
  }

  /**
   * ★★ D505：文档里的相对链接就地打开那一份。
   *
   * 路径要换算：文档里写的是**相对它自己那层**的（`README.md` 里 `skills/x/bug-fix.md`），
   * 而接口按**工作目录**解析（`resolveRelativePath`，纯函数、有测试）。
   * 路径能不能读由 daemon 判；`..`、绝对路径与 `~` 都照常交给服务端。
   */
  async function navigateTo(rel: string, line: number | null, fragment: string | null = null): Promise<void> {
    if (navigating) return
    const target = resolveRelativePath(parts.dir, rel)
    if (target === '') return
    navigating = true
    let plan: FileOpenPlan
    try {
      plan = await readFileOpenPlan(base, target)
      if (plan.action !== 'viewer') {
        await openExternal(target, plan, target.split('/').pop() ?? target)
        return
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
      return
    } finally {
      navigating = false
    }
    if (!(await confirmLeave())) return
    if (viewed !== null) {
      navStack = [
        ...navStack,
        {
          entry: viewed,
          scrollTop: modalBody()?.scrollTop ?? 0,
          face,
          line: navLine,
          fragment: navFragment,
          plan: openPlan,
        },
      ]
    }
    restore = null
    navLine = line
    navFragment = fragment
    openPlan = plan
    planPath = target
    viewed = {
      path: target,
      name: target.split('/').pop() ?? target,
      kind: 'file',
      sizeBytes: 0,
      modifiedAt: 0,
      hasChildren: false,
      managed: false,
    }
  }

  /** 回退到上一层（文件、滚动位置、面、行号一起回来）。 */
  async function goBack(): Promise<void> {
    const frame = navStack[navStack.length - 1]
    if (frame === undefined) return
    if (!(await confirmLeave())) return
    navStack = navStack.slice(0, -1)
    restore = frame
    navLine = frame.line
    navFragment = frame.fragment
    openPlan = frame.plan
    planPath = frame.plan === null ? '' : frame.entry.path
    viewed = frame.entry
  }

  /**
   * 目录链接：与聊天页**同一个动作**——在系统文件管理器里打开那个子目录
   * （目录没有"原文"可看，塞进查看器只会是一句"不是一个文件"）。
   *
   * ⚠️ 只有 `workDir`（绝对路径）在的时候才做得了：`/api/fs/reveal` 要绝对路径。
   *    不知道就如实说一句——静默没反应会被读成"点了没用"。
   */
  async function openDirLink(rel: string): Promise<void> {
    const target = resolveRelativePath(parts.dir, rel)
    if (target === '') return
    const absolute = absolutePathForReveal(workDir, target)
    if (absolute === '') {
      showToast($t('files.dirUnknown'))
      return
    }
    try {
      await revealPath(absolute)
      showToast($t('chat.openedDir', { dir: target }))
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    }
  }

  /**
   * 渲染面里的点击：只认渲染器打的 `data-file-path`（外链、`#锚点` 照旧交给浏览器）。
   *
   * 事件委托而不是给每个链接挂监听：内容是 `{@html}` 渲染出来的字符串，没有组件边界。
   */
  function onMarkdownClick(event: MouseEvent): void {
    const link = (event.target as Element | null)?.closest('[data-file-path]') as HTMLElement | null
    if (link === null) return
    event.preventDefault()
    const rel = link.dataset['filePath'] ?? ''
    if (rel === '') return
    if (link.dataset['fileDir'] === '1') {
      void openDirLink(rel)
      return
    }
    const lineRaw = link.dataset['fileLine']
    const line = lineRaw === undefined ? null : Number.parseInt(lineRaw, 10)
    const fragment = link.dataset['fileFragment'] ?? null
    void navigateTo(
      rel,
      Number.isInteger(line) && line !== null && line > 0 ? line : null,
      fragment === null || fragment.startsWith('#') ? fragment : null,
    )
  }

  /** `Cmd+[` / `Ctrl+[` / `Alt+←` 回退（与浏览器的返回肌肉记忆一致）。 */
  function onKeydown(event: KeyboardEvent): void {
    if (viewed === null || !canGoBack) return
    const wantsBack =
      ((event.metaKey || event.ctrlKey) && event.key === '[') ||
      (event.altKey && event.key === 'ArrowLeft')
    if (!wantsBack) return
    event.preventDefault()
    void goBack()
  }

  /** 保存原文面的改动（D245）。失败的原话留在浮层里，字不动、不关窗。 */
  async function saveText(): Promise<void> {
    if (viewed === null || !dirty) return
    saving = true
    saveError = ''
    try {
      await saveTextFile(base, viewed.path, edited)
      text = edited
    } catch (err) {
      saveError = err instanceof Error ? err.message : String(err)
    } finally {
      saving = false
    }
  }

  async function startEditing(): Promise<void> {
    if (!canEditText || face === 'raw') return
    face = 'raw'
    await tick()
    editorElement?.focus()
  }

  async function copyRaw(): Promise<void> {
    try {
      await navigator.clipboard.writeText(text)
      copied = $t('files.copied')
    } catch {
      copied = $t('files.copyFailed')
    }
    setTimeout(() => (copied = ''), 2500)
  }

  async function copyViewedPath(): Promise<void> {
    if (pathToCopy === '') return
    try {
      await navigator.clipboard.writeText(pathToCopy)
      pathCopied = $t('files.copied')
    } catch {
      pathCopied = $t('files.copyFailed')
    }
    setTimeout(() => (pathCopied = ''), 2500)
  }

  async function openCurrentExternally(): Promise<void> {
    if (viewed === null || openPlan === null || planPath !== viewed.path || openingExternal) return
    openingExternal = true
    try {
      await openExternal(viewed.path, openPlan, viewed.name)
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err))
    } finally {
      openingExternal = false
    }
  }
</script>

<!--
  ⚠️ 用 `wide`（74rem）：这一面要装 80 列以上的代码、表格、以及一个能被浏览器
     画出来的 HTML 页面——42rem 那一档会把这些都挤成需要横向滚动的东西。
-->
<!--
  ★ D467：**带行号的文本块**——原文面与纯文本面共用一份（两处各写一遍就会漂）。
  `data-fv-line` 挂在行号槽的每一行上：`jumpToFocusLine()` 用它 scrollIntoView，
  槽与正文同高，所以把槽滚到中间，正文那一行也在中间。
-->
{#snippet lineGutter()}
  <pre class="fv-gutter" aria-hidden="true" bind:this={editorGutterElement}>{#each gutterLines as _line, i (i)}<span
          class="fv-gutter-line"
          class:is-focus={navLine === i + 1}
          data-fv-line={i + 1}
          >{i + 1}</span
        >{#if i < gutterLines.length - 1}{'\n'}{/if}{/each}</pre>
{/snippet}

{#snippet linedText(attr: 'data-raw-text' | 'data-plain-text' | 'data-json-text')}
  <div class="fv-code fv-fillable">
    {@render lineGutter()}
    <pre class="fv-pre fv-code-body" {...{ [attr]: '' }}>{#each lines as line, i (i)}<span
          class="fv-line"
          class:is-focus={navLine === i + 1}
          >{line}</span
        >{#if i < lines.length - 1}{'\n'}{/if}{/each}</pre>
  </div>
{/snippet}

{#snippet highlightedText()}
  <div class="fv-code fv-fillable">
    {@render lineGutter()}
    <pre class="fv-pre fv-code-body">{@html highlighted}</pre>
  </div>
{/snippet}

<!--
  ★★ FileViewer 统一使用最宽档 `full`（`min(120rem, 88vw)`）。

  以前只有 Markdown / 纯文本走 `full`，代码、JSON、HTML、PDF、图片、音视频都被压到
  `wide` 的 74rem（1184px）；同一查看器只因文件类别不同就忽宽忽窄，长行和画布尤其憋屈。
  这些文件都需要尽量多的横向空间，所以不再按类别切档。

  ⚠️ 宽度上限由 `app.css` 的 `.modal.full` 定义，不在这里写裸宽度。
-->
<svelte:window onkeydown={onKeydown} />

<Modal
  open={viewed !== null}
  size="full"
  fillBody={contentFillsViewerBody}
  ariaLabel={viewed?.name ?? ''}
  onclose={() => void requestClose()}
  title={parts.name}
  closeLabel={$t('common.close')}
>
  <!--
    ⚠️ `slot="head"` 的元素必须是 `<Modal>` 的**直接子节点**（Svelte 的硬要求，
       写进 `{#if}` 里会报 "Element with a slot attribute must be a child of a component"），
       所以判空放在插槽里面。
  -->
  <div slot="head" class="fv-bar modal-head-actions">
    {#if viewed !== null}
      <!--
        ★★ D505：从文档里的链接跳过来之后，这里出现「← 返回」。
        栈空的时候**不画**（画一个点了没反应的按钮比不画更坏，与两面切换器同一条规矩）。
      -->
      {#if canGoBack}
        <button
          type="button"
          class="btn btn--ghost"
          data-fv-back
          title={$t('files.backHint')}
          onclick={() => void goBack()}
        >{$t('files.back')}</button>
      {/if}
      <!--
        ★ D512 追加（使用者："头的高度怎么定的，明显内容不饱满"）：**只放目录**。
        文件名已经是上面的标题，再整条路径放一遍就是两行标题——那是把标题栏撑成 84px
        的原因（实测：内容 55px 高，而右侧控件只有 32px，右边下半截空着）。
        完整路径仍在 `title` 里（悬停可见）。
      -->
      <div class="fv-group fv-meta">
        {#if parts.dir !== ''}
          <span class="fv-path mono faint fs-xs ellipsis" title={viewed.path}>{parts.dir}</span>
        {/if}
        {#if sizeText !== ''}
          <span class="fv-size faint fs-xs" data-file-bytes>{sizeText}</span>
        {/if}
      </div>
      <!--
        两面切换。只有一种面时不画按钮（二进制没有渲染面、PDF 没有可读的原文面）
        ——画一个点了没反应的按钮，比不画更坏。图片两面都有：SVG 的「原文」是
        源码，位图的「原文」是十六进制（见 file-view.ts 的 hasFace / rawFaceIsHex）。
        ★ D309：纯文本（`text`）也不画——它两面的字一模一样（没着色就没有行号），
        切换器不传达任何信息。判据在 file-view.ts 的 showsFaceSwitch。
      -->
      {#if canSwitchFace}
        <span class="source-toggle" role="group">
          <button
            type="button"
            class:active={face === 'rendered'}
            aria-pressed={face === 'rendered'}
            onclick={() => (face = 'rendered')}
            data-face-rendered
          >{$t('files.faceRendered')}</button>
          <button
            type="button"
            class:active={face === 'raw'}
            aria-pressed={face === 'raw'}
            onclick={() => (face = 'raw')}
            data-face-raw
          >{$t('files.faceRaw')}</button>
        </span>
      {/if}
      {#if canEditText && face !== 'raw'}
        <div class="fv-group">
          <button
            type="button"
            class="btn btn--secondary"
            data-fv-edit
            onclick={() => void startEditing()}
          >{$t('common.edit')}</button>
        </div>
      {/if}
      {#if canEditText && face === 'raw'}
        <div class="fv-group">
          <button
            type="button"
            class="btn btn--primary"
            data-fv-save
            disabled={!dirty || saving || editedTooLarge}
            onclick={() => void saveText()}
          >{saving ? $t('common.saving') : $t('common.save')}</button>
        </div>
      {/if}
      <!--
        两个复制操作放在同一组：它们都用剪贴板，单独散落在标题栏两侧会让操作层级显得凌乱。
        ⚠️ 「复制原文」只在**真有原文**时才画（`raw` 非空）。音视频那一档一个字节都
           没下载（见文件顶上那一段）⇒ 画出来点一下只会复制到一个空串，那比不画更坏。
      -->
      {#if pathToCopy !== '' || raw.length > 0}
        <div class="fv-group">
          {#if pathToCopy !== ''}
            <button
              type="button"
              class="btn btn--ghost"
              data-copy-path
              title={pathToCopy}
              onclick={() => void copyViewedPath()}
            >{pathCopied === '' ? $t('files.copyPath') : pathCopied}</button>
          {/if}
          {#if raw.length > 0}
            <button type="button" class="btn btn--ghost" onclick={() => void copyRaw()} data-copy-raw>
              {copied === '' ? $t('files.copyRaw') : copied}
            </button>
          {/if}
        </div>
      {/if}
      {#if (openPlan !== null && planPath === viewed.path) || !readonlyLines}
        <div class="fv-group">
          {#if openPlan !== null && planPath === viewed.path}
            <button
              type="button"
              class="btn btn--ghost"
              data-open-external
              disabled={openingExternal}
              onclick={() => void openCurrentExternally()}
            >
              {$t(openPlan.canOpenDefault ? 'files.openDefaultApp' : 'files.revealInFileManager')}
            </button>
          {/if}
          {#if !readonlyLines}
            <a class="btn btn--ghost" href={fileTabUrl(base, viewed.path)} target="_blank" rel="noreferrer noopener">
              {$t('files.openTab')}
            </a>
          {/if}
        </div>
      {/if}
    {/if}
  </div>

  {#if viewed !== null}
    {#if editBlockedBySize}
      <div class="notice fv-note" data-fv-edit-too-large>
        {$t('files.editTooLarge', { bytes: humanSize(FILE_VIEWER_EDIT_MAX_BYTES) })}
      </div>
    {/if}
    {#if error !== ''}
      <div class="notice bad fv-state" role="alert">
        <div>
          <strong>{$t('files.viewError')}</strong>
          <p class="faint fs-xs fv-state-detail">{error}</p>
        </div>
      </div>
    {:else if loading}
      <div class="fv-loading" aria-busy="true">
        <div class="skeleton skeleton--block"></div>
        <div class="skeleton"></div>
        <div class="skeleton"></div>
      </div>
    {:else if readonlyLines}
      {#key `${viewed.path}:${navLine ?? ''}`}
        <FileLinesView base={base} path={viewed.path} initialLine={navLine} />
      {/key}
    {:else if face === 'raw' && rawFaceIsHex(kind, viewed.path)}
      <!--
        原文面是十六进制：二进制文件，以及位图（.png/.jpg/…）——按字节看没有
        可读文本，hex 就是对得上号的证据。SVG 不进来（它的原文是源码文本）。
      -->
      <div class="notice fv-note">
        {kind === 'image'
          ? $t('files.imageRawNotice', { type: contentType === '' ? '?' : contentType })
          : $t('files.binaryNotice', { type: contentType === '' ? '?' : contentType })}
      </div>
      <pre class="fv-pre fv-hex fv-fillable" data-hex>{hexDump(raw)}</pre>
      <p class="faint fs-xs fv-caption">{$t('files.hexPeek', { bytes: String(HEX_PEEK_BYTES) })}</p>
    {:else if face === 'raw'}
      <!--
        原文：解出来的文本原样显示。不着色、不重排——这一面存在的全部意义就是
        "没有任何平台加工"。
        ★★ D467（使用者："FileViewer 增加行号，对 `…/SKILL.md:129`，可以跳转到 129 的位置"）：
        **行号加上了**（左边一列），并且从正文点进来的行号会高亮、滚到视野中间。
        原来那句"不加行号"的理由（"原文面没有任何加工"）让位给"能不能定位到具体一行"——
        带行号不算加工，它只是把行标出来。
      -->
      {#if canEdit}
        <!-- ★ D245：原文面**直接可编辑**（没有"编辑态"），保存走 `PUT ${base}/file` -->
        <div class="fv-code fv-raw-editor fv-fillable">
          {@render lineGutter()}
          <textarea
            class="fv-pre fv-edit fv-raw-editor-input fv-fillable"
            data-raw-editor
            bind:this={editorElement}
            bind:value={edited}
            onscroll={syncEditorScroll}
            spellcheck="false"
            wrap="off"
          ></textarea>
        </div>
        {#if saveError}
          <div class="notice bad fv-notice-after" role="alert" data-fv-save-error>{saveError}</div>
        {/if}
        {#if editedTooLarge}
          <div class="notice warn fv-notice-after" role="alert" data-fv-edit-now-too-large>
            {$t('files.editNowTooLarge', { bytes: humanSize(FILE_VIEWER_EDIT_MAX_BYTES) })}
          </div>
        {/if}
      {:else}
        {@render linedText('data-raw-text')}
      {/if}
    {:else if kind === 'markdown'}
      <!-- ★ D472：预览面里的代码块也上色，```mermaid 也画成图（与聊天同一套） -->
      <!-- ★ D505：`onMarkdownClick` 接住 `data-file-path`，就地打开、可回退 -->
      <article class="fv-md markdown" use:enhanceMarkdownAction onclick={onMarkdownClick}>{@html renderedMarkdown}</article>
    {:else if kind === 'html'}
      <!--
        ★ sandbox="allow-scripts"、**没有** allow-same-origin：与"在新标签页
          打开"完全同一套属性（理由见文件顶上的注释与 workdir-files.ts）。
      -->
      <iframe
        class="fv-frame fv-fillable"
        title={parts.name}
        sandbox="allow-scripts"
        src={`${fileBrowserUrl(base, viewed)}${navFragment ?? ''}`}
        data-file-frame
      ></iframe>
    {:else if kind === 'pdf'}
      <!--
        ★★ D503：PDF **不能**带 `sandbox` 属性——带上就一片空白。
        使用者问「FileViewer 支持 PDF 吗？」时，代码上一直是"支持"的（`kind: 'pdf'`
        早就分好了），但点开只看到一块灰。量了六种组合（无头 Chrome + 真实等待 +
        数像素，`docs/tmp/pdf-csp-probe/`）：

          · 顶层直开 PDF、无 CSP              ⇒ 白页 35.8%   渲染 ✓
          · 响应带 `sandbox` CSP + iframe sandbox ⇒ 纯 `#ddd`   空白 ✗（现状）
          · 只去响应 CSP、iframe 仍 sandbox    ⇒ 纯 `#ddd`   空白 ✗
          · 只去 iframe 的 sandbox 属性        ⇒ 白页 35.9%   渲染 ✓ ← 就是这个

        也就是说挡住 Chrome 内置 PDF 阅读器的**不是**响应那条 CSP，而是这里这个
        属性：沙箱化的框架拿不到查看器运行所需的那层能力，插件干脆不启动。
        所以这里**只**放开属性这一层，响应侧一个字不动——PDF 仍然落在
        `sandbox allow-scripts` 给出的**不透明源**里（读不到 daemon 的任何接口），
        `nosniff` 也仍然在（`.pdf` 里塞 HTML 也只会被当 PDF 解析失败）。
        `tests/file-viewer-sandbox.test.ts` 钉着"PDF 的 iframe 不许出现 sandbox"。
      -->
      <iframe
        class="fv-frame fv-fillable"
        title={parts.name}
        src={fileUrl(base, viewed)}
        data-file-frame
      ></iframe>
    {:else if shownKind === 'video'}
      <!--
        音视频：`src` 直接指那条路由，浏览器自己按 Range 取（daemon 支持 206）。
        `preload="metadata"`：先只拿头部拿到时长/尺寸，别一打开就下整段。
        `playsinline`：手机上不要一按就全屏抢走整个页面。
      -->
      <div class="fv-media fv-fillable">
        <!--
          ⚠️ a11y lint 要求 `<video>` 带 `<track kind="captions">`。这里**不能**加：
              那是 agent 产出的一段视频，我们手里没有任何字幕轨——塞一个空 track
              只是把 lint 骗过去，对使用者毫无用处（a11y 规则要的是"别让聋人用户
              以为有字幕"，这里本来就一个都没有，正确的做法是别假装）。
              名字用 `title` 给（它就是这个文件的路径，和标题栏那一行一致）。
        -->
        <!-- svelte-ignore a11y_media_has_caption -->
        <video
          class="fv-video"
          controls
          playsinline
          preload="metadata"
          title={parts.name}
          src={fileUrl(base, viewed)}
          data-file-video
          onerror={() => viewed !== null && onMediaError(viewed)}
        ></video>
        {#if mediaFailed}
          <p class="faint fs-xs" data-media-failed>
            {mediaReason === 'unsupportedByDaemon'
              ? $t('files.mediaNeedsDaemonRestart')
              : $t('files.mediaUnsupported')}
          </p>
        {/if}
      </div>
    {:else if shownKind === 'audio'}
      <div class="fv-media fv-audio-controls">
        <audio
          class="fv-audio"
          controls
          preload="metadata"
          src={fileUrl(base, viewed)}
          data-file-audio
          onerror={() => viewed !== null && onMediaError(viewed)}
        ></audio>
        {#if mediaFailed}
          <p class="faint fs-xs" data-media-failed>
            {mediaReason === 'unsupportedByDaemon'
              ? $t('files.mediaNeedsDaemonRestart')
              : $t('files.mediaUnsupported')}
          </p>
        {/if}
      </div>
    {:else if kind === 'image'}
      <div class="fv-image fv-fillable">
        <img src={fileUrl(base, viewed)} alt={parts.name} data-file-image />
      </div>
    {:else if kind === 'json'}
      {#if jsonBroken}
        <div class="notice warn fv-note">{$t('files.jsonBroken')}</div>
      {/if}
      {#if highlighted !== ''}
        {@render highlightedText()}
      {:else}
        {#if noHighlight !== ''}
          <div class="notice fv-note">
            {noHighlight === 'tooBig'
              ? $t('files.noHighlightTooBig', { bytes: sizeText })
              : $t('files.noHighlightUnknown')}
          </div>
        {/if}
        {@render linedText('data-json-text')}
      {/if}
    {:else if kind === 'csv'}
      <div class="table-wrap fv-table-wrap fv-fillable">
        <table class="fv-table" data-csv-table>
          <tbody>
            {#each csvView.rows as row, i (i)}
              <tr>
                {#each row as cell, j (j)}
                  {#if i === 0}
                    <th>{cell}</th>
                  {:else}
                    <td>{cell}</td>
                  {/if}
                {/each}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if csvView.truncated}
        <p class="faint fs-xs fv-caption">{$t('files.csvTruncated', { cols: String(CSV_MAX_COLS) })}</p>
      {/if}
    {:else}
      <!-- 代码与纯文本 -->
      {#if highlighted !== ''}
        {@render highlightedText()}
      {:else}
        {#if noHighlight !== ''}
          <div class="notice fv-note">
            {noHighlight === 'tooBig'
              ? $t('files.noHighlightTooBig', { bytes: sizeText })
              : $t('files.noHighlightUnknown')}
          </div>
        {/if}
        {@render linedText('data-plain-text')}
      {/if}
    {/if}
  {/if}
</Modal>

<style>
  /*
   * ⚠️⚠️ 2026-12：这里曾经有过一条 `max-width: 80ch`（"读文的行宽上限"），**已删**。
   *
   * 删的理由有两条，第二条是硬教训：
   *   ① D209 就是使用者自己的决定——「不用约束 MD 的宽度，如果需要换行，原文自己回车」。
   *      我这次又把它加回来了，等于推翻一条既有决策；
   *   ② **`ch` 不是"字符数"**：它是当前字体里 `0` 的宽度，正文那套字体下大约 0.5em
   *      ⇒ `80ch` 只有 **~560px**。于是浮层从 1184 放宽到 88vw（1440 屏约 1267）之后，
   *      正文反而在 560 就换行、右边空出一大片——使用者一句话点破："整体变宽了，
   *      但里面的文字提前换行了"。
   *
   * 所以：**正文跟着浮层走**，不再设行宽上限。真要限，得用 `px`/`rem` 这种能量出来的
   * 单位，并把"为什么值得限"先讲清楚。
   */

  /*
   * ★★ D512：这一行现在是**标题栏右侧的动作区**（`Modal` 的 `head` 插槽 +
   *   `app.css` 的 `.modal-head-actions`），所以不再有自己的一条分隔线、也不再需要
   *   `.fv-spacer` 把控件推到右边——对齐交给那一条全局规则。
   */
  :global(.modal-head:has(> .fv-bar)) {
    align-items: center;
  }

  :global(.modal-head:has(> .fv-bar) > .modal-head-title) {
    flex: 1 1 12rem;
    min-width: 8rem;
  }

  .fv-bar {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: var(--sp-2) var(--sp-3);
    flex-wrap: wrap;
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
  }

  .fv-group {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex: 0 0 auto;
    min-width: 0;
  }

  .fv-meta {
    flex: 0 1 auto;
    max-width: 100%;
  }

  /* 目录那一截：能截断（全文在 `title` 里），但别把控件挤到看不见 */
  .fv-path {
    max-width: 18rem;
    min-width: 0;
  }

  .fv-size {
    flex: 0 0 auto;
    white-space: nowrap;
  }

  /* ★ D245：原文面的可编辑版——与只读 `.fv-pre` 同一套度量（等宽/行高/内距），
     只是换成 textarea，由浮层分配高度。 */
  /**
   * ★★ D519（使用者："FileViewer 中选『原文』，内容整个高度有问题"）：**可编辑的原文面要填满浮层**。
   *
   * 原来只有 `min-height: 12rem`（192px）而没有任何"撑开"：浮层正文区有 679px 时，
   * 文本域仍然只有 192px、内容在里面自己滚，下面留着 480px 空白——量出来就是这样
   * （`正文区 679 / 文本域 192`）。
   *
   * `height: 100%` 曾以为能拿到正文区高度，但浮层本身按内容撑高时，父高度并没有被
   * 确定下来，百分比最终仍落回内容高度。现在由 `Modal` 同时给浮层确定高度、把正文
   * 变成 flex 列（`fillBody`），所有可填满面共用下面 `.fv-fillable` 那一条规则。
   * 外层固定高由 `size="full"` 独占，查看器不按原文 / Markdown 分支改弹窗高度。
   * `min-height` 留着当兜底；`resize: none` 是因为拖动会把"吃满正文"改坏。
   */
  textarea.fv-edit {
    width: 100%;
    min-height: 12rem;
    height: auto;
    /* `textarea` 默认是 inline-block：行盒的基线间隙会让它比 100% 高几个像素，
       于是正文区凭空多出一条滚动条（实测 `正文区 scroll: true`） */
    display: block;
    box-sizing: border-box;
    resize: none;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--bg);
    color: var(--text);
  }

  .fv-pre {
    margin: 0;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: var(--sp-3);
    overflow: auto;
    max-height: 62vh;
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    line-height: 1.55;
    white-space: pre;
    tab-size: 2;
  }

  /*
   * ★★ FileViewer 的“撑满”只认这一个机制（D519 之后统一收口）：
   *   · Modal 的 fillBody 由 `contentFillsViewerBody` 决定，只影响正文内部；
   *   · 正文里会撑满的主体统一标 `.fv-fillable`；
   *   · 是否填满正文余量的类别登记在 `FILLS_RENDERED_VIEWER_BODY`，新增 FileKind 时类型检查会提醒。
   *
   * 以前代码面、原文面、HTML iframe 各自复制 flex 规则，已经连续漏了三次；不要把
   * `max-height: 62vh` / `height: 62vh` 的覆盖再写回单个分支。
   */
  :global(.modal-body.fill-body) > .fv-fillable {
    flex: 1 1 0;
    min-height: 0;
    max-height: none;
    height: auto;
  }

  /* 行号栏：单独一列，不去改高亮后的 HTML（按行切 HTML 会把标签切坏） */
  .fv-code {
    display: flex;
    gap: var(--sp-2);
    align-items: flex-start;
    margin: 0;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: var(--sp-3);
    overflow: auto;
    max-height: 62vh;
  }

  .fv-gutter {
    margin: 0;
    padding: 0;
    overflow: visible;
    max-height: none;
    position: sticky;
    left: 0;
    z-index: 1;
    background: var(--bg);
    color: var(--text-faint);
    font-family: var(--font-mono);
    font-size: var(--fs-xs);
    line-height: 1.55;
    text-align: right;
    user-select: none;
  }

  .fv-code-body {
    flex: 1 0 auto;
    min-width: max-content;
    overflow: visible;
    max-height: none;
    padding: 0;
    border: 0;
    border-radius: var(--radius-none);
    background: transparent;
  }

  /* 可编辑原文仍用同一只行号槽；文本域自己滚动，行号槽由 onscroll 同步。 */
  .fv-raw-editor {
    align-items: stretch;
    overflow: hidden;
  }

  .fv-raw-editor .fv-gutter {
    height: 100%;
    overflow: hidden;
  }

  textarea.fv-raw-editor-input {
    flex: 1 1 0;
    width: auto;
    min-width: 0;
    min-height: 0;
    height: auto;
    padding: 0;
    border: 0;
    border-radius: var(--radius-none);
    background: transparent;
    resize: none;
    overflow: auto;
  }

  /**
   * ★ D467：行号槽里的一行；`is-focus` = 从正文点进来时那一行（滚到这里、标出来）。
   * 只有"你点的那一行"需要跳出来：行号给实心强调色，正文行只铺淡底，别抢代码本身。
   */
  .fv-gutter-line.is-focus,
  .fv-line.is-focus {
    background: color-mix(in srgb, var(--accent) 24%, transparent);
    border-radius: var(--radius-sm);
  }

  .fv-gutter-line.is-focus {
    background: var(--accent-dim);
    color: var(--on-accent);
    font-weight: 700;
  }

  .fv-line {
    display: inline;
    white-space: pre;
  }

  .fv-frame {
    width: 100%;
    height: 62vh;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--paper);
  }

  .fv-image {
    display: flex;
    justify-content: center;
    align-items: center;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: var(--sp-3);
  }

  .fv-image img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }

  /**
   * 播放器：黑底、居中、别超出浮层。
   * ⚠️ `width: 100%` + `max-height` 一起给，否则一个竖屏视频（手机拍的）会把
   *    浮层撑到看不清控制条。
   */
  .fv-media {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--sp-2);
    background: var(--screen);
    border: 1px solid var(--line);
    border-radius: var(--radius);
    padding: var(--sp-2);
  }

  /* 音频没有画面，黑底那一大块就没有意义——它只需要一根控制条 */
  .fv-media:has(.fv-audio) {
    background: var(--bg);
  }

  .fv-video {
    width: 100%;
    max-height: 100%;
    min-height: 0;
    flex: 1 1 auto;
    display: block;
    object-fit: contain;
  }

  .fv-audio {
    width: 100%;
  }

  .fv-media .faint {
    margin: 0;
    color: var(--on-screen);
  }

  .fv-state {
    align-items: flex-start;
  }

  .fv-state strong {
    display: block;
    font-weight: 600;
  }

  .fv-state-detail {
    margin: var(--sp-1) 0 0;
  }

  .fv-loading {
    display: flex;
    flex-direction: column;
    width: 100%;
  }

  .fv-note {
    margin-bottom: var(--sp-3);
    flex: 0 0 auto;
  }

  .fv-notice-after {
    margin-top: var(--sp-2);
    flex: 0 0 auto;
  }

  .fv-caption {
    margin: var(--sp-2) 0 0;
    flex: 0 0 auto;
  }

  /*
   * ★★ D216：壳复用全局 **`.table-wrap`**（边框 / 圆角 / 底色三样完全一样），
   *   这里只写差异：CSV 预览要**纵向也能滚**并限高（`max-height: 62vh`）。
   *   ⚠️ 表格本体 `.fv-table` **没有**改成 `.table`：它是"数据预览"（等宽、`white-space: pre`、
   *   列宽上限 24rem、表头 sticky、表头不做大写），与通用数据表是两件事——
   *   这条在 `ui-style.md` §5 的例外里写明。
   */
  .fv-table-wrap {
    overflow: auto;
    max-height: 62vh;
  }

  .fv-table {
    border-collapse: collapse;
    font-size: var(--fs-xs);
    font-family: var(--font-mono);
  }

  .fv-table th,
  .fv-table td {
    border-bottom: 1px solid var(--line);
    border-right: 1px solid var(--line);
    padding: var(--sp-1) var(--sp-2);
    text-align: left;
    white-space: pre;
    max-width: 24rem;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .fv-table th {
    position: sticky;
    top: 0;
    background: var(--panel);
    color: var(--text-dim);
  }

  /*
    highlight.js 的配色：**不引它自带主题**，用这个仓库已有的色板拼一套。
    自带主题是给浅色/深色通用场景写的，直接引进来会与这一页的 token 打架，
    而且多一份几十 KB 的 CSS。语法类别就这么几档，够用。
    ⚠️ 那几档颜色走 `--hl-*` 主题令牌：暗色是霓虹（这里原来的写死值），
    亮色是墨色——写死的霓虹色在亮底上淡得读不出。
  */
  .fv-pre :global(.hljs-comment),
  .fv-pre :global(.hljs-quote) {
    color: var(--text-faint);
    font-style: italic;
  }

  .fv-pre :global(.hljs-keyword),
  .fv-pre :global(.hljs-selector-tag),
  .fv-pre :global(.hljs-literal),
  .fv-pre :global(.hljs-type) {
    color: var(--hl-keyword);
  }

  .fv-pre :global(.hljs-string),
  .fv-pre :global(.hljs-attr),
  .fv-pre :global(.hljs-regexp) {
    color: var(--hl-string);
  }

  .fv-pre :global(.hljs-number),
  .fv-pre :global(.hljs-built_in),
  .fv-pre :global(.hljs-symbol) {
    color: var(--hl-number);
  }

  .fv-pre :global(.hljs-title),
  .fv-pre :global(.hljs-name),
  .fv-pre :global(.hljs-section),
  .fv-pre :global(.hljs-function .hljs-title) {
    color: var(--hl-title);
  }

  .fv-pre :global(.hljs-variable),
  .fv-pre :global(.hljs-template-variable),
  .fv-pre :global(.hljs-params) {
    color: var(--text);
  }
</style>
