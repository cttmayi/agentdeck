import type { TextCatalog } from '../text.ts'

/**
 * 聊天（`views/Chat.svelte`）。
 *
 * ⚠️ 这里说的「聊天」是**闭环的旁路**：没有判决，因此也没有动作。凡是会让人以为
 *    "这里也能动手"的地方都要写清楚——使用者刚刚看着一个智能体跑完一堆命令，
 *    最容易误会的就是这一点。
 *
 *    ⚠️ 2026-09：**页面上那句常驻的边界提示去掉了**（原来是左栏底部那一行
 *    `chat.noActionsHint`，每一屏都在说同一件事）。
 *    ⚠️ 2026-10：**「派发任务」也去掉了**（两个按钮：把整个对话派出去 / 用这个去派活，
 *    它们把内容预填进「新建任务」）。所以现在页面上不再有任何说明边界的话——
 *    想动手就直接去「新建任务」写，两页之间没有任何隐藏通道。
 *
 * ⚠️ zh / en 两边都要有，占位符要一致（`i18n.test.ts` 逐条守着）。
 */
export const chatText = {
  /**
   * ⚠️ 这里**原有一个 `chat.listTitle`**（`对话` / `Conversations`）——2026-10（D64）
   *    按要求整条删了：聊天栏头的「对话」二字去掉，栏头变成与任务/智能体**完全同款**
   *    的「计数 + 搜索」。"这一栏装的是什么"由顶栏页名（聊天）+ 行内信息承担。
   *    删的时候探针也加了判据：三页栏头带里**都不许有 h2**（`skeleton.headsTitleless`）。
   */
  'chat.newConversation': { zh: '新建对话', en: 'New conversation' },
  'chat.collaboration.new': { zh: '新建协作', en: 'New collaboration' },
  'chat.collaboration.create': { zh: '创建协作对话', en: 'Create collaboration' },
  'chat.collaboration.leadLabel': { zh: '本次 Lead', en: 'Collaboration lead' },
  'chat.collaboration.newHint': {
    zh: '选择本次协作的 Lead。方案和成员仍由你确认。',
    en: 'Choose the lead for this collaboration. You still approve the plan and members.',
  },
  'chat.collaboration.empty': {
    zh: '还没有协作方案。在对话中让 Lead 提议成员和工作组，确认后这里会显示进度。',
    en: 'No collaboration plan yet. Ask the lead in chat to propose members and groups.',
  },
  'chat.platformManager.entry': { zh: '平台管理者', en: 'Platform manager' },
  'chat.platformManager.target': { zh: '正在设计：{target}', en: 'Designing: {target}' },
  'chat.platformManager.targetUnset': { zh: '正在设计：任意对象', en: 'Designing: anything' },
  'chat.platformManager.targetSkill': { zh: '技能', en: 'Skill' },
  'chat.platformManager.targetAgent': { zh: '智能体', en: 'Agent' },
  'chat.platformManager.targetWorkflow': { zh: '编排', en: 'Workflow' },
  'chat.platformManager.targetTrigger': { zh: '触发器', en: 'Trigger' },
  'chat.platformManager.placeholderAny': {
    zh: '描述想生成的对象或要调整的流程…（Enter 发送，Shift+Enter 换行）',
    en: 'Describe what to design or change… (Enter to send, Shift+Enter for a new line)',
  },
  'chat.platformManager.placeholderSkill': {
    zh: '描述想生成的技能…（Enter 发送，Shift+Enter 换行）',
    en: 'Describe the skill to generate… (Enter to send, Shift+Enter for a new line)',
  },
  'chat.platformManager.placeholderAgent': {
    zh: '描述想生成的智能体…（Enter 发送，Shift+Enter 换行）',
    en: 'Describe the agent to generate… (Enter to send, Shift+Enter for a new line)',
  },
  'chat.platformManager.placeholderWorkflow': {
    zh: '描述想生成的编排…（Enter 发送，Shift+Enter 换行）',
    en: 'Describe the workflow to generate… (Enter to send, Shift+Enter for a new line)',
  },
  'chat.platformManager.placeholderTrigger': {
    zh: '描述想生成的触发器…（Enter 发送，Shift+Enter 换行）',
    en: 'Describe the trigger to generate… (Enter to send, Shift+Enter for a new line)',
  },
  /**
   * 栏头带（D63 加计数搜索、D64 去掉标题后）：与任务/智能体**完全同款**的
   * 「计数 + 搜索」。计数数的是**当前显示**的条数（过滤之后）。
   */
  'chat.listCount': { zh: '共 {count} 条', en: '{count} conversations' },
  'chat.search': { zh: '搜索标题…', en: 'Search titles…' },
  'chat.emptyFiltered': { zh: '没有匹配的对话', en: 'No matching conversations' },
  'chat.emptyFilteredHint': {
    zh: '换个关键词，或清空搜索框。',
    en: 'Try another keyword, or clear the search box.',
  },
  'chat.empty': { zh: '还没有对话', en: 'No conversations yet' },
  'chat.emptyHint': {
    zh: '选一个执行者，说第一句话——对话就从那句话开始。',
    en: 'Pick an executor and say the first thing — the conversation starts there.',
  },
  'chat.startAction': { zh: '开始聊天', en: 'Start a chat' },
  'chat.noSelection': { zh: '左边选一个对话，或者新建一个。', en: 'Pick a conversation on the left, or start a new one.' },
  'chat.turnCount': { zh: '{count} 轮', en: '{count} turn(s)' },
  'chat.neverUsed': { zh: '还没说过话', en: 'Nothing said yet' },
  'chat.workDirHeading': { zh: '工作目录', en: 'Work directory' },
  'chat.railTitle': { zh: '右侧内容', en: 'Side panel' },

  'chat.agentLabel': { zh: '执行者', en: 'Executor' },
  /* ★ D428：删掉"上文的延续是那个 CLI 的会话，换人接不上"——那是解释，留着的是结论。 */
  'chat.agentHint': {
    zh: '中途不能换执行者——要换请新建对话。',
    en: "Can't switch executor mid-way — start a new conversation to switch.",
  },
  'chat.agentGroup': { zh: '执行者', en: 'Executors' },
  'chat.skillGroup': {
    zh: '或者按技能选（装着几条就有几条）',
    en: 'Or pick a skill (one entry per installed skill)',
  },
  'chat.skillOptionOwned': { zh: '{skill}（→ {agent}）', en: '{skill} (→ {agent})' },
  'chat.skillOptionSelf': { zh: '{skill}（没挂给谁）', en: '{skill} (attached to nobody)' },
  'chat.skillOwner': {
    zh: '将使用 {agent}——它挂着 {skill}。',
    en: 'Will use {agent} — it has {skill}.',
  },
  'chat.skillSelfCarried': {
    zh: '将使用 {agent} + {skill}——没有执行者挂它，这条技能跟着这个对话走。',
    en: 'Will use {agent} + {skill} — no executor has it, so this conversation carries it.',
  },
  'chat.noExecutor': { zh: '还没有执行者。先去「智能体」建一个。', en: 'No executor yet. Create one under Agents first.' },
  /*
   * ── 右栏「工作目录的文件」──
   * 标题与树里的词条在 `files.ts` 里（那一栏的组件是任务页与聊天**共用**的）。
   * ⚠️ 2026-12：`chat.filesCount`（"· {count} 项"）删掉了——那一栏改成右侧一列之后，
   *   头部只留标题与两颗动作（使用者："头有点挤"）；条数写在**收起后的竖条**上，
   *   直接是数字加在标题后面（`‹ 工作目录的文件 · 12`），不需要一条带占位符的词条。
   */
  // ★ 分批第 206 批：`chat.filesRefresh` 搬成了 `files.refresh`（聊天页与沉淀页同一颗按钮）。
  'chat.filesRunningHint': {
    zh: '它正在这个目录里干活——点「刷新」看现在的样子。',
    en: 'It is working in this directory right now — hit Refresh to see the current state.',
  },
  /**
   * ⚠️ 这句只在**能力标志不在**时出现（旧 daemon）。不让它去撞 404 再报错：
   *    任务页那边撞过一次，而那一栏把失败画成了骨架屏 ⇒ "取不到"与"还在加载"
   *    长得一模一样，使用者看到的就是"这一栏什么都没有"。
   */
  'chat.filesNeedRestart': {
    zh: '这一栏要重启本机的 daemon 之后才有：现在跑着的那个还不认识它。',
    en: 'This needs a restart of the local daemon: the one running now does not know about it yet.',
  },
  // ★ 分批第 227 批：`chat.filesNotAnAction`（「这一栏是……聊天仍然不触发任何登记过的
  //   动作」）删了——和它旁边那条风险披露一起从栏脚撤下来。理由写在那段模板注释里：
  //   常驻说明读三遍就是噪音，而"这不是动作"由界面上**根本没有动作**这一点自己说明。
  'chat.skillsNeedRestart': {
    zh: '{skills} 现在选不到：这个对话自带技能的功能要重启本机的 daemon 之后才有（现在跑着的那个还不认识它）。',
    en: '{skills} cannot be picked right now: per-conversation skills need a restart of the local daemon — the one running now does not know about them yet.',
  },

  // ★ 分批第 222 批：`chat.workDirLabel`（页头那行的「工作目录」标签）删了——路径搬到
  //   栏脚「工作目录的文件」的标题行右侧，那一栏的名字自己就说明了这是哪个目录。
  // 「新对话」界面上的设定（2026-10 起工作目录只在这里设；详情页只读）。
  'chat.draftWorkDirLabel': { zh: '工作目录（可选）', en: 'Working directory (optional)' },
  'chat.workDirAuto': { zh: '自动分配', en: 'Chosen automatically' },
  'chat.workDirAutoHint': {
    zh: '留空 = 专属目录；填路径 = 接进你的仓库（它会读、会改）。',
    en: 'Empty = its own directory; a path = your repo, where it reads and writes.',
  },
  /**
   * ⚠️ 这段是**风险披露**，信息量一个字都不能少：它要回答的是"我填了这个目录
   *    之后，它到底能对我的文件做什么"。原文写的是实现细节（"跳过权限确认"、
   *    "沙箱默认是关的"，2026-09 改写）——那两句对读界面的人不构成信息，
   *    换成"能改、能删、和你自己在终端里一样"这种能据它做决定的话。
   */
  'chat.workDirWarning': {
    zh: '注意：它在这个目录里不只是读——它能改、能删、能新建，权限和你自己在终端里跑命令一样。',
    en: 'Heads up: inside this directory it does not just read — it can change, delete and create files, with the same rights you have when running commands in a terminal.',
  },
  /*
   * ⚠️ 2026-12：`chat.notRunYet`（"还没跑过"）删掉了——它是右栏那条**路径**在"还没跑过"时的
   *   占位文案；使用者说"不需要显示路径名了，现在也显示不全"之后，那一行整行没了。
   */

  // ── 记忆（分批第 240 批）：聊天里的两个写入口 ──
  'chat.memoryChipLabel': { zh: '将记进它的记忆', en: 'Will be remembered' },
  'chat.memoryChipEdit': { zh: '改', en: 'Edit' },
  'chat.memoryChipSkip': { zh: '不记', en: 'Skip' },
  'chat.memoryChipEditTitle': { zh: '改成"下次也成立"的说法', en: 'Reword it so it stays true next time' },
  /**
   * ★★ D427（使用者："「已记进它的记忆 已记进它的记忆 1 条 撤销」这句话不需要，去掉"）：
   *
   *   那一行原来是**两个 span 拼的**——标签 `chat.memorySaved`（"已记进它的记忆"）+
   *   正文 `chat.memorySavedMany`（"已记进它的记忆 {n} 条"），后者自带前缀 ⇒ 界面上
   *   同一句话说了两遍。现在写记忆的回执只剩**一句 toast**（5 秒后消失），
   *   所以标签那条（`chat.memorySaved`）删掉，两种情形各自是一句完整的话：
   *   · 单条：`memorySavedOne`（把**写了什么**原样引出来，比"1 条"有用）；
   *   · 一批（整理记忆）：`memorySavedMany`（条数）。
   */
  'chat.memorySavedOne': { zh: '已记进它的记忆「{text}」', en: 'Remembered “{text}”' },
  'chat.memoryUndo': { zh: '撤销', en: 'Undo' },
  'chat.memorySavedMany': { zh: '已记进它的记忆 {n} 条', en: '{n} entries remembered' },
  /**
   * ★ 分批第 264 批（使用者："『整理成记忆...』改成『整理记忆』"）：词条缩短。
   *   去掉"成"（它已经是记忆这一类的动作，不必再说一遍结果）与省略号
   *   （它在对话头那排工具条里，与「沉淀技能&智能体」并列，靠位置说明"这是个入口"）。
   */
  'chat.tidyAction': { zh: '整理记忆', en: 'Tidy memory' },
  /*
   * ★ D320（使用者：「在聊天页增加一个加载其他聊天内容的操作」）。
   * 它排在那排工具条的**最后**（先"拿这段对话做点什么"，再"把别的对话带进来"）。
   * ⚠️ 按钮文字**只四个字**：那一排是固定高度的工具条，多两个字就把栏头主行挤窄
   *   （实测：加了「引用其他对话」之后改名那一行被挤成两行，`probe` 当场红了两条）。
   *   弹窗标题才写全称（`chat.quoteTitle`）。
   * 界面上不加解释文字（`ui-style.md` 的规矩）——下面的 hint 只出现在弹窗里。
   */
  'chat.quoteTitle': { zh: '引用其他对话', en: 'Quote another chat' },
  /**
   * ⚠️ D321（使用者报"引用其他对话界面有问题"）：副标题原来是一整句技术解释，连
   *   `material/quoted/` 这种路径都写在面板上。界面文案不加解释（`ui-style.md`），
   *   这里只说"选了会怎样"，一句。
   */
  'chat.quoteHint': {
    zh: '选中的轮次会作为这一句的素材。',
    en: 'Selected turns become material for this message.',
  },
  /** 源对话在引用之后被删了：块还留着（素材是证据），但跳不回去。 */
  'chat.quotedSourceGone': { zh: '源对话已删除', en: 'Source chat deleted' },
  'chat.quoteEmpty': { zh: '没有别的对话可引用。', en: 'No other chats to quote.' },
  'chat.quoteNoneSelected': { zh: '还没选对话。', en: 'No chat selected yet.' },
  'chat.quoteConfirm': { zh: '引用这 {n} 段', en: 'Quote {n} chat(s)' },
  /**
   * ★ D336：范围（整段 / 最近 10 轮 / 只带原话）。
   * ⚠️ 这里**不加解释文字**（ui-style.md）：三个选项本身就说清了；要解释的话在文档里。
   */
  'chat.quoteScopeLabel': { zh: '范围', en: 'Range' },
  'chat.quoteScopeAll': { zh: '整段', en: 'Whole chat' },
  'chat.quoteScopeRecent': { zh: '最近 {n} 轮', en: 'Last {n} turns' },
  'chat.quoteScopeUserOnly': { zh: '只带原话', en: 'My messages only' },
  /**
   * ★★ D535（使用者：「增加一个过滤（按智能体进行过滤），方便用户选择。还缺少一个全选。
   *   注意，如果过滤，全选只包括过滤出来的」）：挑选器顶部的过滤 + 全选。
   *
   * 选项本身就是智能体名（内置成员带「（内置）」后缀，与左栏同一份名字表），
   * 所以**不加解释文字**：「全部智能体 / 探针用的执行者」已经说清按什么过滤。
   */
  'chat.quoteFilterLabel': { zh: '智能体', en: 'Agent' },
  'chat.quoteFilterAll': { zh: '全部智能体', en: 'All agents' },
  /** 全选/取消全选：**只作用于当前过滤出来的那几段**（使用者那条要求）。 */
  'chat.quoteSelectAll': { zh: '全选', en: 'Select all' },
  'chat.quoteSelectNone': { zh: '取消全选', en: 'Clear all' },
  'chat.quoteFilterEmpty': {
    zh: '这个智能体下没有可引用的对话。',
    en: 'No chats from this agent.',
  },
  /** ★ D337：附件条（引用对话 / 传文件 / 传目录）与上传失败。 */
  /** ★ D339：附件入口搬到材料区栏头（「打开」后面）——三颗的字。 */
  'chat.attachQuote': { zh: '引用对话', en: 'Quote chat' },
  'chat.attachFile': { zh: '传文件', en: 'Upload file' },
  'chat.attachDir': { zh: '传目录', en: 'Upload folder' },
  'chat.attaching': { zh: '上传中…', en: 'Uploading…' },
  'chat.attachPending': { zh: '还没发送——点 × 取消', en: 'Not sent yet — click × to cancel' },
  'chat.attachRemove': { zh: '移除 {label}', en: 'Remove {label}' },
  'chat.attachKindQuote': { zh: '引用', en: 'Quote' },
  'chat.attachKindFile': { zh: '文件', en: 'File' },
  'chat.attachKindDir': { zh: '目录', en: 'Folder' },
  'chat.quoteTurnLine': { zh: '第 {n} 轮', en: 'Turn {n}' },
  'chat.quotedBlock': { zh: '这一轮引用了', en: 'Quoted for this turn' },

  /**
   * 按钮在「沉淀技能」左侧；两种"不能用"都用**置灰 + 说明**表达，不隐藏。
   * ⚠️ 这块位置翻过一次车（262 批按"关着就不该有"改成不渲染，使用者回头又问
   *    "为什么不见了"）——结论：**关着就置灰并说清去哪儿打开**，别再翻。
   */
  'chat.tidyDisabledHint': {
    zh: '这段对话还没有内容可整理——先说几句。',
    en: 'Nothing to tidy yet — say a few things first.',
  },
  'chat.tidyMemoryOffTitle': {
    zh: '这个智能体的记忆关着——去「智能体 → 它的配置」打开「启用记忆」，这颗按钮就能用。',
    en: "This agent's memory is off — enable it in the agent's settings and this button works.",
  },
  'chat.tidyTitle': { zh: '整理成记忆', en: 'Turn this chat into memory' },
  /**
   * ★ 分批第 243 批：整理从"把你的原话列出来"改成"分析整段对话"（使用者要求：
   *   「类似沉淀技能一样，分析整段对话，然后整理出要添加的记忆」）。所以文案也要
   *   跟着说清"它会读整段对话、挑出下次还用得上的判断，不会记这次做了什么"。
   */
  'chat.tidyHint': {
    zh: '会读整段对话，挑出下次还用得上的判断；挑完可以改、可以否掉，确认才写进去。',
    en: 'Reads the whole conversation and picks out judgements worth keeping; you can reword or drop any of them, and nothing is saved until you confirm.',
  },
  'chat.tidySetupTitle': { zh: '整理范围', en: 'Memory scope' },
  'chat.tidySetupHint': {
    zh: '可以选多个。下面说的是目的，不是记忆类型。',
    en: 'Pick one or more. These are goals, not memory kinds.',
  },
  'chat.tidyDirectionHumanLabel': { zh: '我的长期习惯和约定', en: 'My lasting habits and agreements' },
  'chat.tidyDirectionHumanDesc': {
    zh: '只记你明确要求以后一直照做的说话方式、格式或规则。',
    en: 'Only keep ways of speaking, formats, or rules you explicitly want followed from now on.',
  },
  'chat.tidyDirectionHumanMeta': {
    zh: '依据：你的发言 · 默认按原文核对',
    en: 'Evidence: your messages · checked against the original',
  },
  'chat.tidyDirectionCorrectionLabel': { zh: '被纠正后学到的做法', en: 'Lessons from corrections' },
  'chat.tidyDirectionCorrectionDesc': {
    zh: '从你说“不对”、失败和返工里找，写成换一个对象也成立的做法。',
    en: 'Find lessons in corrections, failures, and rework that still hold for another subject.',
  },
  'chat.tidyDirectionCorrectionMeta': {
    zh: '依据：你的纠正 + 执行记录',
    en: 'Evidence: your corrections + execution records',
  },
  'chat.tidyDirectionDocLabel': { zh: '从资料学到的通用方法', en: 'General methods from source material' },
  'chat.tidyDirectionDocDesc': {
    zh: '从实际读过的文件或网页提炼，必须能引用原文与位置，换个对象仍成立。',
    en: 'Extract from files or pages actually read; cite the original text and location, and keep it valid for another subject.',
  },
  'chat.tidyDirectionDocMeta': {
    zh: '依据：资料原文 · 默认不勾，等待你确认',
    en: 'Evidence: source text · unchecked until you confirm',
  },
  'chat.tidyDirectionSuccessLabel': { zh: '从成功任务总结的做法', en: 'Methods from successful tasks' },
  'chat.tidyDirectionSuccessDesc': {
    zh: '从做通的流程里提炼可复用步骤。一次成功可能只是巧合，所以证据较弱。',
    en: 'Extract reusable steps from a completed workflow. One success may be luck, so the evidence is weaker.',
  },
  'chat.tidyDirectionSuccessMeta': {
    zh: '依据：执行记录 · 默认不勾',
    en: 'Evidence: execution records · unchecked by default',
  },
  'chat.tidyDirectionRefreshLabel': { zh: '复核旧记忆', en: 'Review existing memories' },
  'chat.tidyDirectionRefreshDesc': {
    zh: '只找重复、冲突和已经过时的条目，给出合并、替换或忘掉的理由；不顺便增加新记忆。',
    en: 'Only look for duplicates, conflicts, and stale entries; suggest a merge, replacement, or deletion without adding new memories.',
  },
  'chat.tidyDirectionRefreshMeta': {
    zh: '依据：现有记忆 → 逐项差异 · 删除和替换默认不勾',
    en: 'Evidence: existing memories → explicit differences · replacements and deletions unchecked by default',
  },
  'chat.tidyFocusLabel': { zh: '重点范围', en: 'Focus areas' },
  'chat.tidyFocusOptional': { zh: '（可选）', en: ' (optional)' },
  'chat.tidyFocusPlaceholder': {
    zh: '例如：并发安全、测试方式、代码审查',
    en: 'For example: concurrency safety, testing, code review',
  },
  'chat.tidyInventoryTitle': { zh: '本次能检查的证据', en: 'Evidence available for this analysis' },
  'chat.tidyInventoryHint': {
    zh: '只检查所选方向需要的材料',
    en: 'Only the material needed for the selected directions is checked',
  },
  'chat.tidyInventoryLoading': {
    zh: '正在核对可检查的证据…',
    en: 'Checking available evidence…',
  },
  'chat.tidyInventoryHuman': { zh: '你的发言 · {n} 段', en: 'Your messages · {n}' },
  'chat.tidyInventoryDoc': {
    zh: '实际读过的资料 · {sources} 份，{segments} 段原文',
    en: 'Material actually read · {sources} source(s), {segments} passage(s)',
  },
  'chat.tidyInventoryPractice': {
    zh: '执行记录 · {events} 条，{failures} 次失败',
    en: 'Execution records · {events}, {failures} failure(s)',
  },
  'chat.tidyInventoryMemory': { zh: '现有记忆 · {n} 条', en: 'Existing memories · {n}' },
  'chat.tidyInventoryMissing': {
    zh: '有 {n} 份资料只留下摘要或没有读到原文。它不会被作为「资料中验证」的依据。',
    en: '{n} source(s) left only a summary or no original text. They cannot count as verified source evidence.',
  },
  'chat.tidyInventoryTruncated': {
    zh: '有 {n} 条证据超过单条上限，只保留了前一部分。',
    en: '{n} evidence item(s) exceeded the per-item limit and kept only their beginning.',
  },
  'chat.tidyInventoryOmitted': {
    zh: '另有 {n} 条证据超过本次总量上限，未被检查。',
    en: '{n} more evidence item(s) exceeded the total limit and were not checked.',
  },
  'chat.tidyInventoryUnavailable': {
    zh: '暂时没读到证据库存；仍可开始分析，服务端会重新核对。',
    en: 'Could not load the evidence inventory. You can still start; the server will recount it.',
  },
  'chat.tidyCandidatesOnly': {
    zh: '分析只产出候选。确认前不会修改任何记忆。',
    en: 'Analysis only produces candidates. No memory changes until you confirm.',
  },
  'chat.tidyDirectionsRequired': { zh: '至少选择一个方向。', en: 'Choose at least one direction.' },
  'chat.tidyDirectionSummary': { zh: '本次方向', en: 'Directions' },
  'chat.tidyFocusSummary': { zh: '重点：{focus}', en: 'Focus: {focus}' },
  'chat.tidyEditDirections': { zh: '调整方向', en: 'Adjust directions' },
  'chat.tidySourceHuman': { zh: '你的原话', en: 'Your words' },
  'chat.tidySourceDoc': { zh: '资料中验证', en: 'Verified in source' },
  'chat.tidySourcePractice': { zh: '实践中验证', en: 'Verified in practice' },
  'chat.tidySourceMemory': { zh: '旧记忆变更', en: 'Existing-memory change' },
  'chat.tidyEvidence': { zh: '查看依据', en: 'View evidence' },
  'chat.tidyEvidenceCollapse': { zh: '收起依据', en: 'Hide evidence' },
  'chat.tidyEvidenceMissing': { zh: '未提供可核对的原文', en: 'No verifiable original text' },
  'chat.tidyEvidenceQuote': { zh: '原文：「{quote}」', en: 'Original: "{quote}"' },
  'chat.tidyEvidenceLocation': { zh: '位置：{label}', en: 'Location: {label}' },
  'chat.tidyEvidenceTruncated': {
    zh: '原文过长，本次只核对到截断前的内容。',
    en: 'The original was too long; only the part kept before truncation was checked.',
  },
  'chat.tidyEvidenceUnverified': {
    zh: '它声称这句有可核对的原话，平台却没有在对应来源里找到。默认不勾。',
    en: 'It claims this has verifiable original text, but the platform could not find it in the stated source. Unchecked by default.',
  },
  'chat.tidyEvidenceUnverifiedShort': {
    zh: '原文对不上：{quote}',
    en: 'not found in the evidence: {quote}',
  },
  'chat.tidyEvidenceDocShort': {
    zh: '资料原文：{quote}',
    en: 'Source text: {quote}',
  },
  'chat.tidyEvidencePracticeShort': {
    zh: '执行记录：{quote}',
    en: 'Execution record: {quote}',
  },
  'chat.tidyMemoryReason': { zh: '变更理由：{why}', en: 'Reason: {why}' },
  /*
   * ⚠️ D428：这里原来还有 `chat.tidyExplain`（对话框正文里再说一遍"会给这个智能体起一轮
   *   分析（要花掉一次调用…）它会读整段对话…"）——那句话与副标题里的 `chat.tidyHint`
   *   说的是同一件事，对话框里连着两遍。删掉：说明留在副标题一处，正文只放按钮。
   */
  'chat.tidyStart': { zh: '开始分析', en: 'Start analysis' },
  'chat.tidyRunning': { zh: '正在分析这段对话…（{s} 秒）', en: 'Analysing this conversation… ({s}s)' },
  /**
   * ⚠️ D428：原来那句是"它要把整段对话读一遍，慢一点是正常的。可以关掉这个框——分析会在
   *   后台跑完，再打开还能看结果"。前半句是解释（跑得慢是正常的），删；**后半句留着**：
   *   它决定人敢不敢关掉这个框，是真信息。
   */
  'chat.tidyRunningHint': {
    zh: '可以关掉这个框，分析会在后台跑完。',
    en: 'You can close this box — the analysis keeps running in the background.',
  },
  'chat.tidyRetry': { zh: '再分析一次', en: 'Analyse again' },
  'chat.tidyNone': {
    zh: '它没挑出值得长期记住的东西。',
    en: 'It found nothing worth keeping long-term.',
  },
  /**
   * ★★ D480：「合并同类」跑完**没有候选**时说的话。
   *
   * 它不是"没挑出值得记的"（那是「整理成记忆」那一档）——合并这一档里"没有可合并的"
   * 本来就是个好结果（说明记忆之间不重复、也没有过时的），措辞要如实。
   */
  'chat.consolidateNone': {
    zh: '这几条之间没有需要合并的，也没有过时的。',
    en: 'Nothing to merge here — no duplicates and nothing stale.',
  },
  'chat.tidyUnparsed': {
    zh: '它没有按要求的格式输出（界面上拿不到候选）。可以再分析一次；如果一直这样，是那条 CLI 的产出格式问题。',
    en: "It did not answer in the required format, so there are no candidates to show. Try again; if it keeps happening, that CLI's output format is the problem.",
  },
  'chat.tidyDropped': {
    zh: '另有 {n} 条没列出来（类型不认识、太长、重复，或者看起来像密钥）。',
    en: '{n} more were left out (unknown kind, too long, duplicated, or looking like a secret).',
  },
  'chat.tidyNoConversation': {
    zh: '先打开一段对话再整理。',
    en: 'Open a conversation first.',
  },
  /**
   * ★ 分批第 244 批：**出处**（记忆的源头必须是人的话）。
   *
   * 使用者的例子：他只说了一句「分析 https://…，让我理解其做法和功能」，平台却整理出了
   * 记忆——那是它自己查到的。所以每条候选都要显示"它说这是你说的哪一句"，
   * 且由**平台核对**（对不上就默认不勾）。
   */
  'chat.tidyFrom': { zh: '出自你说过的话：「{quote}」', en: 'From what you said: "{quote}"' },
  /**
   * 列表里那**一行**出处（分批第 246 批）：只显示一行、超长省略、全文在 title 里。
   * 「对不上」这条要短——长句会被省略号吃掉，而"它不是你说的"这个结论必须一眼看见。
   */
  /**
   * ★ 分批第 248 批：这条候选提到了**这次对话的对象**（调研的那个项目/工具）。
   *   使用者两次打回的都是这种（"调研对象不该成为教训本体"），所以标出来、默认不勾。
   */
  'chat.tidySubjectHint': {
    zh: '把对象名删掉，这条还成立吗？不成立就说明它是这次的记录，不是经验。',
    en: 'Delete the subject from the sentence — does it still hold? If not, it is a record of this task, not a lesson.',
  },
  /**
   * ★ 分批第 250 批：这条候选**已经在它的记忆里**了（同一段对话整理两次时第二次全是这种）。
   *   默认不勾——重复条目白占 40 条的预算，而"删旧的再加新的"才是改一条的正路。
   */
  /**
   * ★ 分批第 251 批：这条是**某条已有记忆的新版**（整理时它读到了 existing-memory.md）。
   *   平台已核对旧条目确实存在；确认后先加新的、再删旧的（本平台唯一的改法）。
   */
  /**
   * ★ 分批第 252 批（使用者提的做法）：**按"人的原话"查重**。
   *
   * 同一句原话已经产出过条目 ⇒ 标出来、默认不勾。它比按正文查重可靠：中文改写之间的
   * 字符重合度太低（同义句 0.17–0.53），而"原话"是逐字抄自对话的，三次整理都一样。
   */
  'chat.tidySameSource': {
    zh: '这句原话已经记过 {n} 条（如「{first}」）——默认不勾',
    en: 'This sentence already produced {n} entry(ies), e.g. "{first}" — unchecked by default',
  },
  /**
   * ★ 分批第 260 批：两项新能力（都是从 Mem0 的 ADD/UPDATE/DELETE/NONE 那套动作里取的）。
   *   · `forget` = 它认为这条过时了/被推翻了 ⇒ 建议忘掉（**默认不勾**，删除是破坏性的）；
   *   · `replaces` 现在可以是**好几条**（合并同类）。
   */
  /**
   * ★ 分批第 260 批：「合并同类」模式（同一个对话框，读的是**它的全部记忆**而不是一段对话）。
   */
  'chat.consolidateTitle': { zh: '合并同类的记忆', en: 'Merge duplicate memories' },
  'chat.consolidateHint': {
    zh: '它会把在说同一件事的几条并成一条更完整的说法，把明显过时的标成"忘掉"。合并出来的那一条由你确认，旧的那几条才会删。',
    en: 'It merges entries that say the same thing into one fuller statement and marks clearly stale ones as "forget". Nothing changes until you confirm.',
  },
  /*
   * ⚠️ D428：`chat.consolidateExplain` 与 `tidyExplain` 同理——对话框正文再说一遍副标题
   *   已经说过的事（"要花一次调用""没有可合并的就什么都不提"）。删。
   */
  /**
   * ★★ D479：「合并同类」在**智能体**上做（读它的全部记忆），所以要拦的是"没有智能体"，
   * 而不是 D260 起直接沿用「整理成记忆」那句"先打开一条对话"——两句不是一回事。
   */
  'chat.consolidateNoAgent': {
    zh: '还没读到这个智能体的记忆，稍后再试',
    en: 'This agent\'s memories are not loaded yet — try again in a moment',
  },
  'chat.consolidateStart': { zh: '开始合并', en: 'Start merging' },
  'chat.tidyForget': { zh: '忘掉：「{old}」', en: 'Forget: "{old}"' },
  'chat.tidyReplaces': {
    zh: '替换 {n} 条旧条目（如「{old}」）',
    en: 'Replaces {n} existing entries (e.g. "{old}")',
  },
  'chat.tidyReplacesHint': {
    zh: '确认之后平台会先记下这一条新的、再删掉旧的那条（删是打时间戳，可追溯）。',
    en: 'On confirm the platform adds this new entry, then removes the old one (removal is timestamped, so it stays traceable).',
  },
  'chat.tidyExistsHint': {
    zh: '这条与它现有的某条记忆相同。要换说法就先在「智能体 → 记忆」里删掉旧的。',
    en: 'This matches an entry it already has. To reword it, delete the old one in the agent’s memory first.',
  },
  'chat.tidyNoFrom': {
    zh: '它没给出处——大概率是它自己查到的，不是你说的。默认不勾。',
    en: 'No source given — most likely something it looked up itself, not something you said. Unchecked by default.',
  },
  'chat.tidyCount': { zh: '选中 {n} 条', en: '{n} selected' },
  /**
   * ★ 分批第 248 批：给人同一把尺子（"换个对象还成立吗"）。
   *   使用者打回过一条只对这次调研对象成立的经验——那种条目会挤掉通用的。
   */
  'chat.tidyGeneralizeHint': {
    zh: '尺子：把这次的对象名删掉，这条还成立吗？只对这次成立的，是记录不是经验。',
    en: 'Test: delete this conversation’s subject from the sentence — does it still hold? If only for this one, it is a record, not a lesson.',
  },
  'chat.tidyConfirm': { zh: '记下选中的 {n} 条', en: 'Remember {n}' },

  /**
   * ── 聊天页自己的「设置」抽屉（分批第 242 批）──
   *
   * ★ 记忆触发词那几条原来在 `settings.memory*`（全局 App 设置抽屉里）。搬过来是因为
   *   使用者找的地方是**聊天页**：「聊天有个设置，里面有触发词的设置」。配置本身
   *   仍然是全局一份（所有对话共用），抽屉副标题把这件事写在脸上。
   */
  'chat.settingsAction': { zh: '设置', en: 'Settings' },
  'chat.settingsTitle': { zh: '聊天设置', en: 'Chat settings' },
  'chat.settingsSubtitle': {
    zh: '这些设定对所有对话都生效（不是只管当前这一段）。',
    en: 'These apply to every conversation, not just the one you have open.',
  },
  'chat.settingsMemoryHeading': { zh: '记忆触发词', en: 'Memory triggers' },
  /*
   * ⚠️ D428：这里原来有一整段解释（"聊天里以这些词开头的句子会被记进…只认开头，不做语义
   *   猜测；前缀本身不写进记忆。改完立刻生效"）。它是**机制说明**：这一节自己就叫「记忆
   *   触发词」，下面就是可增删的词条，再解释一遍等于把界面当手册。删。
   */
  'chat.settingsMemoryAdd': { zh: '加', en: 'Add' },
  'chat.settingsMemoryAddPlaceholder': {
    zh: '加一个开头，例如「记得」',
    en: 'Add a trigger, e.g. "remember"',
  },
  'chat.settingsMemoryRemove': { zh: '删掉触发词「{word}」', en: 'Remove the trigger "{word}"' },
  'chat.settingsMemoryReset': { zh: '恢复默认', en: 'Restore defaults' },
  'chat.settingsMemoryOff': { zh: '（空：这个功能关着）', en: '(empty: this feature is off)' },
  'chat.untitled': { zh: '未命名对话', en: 'Untitled conversation' },
  'chat.createConversation': { zh: '创建对话', en: 'Create conversation' },
  'chat.createHint': {
    zh: '建好之后在下面输入第一句话——标题会用它来命名。',
    en: 'After creating it, type the first message below — it becomes the title.',
  },
  'chat.placeholder': { zh: '说点什么…（Enter 发送，Shift+Enter 换行）', en: 'Say something… (Enter to send, Shift+Enter for a new line)' },
  'chat.send': { zh: '发送', en: 'Send' },
  /*
   * ★ 2026-12：内置斜杠命令（`/kb` 这类）。
   *   两条文案都**不解释这个功能是什么**（界面文案默认不加说明，要加先问"必要吗"）：
   *   `slashMenuLabel` 是弹层的无障碍名（读屏用）；`slashExecuted` 是"命令自己把事做完、
   *   这一轮不叫智能体"时那一句——它必须出现，否则界面看着像按钮坏了。
   */
  'chat.slashMenuLabel': { zh: '命令', en: 'Commands' },
  'chat.slashExecuted': { zh: '已执行 /{name}', en: 'Ran /{name}' },
  // ★ 分批第 232 批：`chat.enterHint`（输入框下面那行"Enter 发送 · Shift+Enter 换行"）
  //   删了——使用者要求那一行不要（太占高度），而这句约定本来就在 `chat.placeholder` 里。
  'chat.sending': { zh: '发送中…', en: 'Sending…' },
  'chat.stop': { zh: '停止', en: 'Stop' },
  'chat.you': { zh: '你', en: 'You' },
  'chat.toolsUsed': { zh: '用了 {count} 个工具', en: '{count} tool call(s)' },
  'chat.running': { zh: '正在跑', en: 'Running' },
  // ★ 分批第 232 批：`chat.runningHint`（栏脚那行"正在跑：可以先写下来…"）也删了——
  //   使用者："也不需要下面的『正在跑』这样的信息"。这一轮的状态在消息流里那一行
  //   （带「停止」按钮）已经有了；而"能不能发"由发送按钮的禁用态与它的 title 说明。
  'chat.sendWhileRunning': {
    zh: '这一轮还在跑，跑完才能发（写好的字会留着）',
    en: 'This turn is still running; you can send once it finishes (what you typed is kept)',
  },
  /**
   * ══════════════ 语音口述（分批第 278 批）══════════════
   *
   * ★ 一切都围绕一句话：**按钮点了必须有反应**。所以每种状态都有词，包括"用不了"
   *   ——一个点了什么都不发生的麦克风按钮，是这次最想避免的那种失败。
   *
   * ⚠️ 这些词条由 `VoiceButton` 用，而它是**页面组件**（`apps/web`）。所以词表放在
   *   `chat.*` 下是"先服务聊天页"；等它接进任务页时，这些词条可以整体搬到 `voice.*`
   *   （那时才搬——现在搬只会让两个页面各有一半）。
   */
  'chat.voiceLabel': { zh: '语音输入', en: 'Voice input' },
  'chat.voiceStartTitle': {
    zh: '点一下开始口述（说完自动结束；再点一下是提前结束，Esc 是取消）',
    en: 'Click to start dictating (stops on silence; click again to stop early, Esc cancels)',
  },
  'chat.voiceStopTitle': { zh: '结束并转写（Esc 取消这一次）', en: 'Stop and transcribe (Esc cancels)' },
  'chat.voiceTranscribingTitle': { zh: '正在转写…', en: 'Transcribing…' },
  'chat.voiceRecordingShort': { zh: '{s}s', en: '{s}s' },
  'chat.voiceTranscribingShort': { zh: '转写…', en: 'Transcribing…' },
  /** daemon 太旧、没有 `/api/voice/*`（界面据此**不画**按钮；这条只在悬停/诊断时用）。 */
  'chat.voiceUnsupported': {
    zh: '这个 daemon 还不支持语音，重启 daemon 之后就有了',
    en: 'This daemon does not support voice yet — restart it',
  },
  'chat.voiceStartFailedDetail': { zh: '开不了录音：{error}', en: 'Could not start recording: {error}' },
  'chat.voiceLost': {
    zh: '和 daemon 的连接断了，这一段录音没能取回来',
    en: 'Lost the daemon connection, so this recording could not be retrieved',
  },
  'chat.voiceFailedNoReason': { zh: '转写失败（没给原因）', en: 'Transcription failed (no reason given)' },
  /**
   * ★ 分批第 279 批：聊天页设置抽屉里的「语音输入」一节。
   *   模型 / 语言 / 灵敏度 / 降噪 / 试录自检——每一档都要有词，否则下拉里是空白。
   */
  'chat.voiceSettingsHeading': { zh: '语音输入', en: 'Voice input' },
  /*
   * ⚠️ D428：这里原来有一条 `voiceSettingsHint`（"说完自动结束（也可以再点一下提前结束）。
   *   识别结果只放进输入框，发不发由你决定"）——解释这套语音输入怎么工作。删：按钮与
   *   状态行本身就说清了"能不能用、点了会怎样"，这一节不需要开场白。
   */
  'chat.voiceSettingsChecking': { zh: '正在检查…', en: 'Checking…' },
  'chat.voiceSettingsReady': {
    zh: '可以用（麦克风与两个模型包都就绪）',
    en: 'Ready (microphone and both model packages are in place)',
  },
  /**
   * ★ 换引擎之后这一节**没有下拉**了：两个包（流式出预览、离线出定稿）固定搭配，
   *   不再让人选档；语言也没有开关（X-ASR 是中英联合模型，混说由它自己处理）。
   *   所以下面是"引擎"标题 + 两个包各在不在。
   */
  'chat.voiceSettingsModel': { zh: '引擎', en: 'Engines' },
  'chat.voicePackageReady': { zh: '已就绪', en: 'ready' },
  'chat.voicePackageMissing': { zh: '未下载', en: 'not downloaded' },
  'chat.voiceSettingsSensitivity': { zh: '灵敏度', en: 'Sensitivity' },
  'chat.voiceSensitivityStable': { zh: '稳（不容易被打断，收尾慢一点）', en: 'Steady (harder to cut off, stops a bit later)' },
  'chat.voiceSensitivityNormal': { zh: '中（默认）', en: 'Normal (default)' },
  'chat.voiceSensitivityQuick': { zh: '快（收尾干脆，句中的停顿可能被当句尾）', en: 'Quick (stops sooner; mid-sentence pauses may end it)' },
  'chat.voiceSettingsDenoise': { zh: '降噪', en: 'Noise reduction' },
  'chat.voiceSettingsDenoiseHint': {
    zh: '默认关：它会让轻声变小甚至消失。房间安静就别开。',
    en: 'Off by default: it can swallow soft speech. Leave it off in a quiet room.',
  },
  /** ⚠️ 一次下两个包（流式 + 离线，合计约这个数），不是"选一个下"。 */
  'chat.voiceSettingsDownload': { zh: '下载引擎（两个包，约 {mb} MiB）', en: 'Download engine (2 packages, ~{mb} MiB)' },
  'chat.voiceSettingsDownloading': { zh: '正在下载…', en: 'Downloading…' },
  'chat.voiceSettingsDownloadPercent': { zh: '正在下载… {pct}%', en: 'Downloading… {pct}%' },
  /** ★ 283 批：直连官方不通时 daemon 会自动换镜像——用的是哪条要说出来。 */
  'chat.voiceSettingsDownloadedFrom': {
    zh: '下好了（{mb} MiB，来自 {host}）——之后全程离线',
    en: 'Downloaded ({mb} MiB, from {host}) — offline from now on',
  },
  'chat.voiceSettingsDownloaded': { zh: '下好了（{mb} MiB），之后全程离线', en: 'Downloaded ({mb} MiB) — offline from now on' },
  'chat.voiceSettingsSelfTest': { zh: '试录 3 秒', en: 'Test record 3s' },
  'chat.voiceSettingsSelfTestRecording': { zh: '录 3 秒…', en: 'Recording 3s…' },
  'chat.voiceSettingsSelfTestHeard': { zh: '听到：「{text}」', en: 'Heard: "{text}"' },
  'chat.voiceSettingsSelfTestFailed': { zh: '试录失败', en: 'Test recording failed' },
  'chat.voiceSettingsSelfTestTimeout': {
    zh: '试录超时：转写 30 秒还没回来（模型是不是太大/CPU 太忙？）',
    en: 'Test recording timed out: no result after 30s (model too large, or the CPU is busy?)',
  },
  /**
   * ★ 分批第 280 批：**词典那一节**（两层矫正的可编辑面）+ 从手改里提规则的 chip。
   *   两张表是一句话的两半：上面那行说"这是干什么的"，下面那些说"分两层"。
   */
  /**
   * ★ 分批第 281 批：`via-skill` 输出方式（3 秒倒计时 + 撤销）。
   *   数字在文案里是写死的 3——改 `AUTO_SEND_SECONDS` 要一起改（两处都有注释）。
   */
  'chat.voiceSettingsOutput': { zh: '识别完', en: 'After transcription' },
  'chat.voiceSettingsOutputHint': {
    zh: '「先发一条消息」= 替你按回车（消息会交给那个对话里的 skill 处理，比如 wiki-capture）；发送前有 3 秒可撤销。',
    en: '"Send a message" = presses Enter for you (the message goes to whatever skill that chat uses, e.g. wiki-capture); you get 3 seconds to cancel.',
  },
  'chat.voiceOutputInput': { zh: '只放进输入框（默认）', en: 'Just fill the input box (default)' },
  'chat.voiceOutputViaSkill': { zh: '先发一条消息', en: 'Send it as a message' },
  'chat.voiceAutoSendLabel': { zh: '{s} 秒后发送：', en: 'Sending in {s}s:' },
  'chat.voiceAutoSendUndo': { zh: '撤销', en: 'Cancel' },
  'chat.voiceAutoSendCancelled': { zh: '已取消自动发送，字还在输入框里', en: 'Auto-send cancelled — the text is still in the box' },
  'chat.voiceAutoSendBlocked': {
    zh: '这一轮还在跑，所以没自动发：字留在输入框里了',
    en: 'A turn is still running, so nothing was sent — the text is in the box',
  },
  'chat.noOutput': { zh: '这一轮没有文字产出。', en: 'This turn produced no text.' },
  'chat.loadEarlier': { zh: '加载更早的对话', en: 'Load earlier conversation' },
  'chat.loadingEarlier': { zh: '正在加载更早的对话…', en: 'Loading earlier conversation…' },
  'chat.turnFailed': { zh: '这一轮没跑起来', en: "This turn didn't start" },
  'chat.duration': { zh: '用时 {seconds} 秒', en: '{seconds}s' },
  // ★ D351：气泡上方那行元信息里的入口——点开看**这一轮是怎么跑出来的**（思考 + 每次工具调用
  //   + 中间那几段话）。原来跑完过程就跟着 `RunLog` 一起卸载了，只剩最后那段答复。
  'chat.turnDetail': { zh: '过程', en: 'Process' },
  'chat.turnDetailTitle': { zh: '这一轮的过程', en: 'Turn details' },

  'chat.rename': { zh: '改名', en: 'Rename' },
  'chat.renameSave': { zh: '保存', en: 'Save' },
  'chat.renamed': { zh: '已改名', en: 'Renamed' },
  // 2026-11：改名入口从「改名」按钮改成**点标题**（长标题下按钮会被挤到第二行）。
  // 这条是标题悬浮提示——"能点"的暗示。
  'chat.renameHint': { zh: '点击改名', en: 'Click to rename' },
  // 300 批：确认框的"确定"按钮与它那一行动作按钮**同名**（`chat.delete` = 删除对话，
  //   组 / 任务那边也是这么写的）。原来是「确认删除」——同一个位置三种措辞，
  //   一页一页看过去才会发现不一致。
  'chat.deleteConfirmYes': { zh: '删除对话', en: 'Delete' },
  'chat.deleted': { zh: '对话已删除', en: 'Conversation deleted' },
  /*
   * ★ D375：删对话时**工作目录会变成什么样**——四句话对应四种真实结果，
   * 由 `lib/chat-delete-confirm.ts` 按服务端预告选中其中一句。
   * 每句都点名**哪个目录**（只说目录名）：同一个人可能有几十个工作目录，
   * 说"工作目录"而不说是哪一个，等于没说。
   */
  'chat.deleteWorkDirRemoved': {
    zh: '它的工作目录 {name} 里没有任何产出，删完这个目录也一起删掉。',
    en: 'Its work directory {name} has no outputs in it, so the directory goes too.',
  },
  'chat.deleteWorkDirKept': {
    zh: '它的工作目录 {name} 里平台写的东西会清掉，{count} 项产出保留，目录留着。',
    en: 'Platform-written files in its work directory {name} are cleaned up; your {count} outputs stay and so does the directory.',
  },
  'chat.deleteWorkDirShared': {
    zh: '它的工作目录 {name} 还被「{title}」用作工作目录，删完不会动它。',
    en: 'Its work directory {name} is also the work directory of “{title}”, so it is left untouched.',
  },
  'chat.deleteWorkDirExplicit': {
    zh: '工作目录 {name} 是你自己指定的，不会被删。',
    en: 'The work directory {name} is one you specified yourself; it is not deleted.',
  },
  'chat.deleteWorkDirMissing': {
    zh: '它的工作目录 {name} 目前不存在。',
    en: 'Its work directory {name} does not exist right now.',
  },
  /*
   * ★ D381：新建对话填工作目录时的**占用提示**（只提示、不拦）。
   * 三句：目录已经是谁的家（对话 / 任务），以及"未命名"的退路。
   */
  'chat.workDirUsedByConversation': {
    zh: '这个目录已经是对话「{title}」的工作目录。',
    en: 'This directory is already the work directory of the conversation “{title}”.',
  },
  'chat.workDirUsedByIssue': {
    zh: '这个目录已经是任务「{title}」的工作目录。',
    en: 'This directory is already the work directory of the task “{title}”.',
  },
  'chat.workDirUsedUntitled': { zh: '未命名', en: 'Untitled' },
  'chat.deleteWorkDirUnknown': {
    zh: '工作目录里平台自己写的文件会被清掉，你的产出保留。',
    en: 'Platform-written files in the work directory are cleaned up; your outputs stay.',
  },
  // ⚠️ 这四条是**误删后从构建产物里恢复的**（2026-10）：我用正则批量删 bridge 词条时，
  //    非贪婪匹配吃到了这几条。教训写在 D57 里：删词条要**按模块解析**，不要用正则扫文本。
  /** 目录链接点开之后的一句回执（2026-12：`[pstack-zh/](pstack-zh/)` 这类）。 */
  /*
   * ★ D513：钉住的技能（跨轮常驻）——pstack 的 custom mode。
   * 一行淡字 + 一条命令名，不解释原理（说的是"之后每一轮都按它办"）。
   */
  'chat.openedDir': { zh: '已在文件管理器里打开 {dir}', en: 'Opened {dir} in the file manager' },
  'chat.renameCancel': { zh: '取消', en: 'Cancel' },
  'chat.delete': { zh: '删除对话', en: 'Delete conversation' },
  'chat.pin': { zh: '置顶', en: 'Pin' },
  'chat.unpin': { zh: '取消置顶', en: 'Unpin' },
  'chat.pinned': { zh: '已置顶', en: 'Pinned' },
  'chat.statusRunning': { zh: '正在执行', en: 'Running' },
  'chat.statusUnread': { zh: '有新结果', en: 'Unread result' },
  'chat.statusFailed': { zh: '有新失败', en: 'Unread failure' },
  // ⚠️ D333：原来还有一条 `chat.crystallizeDisabledHint`（对话头「沉淀技能」置灰时的说明），
  //   那颗按钮随沉淀退场一起删了，词条也删（留着就是死词条，判据会红）。
  'chat.deleteConfirm': {
    // ★ D373：删对话**不动 agent 的产出**（那可能是人要的）。
    // ★ D374：平台自己写进去的东西（`.agentdeck/`、`attachments/`）会清掉，清完
    //   什么都不剩就把目录一起删掉；使用者自己指定过的目录一个字节都不动。
    // ★ D375：工作目录那一句**不再是条件句**——界面先问服务端"这一个对话删下去会动到
    //   什么"（`GET …/delete-preview`），再按真实结果补一句（`chat.deleteWorkDir*`）。
    //   使用者就是被那句含糊的条件句吓到的（原话：「为什么提示我会删除」）。
    zh: '这个对话和它的全部轮次会被删掉，执行记录会留着（审计与成本统计还认得它）。',
    en: 'This conversation and all its turns will be deleted; the run records stay (audit and cost still know about them).',
  },
  /**
   * ★ 分批第 203 批：上传文件到这段对话的工作目录（`uploads/`）。与沉淀页同一个控件
   * （`ChatComposer` 的 📎 / 右栏「工作目录的文件」的拖拽），落点不同。
   */
  'chat.sendNotReady': {
    zh: '先输入内容；这一轮跑完之前不能再发',
    en: 'Type something first; you cannot send again until this turn finishes',
  },

  /**
   * ⚠️ 这里原有 `chat.noActionsHint`（"这里不动手：聊天不产出判决，而动作的门槛
   *    就是判决。"），2026-09 按要求删掉了：它常驻左栏底部，每一屏都在说同一件事。
   *
   *    边界**本身没有变**（聊天里跑的东西不产判决，因此不触发动作）。2026-10 又
   *    按要求去掉了「派发任务」那两个按钮（`chat.bridgeAll` / `chat.bridgeTurn`），
   *    所以现在这一页**既不产出判决，也不往「新建任务」送东西**——边界只剩"这里是闲聊"。
   */
  'chat.summary': { zh: '{turns} 轮 · 最近 {when}', en: '{turns} turn(s) · last {when}' },
  // ⚠️ 相对时间那四条（刚刚/分钟前/小时前/天前）已提升到 `common.*`：
  //    它不只是聊天的东西——任务/技能/工具列表都要用（见 `lib/time.ts`）。

  /**
   * ★ 2026-11 设计定稿（§3.6）：智能体生成者的「确认生成智能体」按钮与内联审阅面板。
   * 按钮按条件出现（agent-draft/ 目录有 agent-draft.md 才出现），不搞置灰——没有素材时置灰
   * 按钮是一种半开的门（设计稿 §9.7）。
   */
  // ── 编排生成者：候选编排卡片（2026-11，D255）──
  /*
   * 使用者定的流程：生成者把候选写成**存储的形状**（工作目录 `workflow-draft/<名字>/`），
   * 聊天里出现一张卡；点「收进编排库」**直接保存**并跳到编排编辑页；同名先问覆盖。
   * ⚠️ 词条里不许出现 markdown 记号（`**` 与反引号）——i18n 守卫要求。
   */
  'chat.wfReadyTitle': { zh: '已生成编排「{name}」', en: 'Workflow drafted: “{name}”' },
  'chat.wfBlockedTitle': { zh: '还没能收：「{name}」', en: 'Not adoptable yet: “{name}”' },
  'chat.wfMeta': {
    zh: '{n} 个内建智能体（{names}）· 代码 {lines} 行',
    en: '{n} inline agents ({names}) · {lines} lines of code',
  },
  'chat.wfOpenDir': { zh: '打开目录', en: 'Open folder' },
  'chat.wfAdopt': { zh: '收进编排库', en: 'Add to workflows' },
  /*
   * ★★ D327：`chat.wfAdoptDisabledHint` / `chat.skAdoptDisabledHint` 两条词条**退场**。
   *   它们说的是"顶栏那颗按钮为什么置灰"，而那颗按钮已经搬进候选卡片——卡片只在候选
   *   存在时才出现，所以"没候选 ⇒ 置灰"这种状态不再存在，留着就是死词条。
   */
  'chat.wfAdopted': { zh: '已收进编排库「{name}」', en: 'Added “{name}” to workflows' },
  'chat.wfOpenDirFailed': { zh: '打不开目录：{error}', en: 'Cannot open the folder: {error}' },
  'chat.wfOverwriteTitle': { zh: '同名编排已存在', en: 'A workflow with that name exists' },
  'chat.wfOverwriteBody': {
    zh: '库里已经有一条叫「{name}」的编排。要用这次的生成覆盖它吗？它的代码与 {n} 个内建智能体会被整份替换（原来有、这次没有的人会被删掉）。',
    en: 'There is already a workflow named “{name}”. Replace it? Its code and its {n} inline agents are replaced wholesale (agents missing from this draft are deleted).',
  },
  'chat.wfOverwriteConfirm': { zh: '覆盖它', en: 'Replace' },
  /*
   * ★★ D324：候选技能（技能生成者在聊天里写 `skills-draft/<技能名>/`）。
   * 与上面那几行候选编排同一套话——这两张卡是同一张图纸，文案不该长成两种样子。
   */
  /**
   * ⚠️ 界面文案不加解释（`ui-style.md`）：这里只说"能收 / 不能收 + 名字"。
   */
  'chat.skReadyTitle': { zh: '可收的技能「{name}」', en: 'Skill “{name}” ready to add' },
  'chat.skBlockedTitle': { zh: '还收不了「{name}」', en: '“{name}” can’t be added yet' },
  'chat.skOpenDir': { zh: '打开目录', en: 'Open folder' },
  'chat.skOpenDirFailed': { zh: '打不开目录：{error}', en: 'Cannot open the folder: {error}' },
  'chat.skMeta': {
    zh: '正文 {lines} 行 · {n} 个支持文件{names}',
    en: 'Body {lines} lines · {n} support files{names}',
  },
  'chat.skAdopt': { zh: '收进技能库', en: 'Add to skills' },
  'chat.skExecCheckFailed': {
    zh: '还有 {n} 处要改，改好才能入库',
    en: '{n} issues to fix before adding',
  },
  'chat.skFix': { zh: '让助手修这 {n} 项', en: 'Ask assistant to fix {n}' },
  'chat.skFixing': { zh: '助手修改中…', en: 'Assistant is fixing…' },
  'chat.skFixBusy': { zh: '先等当前回复结束', en: 'Wait for the current reply to finish' },
  'chat.skFixDraft': {
    zh: '输入框里已有内容，请先发送或清空',
    en: 'Send or clear your draft first',
  },
  'chat.skFixPrompt': {
    zh: '请修改候选技能「{name}」（{path}），解决入库前检查发现的问题。\n\n要求：\n- 只修改这个技能包内部，不要用工作目录里的文件兜底。\n- 如果引用的文件属于技能本身，请补进技能包；如果这里只是在描述项目已有的文件，请把正文改成明确的条件说明。\n- 名称不合规时，按提示改成合规名称，并确认修改后仍能从当前聊天目录找到候选技能。\n\n问题：\n{items}',
    en: 'Fix the candidate skill “{name}” ({path}) so it passes the pre-adoption checks.\n\nRules:\n- Change only files inside this skill package. Do not fall back to files in the working directory.\n- If a referenced file belongs to the skill, add it to the package. If the text only describes a file that may exist in the project, rewrite it as a conditional instruction.\n- For an invalid name, use a valid name as instructed and make sure the candidate is still discoverable from this chat’s working directory.\n\nIssues:\n{items}',
  },
  'chat.skFixCandidatePrompt': {
    zh: '请修改候选技能「{name}」（{path}），解决入库前预检发现的问题。\n\n要求：\n- 只修复下面这些问题，保留技能原本的用途。\n- 名称不合规时，按提示改成合规名称，并确认修改后仍能从当前聊天目录找到候选技能。\n\n问题：\n{items}',
    en: 'Fix the candidate skill “{name}” ({path}) so it passes the pre-adoption check.\n\nRules:\n- Fix only the issues below and preserve the skill’s purpose.\n- For an invalid name, use a valid name as instructed and make sure the candidate is still discoverable from this chat’s working directory.\n\nIssues:\n{items}',
  },
  /**
   * ★★ D492（使用者："或许可以有一个按钮，可以扫描当前目录下的 skill"）：扫描入口。
   *
   * 与上面那几条（生成者在 `skills-draft/` 写东西、每轮自动出现）是**两种来源**：
   * 这条是"我自己目录里有什么技能，扫一下"——所以按钮与摘要都只在扫描结果上出现。
   */
  'chat.skScan': { zh: '扫描技能', en: 'Scan for skills' },
  'chat.skScanBusy': { zh: '扫描中…', en: 'Scanning…' },
  'chat.skScanResult': { zh: '扫到 {n} 个：{ok} 个能收', en: 'Found {n}: {ok} ready' },
  'chat.skScanEmpty': {
    zh: '这个目录里没有 SKILL.md（扫了 {n} 个目录）',
    en: 'No SKILL.md in this directory ({n} folders scanned)',
  },
  // 三条上限各自说清是哪一条——"可能还有没扫到的"必须说出来，静默截断最坏
  'chat.skScanLimit': {
    zh: '（扫到上限了：{limit}，可能还有没扫到的）',
    en: ' (hit the limit: {limit} — there may be more)',
  },
  // 撞上的是哪一条上限：键名用**命名空间**（`chat.skScanLimit.*`），调用点写模板串拼出来
  'chat.skScanLimit.depth': { zh: '深度', en: 'depth' },
  'chat.skScanLimit.dirs': { zh: '目录数', en: 'folder count' },
  'chat.skScanLimit.hits': { zh: '命中数', en: 'match count' },
  'chat.skAdopted': { zh: '已收进技能库「{name}」', en: 'Added “{name}” to skills' },
  'chat.skOverwriteTitle': { zh: '同名技能已存在', en: 'A skill with that name exists' },
  'chat.skOverwriteBody': {
    zh: '库里已经有一条叫「{name}」的技能（你自己提炼的那条）。要用这次的生成覆盖它吗？它的正文与 {n} 个支持文件会被整份替换。',
    en: 'There is already a skill named “{name}” (the one you distilled). Replace it? Its body and its {n} support files are replaced wholesale.',
  },
  'chat.skOverwriteConfirm': { zh: '覆盖它', en: 'Replace' },
  // ── 候选智能体卡片（2026-11，D256）──
  /*
   * 与候选编排卡片（`chat.wf*`）同一张图纸：生成者把候选写成存储形状放进工作目录，
   * 聊天里出现一张卡；点「生成智能体」直接落库（建智能体 + 配套技能）并跳到智能体编辑页。
   * ⚠️ 词条里不许出现 markdown 记号（`**` 与反引号）——i18n 守卫要求。
   */
  'chat.agentReadyTitle': { zh: '已生成智能体「{name}」', en: 'Agent drafted: “{name}”' },
  'chat.agentBlockedTitle': { zh: '还不能生成：「{name}」', en: 'Not adoptable yet: “{name}”' },
  'chat.agentMeta': {
    zh: '配套技能 {n} 条（{skills}）· 指令 {chars} 字',
    en: '{n} companion skills ({skills}) · {chars} chars of instructions',
  },
  /**
   * ★★ D536（使用者：「生成者能造多技能智能体」）：一张候选卡片现在可能是几十条技能 +
   *   几百个支持文件 + 几个 subagent 定义。这三样都是**事实**（搬全了没有、带没带定义），
   *   拼在 meta 那一行——不是解释文字。
   */
  'chat.agentMetaFiles': { zh: '支持文件 {n} 个', en: '{n} support files' },
  'chat.agentMetaSubagents': {
    zh: '自带 subagent 定义 {n} 个（{files}）',
    en: '{n} bundled subagent definitions ({files})',
  },
  'chat.agentAdopt': { zh: '生成智能体', en: 'Create agent' },
  'chat.agentAdopted': { zh: '已生成智能体「{name}」', en: 'Created agent “{name}”' },
  'chat.trReadyTitle': { zh: '已生成触发服务「{name}」', en: 'Trigger service drafted: “{name}”' },
  'chat.trBlockedTitle': { zh: '还不能安装：「{name}」', en: 'Not installable yet: “{name}”' },
  'chat.trMeta': {
    zh: 'v{version} · {runtime} · {fields} 项配置 · {agents} 个智能体选择项',
    en: 'v{version} · {runtime} · {fields} config fields · {agents} agent selectors',
  },
  'chat.trMetaDependency': { zh: ' · 依赖 {file}', en: ' · requires {file}' },
  'chat.trPermissions': { zh: '权限：{permissions}', en: 'Permissions: {permissions}' },
  'chat.trPermissionsNone': { zh: '无额外权限', en: 'No extra permissions' },
  'chat.trPermissionNetwork': { zh: '网络访问 {items}', en: 'network {items}' },
  'chat.trPermissionSecrets': { zh: '密钥 {items}', en: 'secrets {items}' },
  'chat.trPermissionFilesystem': { zh: '服务数据目录', en: 'service data only' },
  'chat.trAdopt': { zh: '安装触发服务', en: 'Install trigger service' },
  'chat.trAdopted': {
    zh: '已安装触发服务「{name}」，请到触发器页编辑配置后启用',
    en: 'Installed trigger service “{name}”; edit its configuration on Triggers before enabling it',
  },
  'chat.trUpdated': {
    zh: '已更新触发服务「{name}」，原有配置已保留',
    en: 'Updated trigger service “{name}”; its configuration was preserved',
  },

  'chat.team.proposalPending': { zh: '等待确认', en: 'Awaiting approval' },
  'chat.team.changePending': {
    zh: '协作变更待确认',
    en: 'Collaboration change awaiting approval',
  },
  'chat.team.changeReason': {
    zh: '为什么需要变更：{reason}',
    en: 'Why this change is needed: {reason}',
  },
  'chat.team.changeBeforeApproval': {
    zh: '批准前不会创建成员、切换工作区或投递任务。',
    en: 'Nothing is created, moved, or dispatched until you approve.',
  },
  'chat.team.changeNewGroups': { zh: '新增工作组', en: 'New groups' },
  'chat.team.changeNewMembers': { zh: '新增成员', en: 'New members' },
  'chat.team.changeGroupAdjustments': { zh: '工作组调整', en: 'Group changes' },
  'chat.team.changeCapacity': {
    zh: '成员容量：{from} → {to}',
    en: 'Member capacity: {from} → {to}',
  },
  'chat.team.changeConcurrency': {
    zh: '并发上限：{from} → {to}',
    en: 'Concurrency limit: {from} → {to}',
  },
  'chat.team.changeAccess': {
    zh: '访问范围：{from} → {to}',
    en: 'Access: {from} → {to}',
  },
  'chat.team.changeWorktree': {
    zh: '工作区策略：{from} → {to}',
    en: 'Workspace policy: {from} → {to}',
  },
  'chat.team.changeMemberAddition': {
    zh: '{agent} × {count} → {group}',
    en: '{agent} × {count} → {group}',
  },
  'chat.team.changeMaxConcurrency': {
    zh: '团队总并发：{from} → {to}',
    en: 'Team concurrency: {from} → {to}',
  },
  'chat.team.changeWorkerPermission': {
    zh: 'Worker 权限：{from} → {to}',
    en: 'Worker permissions: {from} → {to}',
  },
  'chat.team.changeInstruction': {
    zh: '批准后立即投递的{access}任务',
    en: '{access} task dispatched after approval',
  },
  'chat.team.changeInstructionGroup': {
    zh: '派发给工作组「{group}」',
    en: 'Sent to group “{group}”',
  },
  'chat.team.changeInstructionMember': {
    zh: '派发给成员「{member}」',
    en: 'Sent to member “{member}”',
  },
  'chat.team.changeApprove': { zh: '批准并继续', en: 'Approve and continue' },
  'chat.team.changeApproving': { zh: '正在批准…', en: 'Approving…' },
  'chat.team.changeDecline': { zh: '拒绝', en: 'Decline' },
  'chat.team.changeDeclining': { zh: '正在拒绝…', en: 'Declining…' },
  'chat.team.changeApproved': {
    zh: '已批准变更，新的协作范围已生效。',
    en: 'Change approved. The new collaboration scope is active.',
  },
  'chat.team.changeDeclined': {
    zh: '已拒绝这项协作变更。',
    en: 'The collaboration change was declined.',
  },
  'chat.team.changeRailWaiting': {
    zh: '有 {count} 项协作变更等待确认，请在对话中处理。',
    en: '{count} collaboration change(s) awaiting approval in the conversation.',
  },
  'chat.team.proposalMeta': {
    zh: '{groups} 个工作组 · {tasks} 项任务',
    en: '{groups} group(s) · {tasks} task(s)',
  },
  'chat.team.groupBasedOn': { zh: '基于已有智能体「{name}」', en: 'Uses existing agent “{name}”' },
  'chat.team.groupAccessAndWorkspace': {
    zh: '文件访问：{access} · {workspace}',
    en: 'File access: {access} · {workspace}',
  },
  'chat.team.groupCapacity': {
    zh: '{members} 名成员 · 并发上限 {concurrency}',
    en: '{members} member(s) · concurrency {concurrency}',
  },
  'chat.team.accessReadOnly': { zh: '只读', en: 'Read-only' },
  'chat.team.accessWrite': { zh: '可写', en: 'Writable' },
  'chat.team.worktreeInherit': { zh: '沿用原工作区策略', en: 'Inherit workspace policy' },
  'chat.team.worktreeExplicit': { zh: '使用指定工作区', en: 'Use specified workspace' },
  'chat.team.worktreeGit': { zh: '独立 Git worktree', en: 'Isolated Git worktree' },
  'chat.team.tasksTitle': { zh: '查看 {count} 项任务', en: 'View {count} task(s)' },
  'chat.team.limit': {
    zh: '最多并行 {count} 名成员 · Worker 权限：{permission}',
    en: 'Up to {count} members at once · worker permissions: {permission}',
  },
  'chat.team.permissionInherit': { zh: '沿用平台默认权限', en: 'Inherit platform permissions' },
  'chat.team.permissionAuto': { zh: '自动确认', en: 'Auto approve' },
  'chat.team.permissionBypass': { zh: '跳过权限确认', en: 'Bypass permission prompts' },
  'chat.team.confirm': { zh: '开始协作', en: 'Start collaboration' },
  'chat.team.confirming': { zh: '正在开始…', en: 'Starting…' },
  'chat.team.worktreeFixing': { zh: '助手处理中…', en: 'Assistant is fixing…' },
  'chat.team.worktreeFixBusy': { zh: '先等当前回复结束', en: 'Wait for the current reply to finish' },
  'chat.team.worktreeFixDraft': {
    zh: '输入框里还有草稿或附件，请先发送或移除',
    en: 'Send or remove your draft and attachments first',
  },
  'chat.team.worktreeFixUnresolved': {
    zh: '助手已处理，但工作区还没有准备好。请查看助手回复后再试。',
    en: 'The assistant responded, but the workspace is still not ready. Check its reply and try again.',
  },
  'chat.team.worktreeIssueTitle': {
    zh: '需要先处理 Git 工作区',
    en: 'Prepare a Git workspace first',
  },
  'chat.team.worktreeIssueExplanation': {
    zh: '这组方案需要独立 Git worktree，但当前工作区还不能创建它。平台不会自动修改成员权限。',
    en: 'This plan needs an isolated Git worktree, but the current workspace cannot create one. The platform will not change member permissions automatically.',
  },
  'chat.team.worktreePrepare': {
    zh: '准备 Git 工作区并继续',
    en: 'Prepare Git workspace and continue',
  },
  'chat.team.worktreePreparing': { zh: '正在准备…', en: 'Preparing…' },
  'chat.team.worktreePrepareConfirmTitle': {
    zh: '准备本地 Git 工作区？',
    en: 'Prepare a local Git workspace?',
  },
  'chat.team.worktreePrepareConfirmMessage': {
    zh: '会在当前工作区初始化本地 Git 仓库，并为现有文件创建一次本地基线提交。不会设置远端、推送或发布；完成后方案权限保持不变，只有准备成功才会开始协作。',
    en: 'This initializes a local Git repository in the current workspace and creates one local baseline commit for the existing files. It does not configure a remote, push, or publish. Plan permissions stay unchanged, and collaboration starts only if preparation succeeds.',
  },
  'chat.team.worktreePrepareConfirmLabel': {
    zh: '准备并继续',
    en: 'Prepare and continue',
  },
  'chat.team.worktreeReadOnly': {
    zh: '改为只读团队',
    en: 'Make team read-only',
  },
  'chat.team.worktreeReadOnlyBusy': {
    zh: '正在改为只读…',
    en: 'Making read-only…',
  },
  'chat.team.worktreeReadOnlyDone': {
    zh: '已改为只读方案，请检查后确认开始',
    en: 'Plan changed to read-only. Review it before starting.',
  },
  'chat.team.worktreeInspect': { zh: '让助手检查', en: 'Ask assistant to inspect' },
  'chat.team.worktreeInspecting': { zh: '正在检查…', en: 'Inspecting…' },
  'chat.team.worktreeChanged': {
    zh: '助手修改了协作方案，平台已停止自动开始。请检查新的权限和分组，再重新确认。',
    en: 'The assistant changed the collaboration plan, so automatic start has stopped. Review the new permissions and groups, then confirm again.',
  },
  'chat.team.readOnlyReview': {
    zh: '已改为只读方案。成员只负责分析和审查，文件由负责人修改。请确认后再开始协作。',
    en: 'This is now a read-only plan. Members analyze and review; the lead edits files. Confirm again to start.',
  },
  'chat.team.confirmReadOnly': {
    zh: '确认只读方案并开始',
    en: 'Confirm read-only plan and start',
  },
  'chat.team.worktreeStalled': {
    zh: '工作区还没有准备好。可以先让助手检查原因和处理方式。',
    en: 'The workspace is not ready. Ask the assistant to inspect it and explain the choices.',
  },
  'chat.team.worktreeChangeBlocked': {
    zh: '工作区还没有准备好，本次变更暂未批准。请先处理 Git 工作区后再试。',
    en: 'The workspace is not ready, so this change was not approved. Prepare the Git workspace and try again.',
  },
  'chat.team.worktreeRecover': { zh: '让助手检查', en: 'Ask assistant to inspect' },
  'chat.team.worktreePreparePrompt': {
    zh: '用户已明确同意为协作方案「{title}」准备本地 Git 工作区。\n\n问题：{reason}\n\n现在只执行以下操作：\n- 在当前工作目录内初始化本地 Git 仓库，并为现有文件创建一个本地基线提交。\n- 不配置远端、不推送、不发布；不创建团队，不确认方案。\n- 不得修改协作方案中的访问权限、成员、并发上限、任务或工作区策略。\n\n如果当前目录不适合建立基线提交，请停止并向用户说明，不要绕过限制。完成后回复。',
    en: 'The user explicitly approved preparing a local Git workspace for the collaboration plan “{title}”.\n\nProblem: {reason}\n\nDo only this now:\n- Initialize a local Git repository in the current working directory and create one local baseline commit for the existing files.\n- Do not configure a remote, push, or publish; do not create the team or confirm the plan.\n- Do not change group access, members, concurrency, tasks, or workspace policy in the collaboration plan.\n\nIf this directory is not suitable for a baseline commit, stop and explain why; do not work around the restriction. Reply when finished.',
  },
  'chat.team.worktreeFixPrompt': {
    zh: '请只读检查协作方案「{title}」的工作区问题，并向用户说明原因和可选处理方式。\n\n问题：{reason}\n\n要求：\n- 只检查，不创建或修改文件，不初始化 Git，不提交，不推送。\n- 不修改协作方案中的访问权限、成员、并发上限、任务或工作区策略。\n- 不要把可写组改成只读；给出清楚的下一步后等待用户选择。\n- 完成后直接回复。',
    en: 'Inspect the workspace issue for the collaboration plan “{title}” and explain the cause and available choices without changing anything.\n\nProblem: {reason}\n\nRules:\n- Inspect only. Do not create or edit files, initialize Git, commit, or push.\n- Do not change group access, members, concurrency, tasks, or workspace policy in the collaboration plan.\n- Do not turn writable groups into read-only groups; give clear next steps and wait for the user to choose.\n- Reply when finished.',
  },
  'chat.team.decline': {
    zh: '不用团队，继续由助手完成',
    en: 'Continue without a team',
  },
  'chat.team.cancelling': { zh: '正在取消…', en: 'Cancelling…' },
  'chat.team.unknownAgent': { zh: '未知智能体', en: 'Unknown agent' },
  'chat.team.messageUnavailable': { zh: '协作记录暂不可用', en: 'Team record unavailable' },
  'chat.systemNotice': { zh: '平台提醒', en: 'Platform notice' },
  'chat.team.executionProcess': { zh: '执行过程', en: 'Execution' },
  'chat.team.kindInstruction': { zh: '任务', en: 'Task' },
  'chat.team.kindReport': { zh: '汇报', en: 'Report' },
  'chat.team.kindSystem': { zh: '提醒', en: 'Reminder' },
  'chat.team.partySystem': { zh: '平台', en: 'Platform' },
  'chat.team.ungrouped': { zh: '未分组', en: 'Ungrouped' },
  'chat.team.outcomeDone': { zh: '已完成', en: 'Done' },
  'chat.team.outcomeFailed': { zh: '失败', en: 'Failed' },
  'chat.team.outcomeBlocked': { zh: '受阻', en: 'Blocked' },
  'chat.team.deliveryCancelled': { zh: '已取消', en: 'Cancelled' },
  'chat.team.deliveryUnknownHint': {
    zh: '可能已送达，等待核对；不会自动重复投递。',
    en: 'It may have been delivered. Verify before sending again; no automatic retry will be made.',
  },
  'chat.team.deliveryConfirmUndelivered': {
    zh: '确认未送达并重新投递',
    en: 'Confirm undelivered and send again',
  },
  'chat.team.deliveryConfirmTitle': {
    zh: '确认上次投递没有送达？',
    en: 'Confirm the last delivery did not arrive?',
  },
  'chat.team.deliveryConfirmMessage': {
    zh: '平台会先再核对一次 Run。只有仍然找不到对应运行时，才会创建一个新的投递；如果已经送达，会直接恢复状态，不会重复执行。',
    en: 'AgentDeck checks for the run once more. A new delivery is created only if it still cannot be found; if it was delivered, the status is restored and nothing runs twice.',
  },
  'chat.team.deliveryConfirmLabel': {
    zh: '确认未送达并重新投递',
    en: 'Confirm and send again',
  },
  'chat.team.deliveryRetrying': {
    zh: '正在核对…',
    en: 'Checking…',
  },
  'chat.team.deliveryRetried': {
    zh: '已确认未送达，正在重新投递。',
    en: 'Marked undelivered and sending again.',
  },
  'chat.team.deliveryRestored': {
    zh: '已找到原运行，已恢复为已送达。',
    en: 'The original run was found; delivery has been restored.',
  },
  'chat.team.tabCollaboration': { zh: '协作', en: 'Team' },
  'chat.team.tabFiles': { zh: '目录', en: 'Directory' },
  'chat.team.tabExperiments': { zh: '实验', en: 'Experiments' },
  'chat.experiment.new': { zh: '新建实验', en: 'New experiment' },
  'chat.experiment.newHint': {
    zh: '实验目录由平台分配并固定。创建后仍是空草案，不会自动保存流程或开始运行。',
    en: 'The platform assigns and fixes the experiment directory. Creating it leaves an empty draft; no flow is saved and nothing runs automatically.',
  },
  'chat.experiment.placeholder': {
    zh: '描述实验目标，或者先创建空实验…',
    en: 'Describe the experiment goal, or create an empty experiment first…',
  },
  'chat.experiment.untitled': { zh: '未命名实验', en: 'Untitled experiment' },
  'chat.experiment.create': { zh: '创建实验', en: 'Create experiment' },
  'chat.experiment.draftStatus': {
    zh: '实验已创建，流程还是空草案。',
    en: 'The experiment exists, and its flow is still an empty draft.',
  },
  'chat.experiment.nextStep': {
    zh: '在左侧对话说明目标和验收要求，让智能体编写实验程序与资料；保存和运行由你确认。',
    en: 'Describe the goal and acceptance criteria in the conversation. The agent writes the program and materials; you confirm saving and running.',
  },
  'chat.team.leadName': { zh: '负责人 · {name}', en: 'Lead · {name}' },
  'chat.team.leadParty': { zh: '负责人 {name}', en: 'Lead {name}' },
  'chat.team.statusPending': { zh: '等待确认', en: 'Awaiting approval' },
  'chat.team.statusActive': { zh: '协作中', en: 'Active' },
  'chat.team.statusCompleted': { zh: '已完成', en: 'Completed' },
  'chat.team.statusCancelled': { zh: '已结束', en: 'Ended' },
  'chat.team.statusFailed': { zh: '失败', en: 'Failed' },
  'chat.team.groups': { zh: '工作组', en: 'Groups' },
  'chat.team.taskPendingCount': { zh: '任务挂起', en: 'Pending tasks' },
  'chat.team.taskPendingCountTitle': {
    zh: '「{group}」当前挂起 {count} 个任务',
    en: '“{group}” has {count} pending task(s)',
  },
  'chat.team.railPendingTitle': {
    zh: '协作栏 · 当前挂起 {count} 个任务',
    en: 'Collaboration · {count} pending task(s)',
  },
  'chat.team.membersSummary': {
    zh: '{idle} 人空闲 · 共 {members} 人',
    en: '{idle} idle of {members} member(s)',
  },
  'chat.team.taskPending': { zh: '挂起', en: 'Pending' },
  'chat.team.taskRunning': { zh: '执行中', en: 'Running' },
  'chat.team.taskUnknown': { zh: '需关注', en: 'Needs attention' },
  'chat.team.taskCompletedBy': { zh: '由 {member} 执行', en: 'Run by {member}' },
  'chat.team.taskWaitingForMember': { zh: '等待成员领取', en: 'Waiting for a member' },
  'chat.team.taskExecutedByGroup': {
    zh: '由 {group} · {member} 执行',
    en: 'Run by {group} · {member}',
  },
  'chat.team.taskWaitingInGroup': {
    zh: '{group} · 等待成员领取',
    en: '{group} · Waiting for a member',
  },
  'chat.team.taskCompletedAt': { zh: '完成于 {time}', en: 'Completed {time}' },
  'chat.team.taskStartedAt': { zh: '开始于 {time}', en: 'Started {time}' },
  'chat.team.taskCreatedAt': { zh: '创建于 {time}', en: 'Created {time}' },
  'chat.team.taskLatestReport': { zh: '最新汇报', en: 'Latest report' },
  'chat.team.taskRequirements': { zh: '任务要求', en: 'Task brief' },
  'chat.team.taskRequirementCount': { zh: '{count} 轮', en: '{count} round(s)' },
  'chat.team.taskExecutionHistory': { zh: '执行记录', en: 'Execution history' },
  'chat.team.taskExecutionHistoryCount': { zh: '共 {count} 条', en: '{count} record(s)' },
  'chat.team.taskFollowUp': { zh: '补充任务', en: 'Follow-up' },
  'chat.team.taskSystemRecord': { zh: '协作提醒', en: 'Team reminder' },
  'chat.team.taskReportRecord': { zh: '汇报', en: 'Report' },
  'chat.team.taskNoTerminalReport': {
    zh: '这次运行结束时没有提交终态汇报，请核对执行结果。',
    en: 'This run ended without a final report. Check the result.',
  },
  'chat.team.pendingNoMembers': { zh: '确认后才会创建成员。', en: 'Members are created only after approval.' },
  'chat.team.groupNoMembers': { zh: '这个工作组还没有成员。', en: 'This group has no members yet.' },
  'chat.team.memberProvisioning': { zh: '准备中', en: 'Provisioning' },
  'chat.team.memberIdle': { zh: '空闲', en: 'Idle' },
  'chat.team.memberRunning': { zh: '运行中', en: 'Running' },
  'chat.team.memberError': { zh: '出错', en: 'Error' },
  'chat.team.memberArchived': { zh: '已退出', en: 'Archived' },
  'chat.team.memberQueue': { zh: '队列 {count}', en: 'Queue {count}' },
  'chat.team.memberPaused': { zh: '队列已暂停', en: 'Queue paused' },
  'chat.team.branchLabel': { zh: '分支', en: 'Branch' },
  'chat.team.worktreeDirty': { zh: '有未提交修改', en: 'Uncommitted changes' },
  'chat.team.noWorkspace': { zh: '尚未创建工作区', en: 'No workspace created yet' },
  'chat.team.boundary': { zh: '协作边界', en: 'Boundaries' },
  'chat.team.boundaryPermissions': {
    zh: 'Worker 权限：{permission}',
    en: 'Worker permissions: {permission}',
  },
  'chat.team.boundaryConcurrency': {
    zh: '最多并行 {count} 名成员',
    en: 'Up to {count} members at once',
  },
  'chat.team.boundaryGit': {
    zh: '不会自动提交、推送、合并或发布。',
    en: 'Never commits, pushes, merges, or publishes automatically.',
  },
  'chat.team.end': { zh: '结束协作', en: 'End collaboration' },
  'chat.team.ending': { zh: '正在结束…', en: 'Ending…' },
  'chat.team.endConfirmTitle': { zh: '结束这次协作？', en: 'End this collaboration?' },
  'chat.team.endConfirmMessage': {
    zh: '会停止后续派发和正在执行的成员，但会保留成员、汇报、运行记录和产物。不会自动提交、推送或合并。',
    en: 'This stops further dispatch and active members, while keeping members, reports, runs, and outputs. Nothing is committed, pushed, or merged automatically.',
  },
  'chat.team.endConfirmLabel': { zh: '结束协作', en: 'End collaboration' },
  'chat.team.ended': { zh: '协作已结束', en: 'Collaboration ended' },
  'chat.team.historyEntry': { zh: '历史协作', en: 'Team history' },
  'chat.team.relaunch': { zh: '再次发起协作', en: 'Start a new collaboration' },
  'chat.team.relaunchBusy': { zh: '正在请求新方案…', en: 'Requesting a new plan…' },
  'chat.team.relaunchPrompt': {
    zh: '上一次协作「{title}」已经结束。请基于当前对话和已有结果，重新评估是否需要协作；如果需要，请提出一个新的协作方案。先不要创建成员或开始执行，等我确认新方案。',
    en: 'The previous collaboration “{title}” has ended. Reassess whether collaboration is still useful based on this conversation and the existing results. If it is, propose a new collaboration plan. Do not create members or start executing yet; wait for me to approve the new plan.',
  },
  'chat.team.relaunchBusyToast': {
    zh: '先等当前回复结束，再发起新的协作',
    en: 'Wait for the current reply to finish before starting a new collaboration',
  },
  'chat.team.relaunchDraftToast': {
    zh: '输入框里还有草稿或附件，请先发送或移除',
    en: 'Send or remove your draft and attachments first',
  },
  'chat.team.relaunchFailed': {
    zh: '新方案请求还没有发出，请检查输入框后重试。',
    en: 'The request for a new plan was not sent. Check the composer and try again.',
  },
  'chat.team.endPending': {
    zh: '已停止后续派发，但仍有成员正在收尾，请稍后再次结束协作。',
    en: 'Further dispatch has stopped, but some members are still finishing. Try ending again shortly.',
  },
} as const satisfies TextCatalog
