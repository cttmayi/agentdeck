import type { TextCatalog } from '../text.ts'

/**
 * 智能体区域（`views/Agents.svelte`、`components/AgentForm.svelte`——D249 起新建与
 * 编辑是同一个组件）.
 *
 * ⚠️ zh 的值改之前先看一眼**有没有东西钉着它**：中文是默认语言，既有测试、布局
 *    探针与文档都引用它。⚠️ 但"与迁移之前逐字一致"**不再是判据**（2026-09 的文案
 *    改写把那批文字按"这句话是给谁看的"重写了一遍：去掉开发口径、机器取值与
 *    markdown 残留）。有引用就一起改，没有就按读者改。
 *
 * ⚠️ 有些提示被拆成 `*Before` / `*Strong` / `*After` 这样的碎片：原文里夹着
 *    `<strong>` / `<code>` 这类**元素**，词条只能存纯文本，元素留在标记里。
 *    碎片要按 zh 的原样拼回去（`en` 侧缺的空格自己补），拼出来的句子才通。
 */
export const agentsText = {
  // ── 两个以上文件共用的角色词 ──
  /**
   * ★ 分批第 268 批（使用者："期待分组，将『内置』分成一直，其他分成组（取名你帮忙取一下）"）：
   *   左栏按「内置 / 自建」归堆。组名两个都是两个字（对称、416px 的栏里更好扫）；
   *   标题后面那句小字顺手解释了为什么内置那些没有删除按钮。
   */
  /**
   * ★ 分批第 269 批：详情页补**标题栏**（与任务页 / 聊天页同一套）。
   *   名字从卡片里移到标题，改名就地改（只改草稿，点「保存」才写库）。
   */
  /** 没有改动时「保存」置灰（点了也不会有事发生，那是假按钮）。 */
  'agents.saveNothing': { zh: '没有改动', en: 'Nothing to save' },
  /** 内置 agent 整张卡片只读——说清能做什么（只有「恢复成默认值」）。 */
  'agents.builtinReadOnly': {
    zh: '平台内置：只读。要回到平台默认用「恢复成默认值」。',
    en: 'Shipped with the platform: read-only. Use "Restore default" to go back to the platform version.',
  },
  /**
   * ★ 分批第 274 批（使用者定方案 A："内置和自建在呈现方式上行为不同一" ⇒ 同一套骨架、
   *   只读的就锁住）。只读控件右上角那枚小字与其余只读文案都从这里来。
   */
  'agents.lockReadOnly': { zh: '只读', en: 'read-only' },
  /* ⚠️ 2026-11（D153：「类型 / 岗位」那一格删掉）＋ D155（列表行的成员徽标删掉）：
       这两处界面没了之后，它们专用的词条一并删了——`roleLabel` / `roleFixed` /
       `roleFixedHint` / `roleDesc*` / `rolePlainHint`（D153）与 `roleDrafter` /
       `roleMemoryTidy` / `roleAgentMaker` / `roleSkillReviewer` / `rolePlain`（D155）。
       留着就是给不存在的界面写文案；"这条是哪一条出厂成员"现在由**名字**（带「（内置）」）
       与详情页的「入口 / 平台动作」说。 */
  /** 只读态的写入口：输入框里那句占位说明它不是坏了，是不能写。 */
  'agents.memoryAddLocked': { zh: '内置智能体不能手写记忆（由平台维护）', en: 'Built-in agents take no hand-written memories' },
  'agents.saveTitle': { zh: '保存改动（记忆也在这里一起提交）', en: 'Save changes (memory is submitted here too)' },
  /** 副题一行：`CLI：claude · 记忆 3 条 · 2 个技能`。 */
  'agents.headSub': {
    zh: 'CLI：{cli} · {memory} · {skills} 个技能',
    en: 'CLI: {cli} · {memory} · {skills} skill(s)',
  },
  'agents.headMemoryOn': { zh: '记忆 {n} 条', en: 'memory {n}' },
  'agents.headMemoryOff': { zh: '记忆关着', en: 'memory off' },
  'agents.groupBuiltin': { zh: '内置', en: 'Built-in' },
  'agents.groupOwn': { zh: '自建', en: 'Yours' },
  'agents.groupBuiltinHint': { zh: '平台自带，不能删', en: 'Shipped with the platform, cannot be deleted' },
  'agents.groupOwnHint': { zh: '你建的，可改可删', en: 'Created by you — editable and deletable' },
  /** 选中的那条正好在收起来的组里时，标题上留一句（右栏还在显示它，列表里却"不见了"）。 */
  'agents.groupSelectionHere': { zh: '选中的在这里', en: 'selection is in here' },
  /*
   * ⚠️ 2026-11（S4，D127）：`agents.roleExecutor`（执行）/ `agents.roleReviewer`（审核）
   *   随**角色退场**删——用户建的 agent 不再分执行与审核，统一叫「智能体」。
   */
  // ★ 2026-10（D81/D82）：内置的起草者 / 沉淀审核者……列表徽标要能说出它们是谁。
  //   ⚠️ 少了这两条，列表上它们会显示成「执行」——一个**永远不会接任务**的 agent
  //   被标成执行者，使用者会去问"它为什么不干活"。
  // ★ 分批第 191 批删掉五条词条：`agents.restoreInstructions` / `…Title` / `…Body` /
  //   `…None` / `…Done`（「恢复上一版指令」随「沉淀成 Agent」一起下线——快照的唯一写入方
  //   是那条入库路径，功能删掉后它就成了死接口。使用者 2026-11 定：整条删掉）。

  /**
   * ★ 分批第 54 批：**同一个东西只留一个词**。
   *
   * 它在三处被叫过三个名字：角色徽标「审核沉淀」、设置里的开关「沉淀审核」、
   * 服务端拒绝文案「skill 审核」。使用者看的是同一件事，三个词只会让人怀疑
   * "是不是三种不同的东西"（与上一批「指令 / 身份」同一类毛病）。
   *
   * 统一成「沉淀审核」——与 `settings.reviewerScriptRun` 那个开关一致。
   * 判据见 `tests/i18n-terms.test.ts`（术语一致检查）。
   */
  // ★ 分批第 244 批：内置「记忆整理者」（「整理成记忆」那条分析 run）。
  //   同样必须有自己的词——否则列表上它被标成「执行」，而那是一条永远不接活的 agent。
  // ★ 2026-11 设计定稿：内置「智能体生成者」（聊天里问岗位、出岗位卡的那一条）。
  //   同样必须有自己的词——它是唯一**能聊天**的内置角色，标成「执行」会让人以为
  //   它接任务干活（它只问只写不干活）。
  /*
   * ⚠️ 2026-11（S4，D127）：`agents.roleExecutorHint` / `roleReviewerHint` /
   *   `roleReviewerHintShort` 三条（角色选择器两张卡的副说明）随角色退场删。
   *   `agents.roleLabel`（"角色"那一格的名字）也一起删——那一格现在是"岗位说明"。
   */
  /*
   * ★ 2026-11（D152）：这一格的标题原来叫「岗位」。
   *
   * 改名的理由不是审美，是**这个词现在描述的比它实际管的宽**：这一格在平台成员身上
   * 显示"它是哪一条出厂成员 + 由平台固定"，在自建智能体身上只有一句「智能体」——
   * 而"岗位"这个词会让人以为它是个**能力开关**（正是 D145 要拆掉的那层）。
   * 「类型」两种情形都读得通，也不会与「指令 = 第一句话的 ② 身份」撞词。
   */
  'agents.nameLabel': { zh: '名称', en: 'Name' },
  // ── 「目录」一节（D248：新建页与编辑页共用；新建时置灰不展开）──
  'agents.dirTitle': { zh: '目录', en: 'Folder' },
  'agents.dirHint': {
    zh: '这个智能体的文件（agent.json / 指令 / 独有技能）——点文件名就能改，保存写回磁盘',
    en: 'Its files (agent.json · instructions · own skills); open one to edit and save',
  },
  'agents.dirAfterCreate': { zh: '创建后才能编辑这里面的文件', en: 'Editable after the agent is created' },
  'agents.memoryAfterCreate': { zh: '创建后才能开记忆', en: 'Memory can be enabled after creation' },
  'agents.createNeedsName': {
    zh: '名字非空、入口至少勾一项，才能创建',
    en: 'Name is required, and pick at least one entry',
  },
  'agents.exclusiveSkillsAfterCreate': {
    zh: '创建后才能写独有技能（在这个智能体的目录里）',
    en: 'Own skills can be written after creation (in this agent’s folder)',
  },
  // ── 记忆（分批第 240 批）──
  // ★ 位置在「指令」下面：人设是人定的、记忆是长出来的，两者挨着放才分得清。
  /**
   * ★ 分批第 245 批：记忆功能的**总开关**（使用者："配置页面里面有个选项，表示是否使能记忆功能"）。
   */
  /**
   * ★ 分批第 250 批：保存时"因为已经有了而没加"的条目要说出来
   *   （不说的话表现是"我加了一条，保存后又不见了"——它其实一直在库里）。
   */
  'agents.memorySkipped': {
    zh: '{n} 条已经在记忆里了，没有重复添加',
    en: '{n} entry/entries were already remembered — not added twice',
  },
  /**
   * ★ 分批第 253 批：「删」是"划掉 + 保存才生效"（与「指令」同一套写语义）。
   *   不写出来就是个坑：点了删、卡片还在 ⇒ 使用者以为按钮坏了（实测就是这么报的）。
   *   ⚠️ 两个数字都可能为 0（"只删没加"也很常见），所以文案要经得起 0。
   */
  'agents.memoryPending': {
    zh: '还没保存：{dropped} 条划掉待删除、{added} 条待新增——点下面的「保存」才生效。',
    en: 'Not saved yet: {dropped} marked for removal, {added} to be added — click Save below to apply.',
  },
  'agents.memoryEnabled': { zh: '启用记忆', en: 'Enable memory' },
  'agents.memoryEnabledHint': {
    zh: '关掉：不带入第一句话、不能添加、不能整理。已有条目保留。',
    en: 'Off: nothing is fed in, nothing can be added, tidying is unavailable. Existing entries are kept.',
  },
  'agents.memoryLabel': { zh: '记忆', en: 'Memory' },
  'agents.memoryCount': { zh: '{n} 条', en: '{n} entries' },
  /** 智能体列表行里那个小字：**自己带"记忆"两个字**（那一行没有别的上下文，只写"3 条"读不出是什么）。 */
  'agents.memoryCountInline': { zh: '记忆 {n}', en: 'memory {n}' },
  'agents.memoryHint': {
    zh: '会进第一句话（排在指令之后）',
    en: 'Goes into the first sentence, after the instructions',
  },
  'agents.memoryPreview': { zh: '预览第一句话 →', en: 'Preview the first sentence →' },
  /**
   * ★ 分批第 260 批：「合并同类」。让整理者读**它的全部记忆**，把同义的几条并成一条更抽象的说法、
   *   把过时的标成"忘掉"，摆给人确认。使用者库里那 21 条重复就是手工删 14 条 vs 一键合并的差别。
   */
  'agents.memoryConsolidate': { zh: '合并同类…', en: 'Merge duplicates…' },
  'agents.memoryConsolidated': { zh: '已按你的确认更新记忆', en: 'Memory updated as you confirmed' },
  'agents.memoryPreviewTitle': { zh: '它这一轮会收到的第一句话（② 身份 + 经验）', en: 'The first sentence this run gets (identity + experience)' },
  /**
   * ★ 分批第 266 批：字数预算去掉了（全部带上）⇒ 这句里不再有"预算 1200 字"，
   *   `memoryPreviewDropped`（"另有 N 条超出预算"）整条删掉——那个状态不存在了。
   *   保留字数显示：记忆变长时，人应该看得见代价。
   */
  'agents.memoryPreviewStats': {
    zh: '本轮带入 {used} 条（共 {chars} 字，其中 {pinned} 条置顶）',
    en: '{used} entries go in ({chars} chars, {pinned} pinned)',
  },
  'agents.memoryPreviewHint': {
    zh: '只读：服务端按已保存的指令与记忆渲染，与投递出去的逐字一致。',
    en: 'Read-only: rendered by the daemon from the saved instructions and memory, byte-identical to what is delivered.',
  },
  /**
   * ★ 第 269 批（使用者："需要精简文字"）：空态压成一句——输入框的 placeholder
   *   已经说了"记一条它下次该记得的事"，这里不必再说一遍怎么加。
   */
  'agents.memoryKindLabel': { zh: '记忆类型', en: 'Memory kind' },
  'agents.memoryKind.preference': { zh: '偏好', en: 'Preference' },
  'agents.memoryKind.fact': { zh: '事实', en: 'Fact' },
  'agents.memoryKind.lesson': { zh: '教训', en: 'Lesson' },
  'agents.memoryKind.commitment': { zh: '约定', en: 'Commitment' },
  'agents.memoryTextLabel': { zh: '记忆正文', en: 'Memory text' },
  'agents.memoryAddPlaceholder': {
    zh: '记一条它下次该记得的事，例如「这个仓库跑测试用 pnpm」',
    en: 'Something it should remember next time, e.g. "this repo tests with pnpm"',
  },
  'agents.memoryAdd': { zh: '记下', en: 'Add' },
  'agents.memoryEdit': { zh: '改', en: 'Edit' },
  'agents.memoryRemove': { zh: '删', en: 'Delete' },
  'agents.memoryUndo': { zh: '恢复', en: 'Undo' },
  /**
   * ★ 分批第 266 批：字数预算去掉之后，置顶的语义只剩**顺序**（全都带上了，
   *   不再有"保证带上 vs 可能被裁"的差别）。所以这句改成说清它现在真的做什么：
   *   把这条排在记忆块的最前面。
   */
  'agents.memoryPinTitle': {
    zh: '置顶：这条排在记忆块的最前面（全都带上，只是顺序靠前）',
    en: 'Pin: this one sits at the top of the memory block (everything is included; pinning only affects order)',
  },
  'agents.memoryMetaNew': { zh: '新的 · 保存后生效', en: 'new · saved on save' },
  'agents.memoryNeverUsed': { zh: '还没用过', en: 'never used yet' },
  'agents.memoryUsed': { zh: '用过 {n} 次', en: 'used {n}×' },
  'agents.memoryEvidence': { zh: '出处：run {run}…', en: 'From run {run}…' },

  'agents.instructionsLabel': { zh: '指令', en: 'Instructions' },
  /**
   * ★ 分批第 53 批：在「指令」下面说明它进第一句话的哪一块。
   *
   * 使用者报的困惑：智能体页叫「指令」、模版页叫「② 身份」，看不出是同一份。
   * 这句把它钉死：**内容在这里编辑，位置在模版页决定**。
   */
  // ⚠️ 2026-10（使用者的决定）：`reviewerFieldLabel`（由谁来审它）、
  // `noAutoReview`、`workDirLabel`（默认工作目录）、`workDirPlaceholder` 随设置
  // 一起删了——审核走智能体组；工作目录是任务级的。协议字段原样保留。
  'agents.attachedSkillsLabel': { zh: '挂载的技能', en: 'Attached skills' },
  'agents.runtimeCurrent': { zh: '{key}（当前）', en: '{key} (current)' },

  // ── Agents.svelte：清单 ──
  /**
   * ⚠️ 这里**原有一个 `agents.viewTitle`**（`智能体` / `Agents`），2026-09 改版时
   *    删了：页名由顶栏显示，而顶栏与侧栏共用同一个词条（`shell.navAgents`，见
   *    `apps/web/src/lib/view.ts` 的 `VIEW_TITLE_KEYS`）。它原来值的字面与
   *    `shell.navAgents` **一字不差**，是纯粹的第二个来源。
   */
  /**
   * ⚠️ 这里**原有 `agents.listHint*`**（"每个 agent 独立配置指令、技能子集与角色：
   *    **执行者**接到任务动手干活，**审核者**按它自己那份判断依据给判决——所以换
   *    一个审核 agent 就等于换一套判断依据。"），2026-09 按要求从**左栏栏头**去掉，
   *    内容**并进了右栏空态**（`agents.pickOneRole*`，见下面 `agents.pickOneHint`
   *    那一段）——它讲的是"选中之后你会看到什么"，搬去"什么都没选中"那一屏才贴题。
   *    原来的键名带 `listHint`（左栏清单上方那段提示），搬走之后名字会指错地方，
   *    所以一并改名为 `pickOneRole*`。
   */
  /*
   * ★ D324：三个生成者各有一颗**同款入口**（编排页 / 技能页 / 这一页），词条也同款。
   *   为什么入口长在"新建"旁边而不是并进「新建智能体」：生成是**聊出来的**（要来回问几次），
   *   而「新建」是**手填**。两种起步方式在界面上各占一颗，人一眼看得出"我现在要的是哪种"
   *   ——这一页原来只有手填那条路，同一族功能长了两副样子（使用者点出来的不对称）。
   */
  'agents.aiDraftAction': { zh: 'AI 生成…', en: 'Generate with AI' },
  'agents.settingsButton': { zh: '设置', en: 'Settings' },
  'agents.settingsTitle': {
    zh: '平台的设置：第一句话模版等——改一次，对所有智能体生效',
    en: 'Platform settings: the first-message template and more — change once, applies to every agent',
  },
  'agents.envIssuesTitle': { zh: '环境问题', en: 'Environment issues' },
  'agents.emptyTitle': { zh: '还没有智能体', en: 'No agents yet' },
  /**
   * ★★ D428（使用者："『一些解释的话 我想去掉』"）：这条空态原来在教人**建一个审核者**
   *   、把两者放进**同一个智能体组** —— 那套"执行 / 审核 / 组"2026-11 已整条退场
   *   （D122–D129）。空态是新人第一屏，说已经不存在的功能不只是话多，是**说错**。
   *   现在只讲现在成立的事：先有人，再建任务；要多人分工就用编排。
   */
  'agents.emptyHint': {
    zh: '先建一个执行者（claude / codex），再回来建任务；要多人分工就用编排。',
    en: 'Create an executor first (claude / codex), then come back and create a task; for multi-agent work, use a workflow.',
  },
  /*
   * ⚠️ 2026-11（S4）：`agents.reviewsOthers`（行内"它审别人"那一句）随角色退场删。
   */
  'agents.defaultBadge': { zh: '默认', en: 'Default' },
  'agents.noInstructions': { zh: '（没有指令）', en: '(No instructions)' },
  'agents.skillCount': { zh: ' · {count} 个技能 · ', en: ' · {count} skill(s) · ' },
  'agents.setDefaultTitle': {
    zh: '设为默认：新建任务默认交给它（原来那个会自动换成它）',
    en: 'Make default: new tasks go to it by default (the previous one switches over)',
  },
  'agents.setDefault': { zh: '设为默认', en: 'Make default' },
  /**
   * 栏头带（D62）：与任务页列表模式同款的「计数 + 搜索」栏头——三页同一条
   * 栏头带，统一才看得见（D61 那版智能体没有栏头，肉眼上三页不像同一套）。
   * 计数数的是**当前显示**的条数（过滤之后），不是全部。
   */
  'agents.listCount': { zh: '共 {count} 个', en: '{count} agent(s)' },
  'agents.search': { zh: '搜索名称或指令…', en: 'Search name or instructions…' },
  'agents.emptyFiltered': { zh: '没有匹配的智能体', en: 'No matching agents' },
  'agents.emptyFilteredHint': {
    zh: '换个关键词，或清空搜索框。',
    en: 'Try another keyword, or clear the search box.',
  },
  /** ★ 2026-11（D159）：「设为默认」成功之后的反馈（它从行内搬进栏头，反馈跟着来这儿）。 */
  /** ★ 2026-11（D160）：**复制**——替掉了「恢复成默认值」与「改为普通智能体」两颗按钮。 */
  'agents.copy': { zh: '复制', en: 'Duplicate' },
  'agents.copyTitle': {
    zh: '复制成一份自建智能体：填进新建表单（指令 / CLI / 技能 / 入口都带过来），点「创建」才保存——想反悔点取消即可',
    en: 'Duplicate into a new draft: instructions, CLI, skills and entry points are filled in; nothing is saved until you press “Create”.',
  },
  'agents.setDefaultDone': { zh: '新建任务默认交给「{name}」', en: 'New tasks now default to “{name}”' },
  /** ★ 2026-11（D156）：窄屏详情栏头那颗「← 返回列表」（`.back-to-list`，宽屏自动隐藏）。 */
  'agents.backToList': { zh: '← 返回列表', en: '← Back to list' },
  'agents.pickOneTitle': { zh: '从左边选一个智能体', en: 'Pick an agent on the left' },
  'agents.pickOneHint': {
    zh: '点左边的条目看它的指令、挂的技能，以及它用哪个 CLI 跑。',
    en: 'Click a row on the left to see its instructions, the skills attached, and which CLI it runs on.',
  },
  /**
   * 空态第二段：**从取名那一刻起就在右栏空态里**（2026-09 从 `agents.listHint*`
   * 搬过来并改名）。`<strong>` 只给两个角色名——整段都在强调等于没强调。
   */
  'agents.pickOneRoleBefore': {
    zh: '每个智能体独立配置指令、技能子集与入口：',
    en: 'Each agent configures its own instructions, skill subset and entries: ',
  },
  'agents.pickOneRoleExecutor': { zh: '执行者', en: 'executors' },
  'agents.pickOneRoleMid': {
    zh: '接到任务动手干活；',
    en: ' take on tasks and do the work; ',
  },
  /*
   * ⚠️ D428：这里原来还有 `pickOneRoleReviewer`（"审核者"）与半句"按它自己那份判断依据给
   *   判决——所以换一个审核智能体就等于换一套判断依据"——**执行/审核角色 2026-11 已退场**
   *   （D122–D129），这一屏却还在教人建一个不存在的角色。现在空态只讲现在成立的事。
   */
  'agents.pickOneRoleAfter': {
    zh: '换一个执行者，就等于换一套判断依据。',
    en: ' swap one executor for another and you swap the whole set of criteria.',
  },

  /**
   * ── Agents.svelte：本机 CLI 概览 ──
   *
   * ⚠️ 这一段**只说人话**（2026-09 改写）。原来它把描述表的内部取值直接摆在界面上：
   *    `provisional` / `verified` / `undeclared` / `stateful`、需求编号 FR-CLI-07，
   *    以及一条只有开发者才会执行的 `pnpm run daemon --verify-runtime all`。
   *    那些词对读界面的人没有任何意义——"这句话是给谁看的"是界面文案唯一的判据。
   *    机器取值留给 `--verify-runtime` 那份输出（那份是给开发者的）。
   *
   * ★ 2026-10 再简化：卡片只显示「CLI 名 + 版本号」（如 `claude 2.0.14`），
   *   核对徽标、会话、版本支持判定全部去掉（使用者点名"其他都不需要"）。
   *   那些判定仍然活在 `--verify-runtime` 的输出里，一条没丢。
   */
  // 2026-11（使用者点名去掉）：智能体页底部「本机 CLI」概览整块删除——CLI 名 +
  //   版本号列表搬去了「关于」页（运行环境区）。词条跟着删，不留死键。

  // ── 新建态与编辑态共用的文案（D249 合并后同一组件）──
  /**
   * ⚠️ 这里**原有一个 `agents.headIntro`**（`这里配置每个智能体：它的指令、行动权限，
   *    以及由谁来审它。` / `Each agent is configured here: …`）——2026-10（D63）按
   *    使用者要求整条删了：那句是在复述下面每一条卡片已经在说的话，而顶栏页名 +
   *    栏头带已经把"这一页是什么"说清了。删掉的时候连探针那条 `common.pageIntros`
   *    一起改（它原来钉着"智能体页必须有导语"，改成钉"没有"——见 probe.html）。
   *    ★ D222：**技能页那条导语也删了**（使用者要求，且它讲的是已退场的
   *    「审核者 / 智能体组 / 行动」）。
   *    ★ D223：**设置页与关于页那两条也删了**（使用者："还有些页面也是第一行写些
   *    描述，不符合当前规格"）——到这儿全站**一处页头说明都不剩**，`.view-intro`
   *    与 `--measure` 一并从 app.css 退场。规矩统一成一句：顶栏页名 + 页里第一个
   *    面板头 / 卡片头已经把"这一页是什么"说清了，不再另写一段解释。
   */
  'agents.newTitle': { zh: '新建智能体', en: 'New agent' },
  /** 提交按钮置灰时的 `title`。 */
  'agents.namePlaceholder': { zh: '例如：安全审核员', en: 'e.g. Security reviewer' },
  /*
   * ⚠️ 2026-11（S4，D127）：`agents.roleFieldLabel`（"它是做什么的"）、
   *   `agents.roleExecutorHint` / `agents.roleReviewerHint` 与两条件式占位符都随角色退场删。
   */
  'agents.instructionsPlaceholderPlain': {
    zh: '它是谁、怎么干活、按什么标准判断——都写在这里。这段会进它的上下文。',
    en: 'Who it is, how it works, and what it judges by — all here. This goes into its context.',
  },
  /*
   * ⚠️ 2026-11（S4，D127）：这里原来是 `agents.instructionsPlaceholderReviewer`
   *   （"它按什么标准判断……"）——只有选了「审核」角色才显示。**角色退场** ⇒
   *   两种形态合成一条 `agents.instructionsPlaceholderPlain`（见上）。
   */

  /**
   * ⚠️ 2026-09：这里原来写的是"这一段会填进第一句话模版的 `{{instructions}}`"。
   *    那个变量已经退役了——「指令」现在是**身份那一整块**，由平台放在固定
   *    位置**每轮都发**，模版里既没有它、写它也会被拒。提示必须跟着改，否则
   *    使用者会去模版里找一个已经不存在的变量。
   *
   * ⚠️ 2026-09 二次改写：上一版是"这一段就是投递时的 ② 身份——平台每一轮都发
   *    （不再由模版插值）"。`② 身份` 与"模版插值"是**我们自己拼装投递文本时的
   *    说法**，读界面的人既看不到 ② 也没写过模版。改成说清"它会跟着每一轮一起
   *    发出去、不用你另外去哪配"。
   */
  /**
   * ★ 分批第 254 批（使用者："文字解释太多，不需要写那么细致"）：
   *   这三句原来拼成一句两行的说明（"这一段就是它的「指令」：平台每派一次活都会带上它
   *   （不用你在别处再配一遍）。留空也行……但审核者留空就拿不到审核任务。"）。
   *   现在压成一行，**细节进 `title`**（要查的人悬停就有，不用查的人不占版面）。
   */
  'agents.noSkillsOption': { zh: '（还没有技能）', en: '(No skills yet)' },
  /**
   * ★ D426（使用者："智能体选择到这 3 个目录的 skill 后，自动复制到 .agentdeck 目录中，
   *   这样可以防止被删除"）：勾选的是**本机目录里还没进库的那一条**，保存时才收编。
   *
   * 这句只说**失败为什么失败**（哪条、哪个目录、服务端那句话）——不解释"什么叫收编"，
   * 那属于界面这块区域的常驻说明，而这一格按纪律不该多说话。
   */
  /** 那几个目录读不了——这一格会看起来"库里就这些"，所以要说一句（不是灰字）。 */
  'agents.localSkillScanFailed': {
    zh: '读不到本机技能目录：{error}（这一格这次只列库里已有的技能）',
    en: 'Could not read the local tool skill folders: {error} (this cell only lists library skills this time)',
  },
  'agents.localSkillCopyFailed': {
    zh: '「{name}」没能收编进技能库（{dir}）：{reason}，这张表单没有保存。',
    en: '“{name}” could not be copied into the skill library ({dir}): {reason} — this form was not saved.',
  },
  /*
   * ⚠️ D428（使用者："『一些解释的话 我想去掉』"，并举了这一句当例子）：这里原来有一条
   *   `executorSkillsHint`（"挂上就会随它一起送过去——技能是干活时的参考与支持文件。"）
   *   挂在技能框底部。它解释的是**技能是什么**，而这一格问的是**选哪几条**——框里就是
   *   技能名与说明，看一眼就知道；再说一遍等于把界面当说明书。**整条删掉**：
   *   输入框/表格本身已经把事情说清，格子底下不需要常驻说明。
   */
  /*
   * ★ 2026-11（D146）：**入口**（接入点）。使用者原话：「我新建智能体，怎么没看到选项呢」
   *   ——`chat` / `task` / `workflow` 这三个名字以前只活在服务端判据里。
   *
   * ⚠️ 字要短：新建表单每多一行字，「创建」按钮就可能被挤出视口（探针
   *    `template.footVisible` 量得到）。所以这里只有三个入口名，没有第二句解释。
   */
  /**
   * ★ 2026-11（D165）：**下拉里给平台成员补的标识**。
   *
   * 记录上的名字不再带后缀（D161 去掉的），但下拉/抬头里要能一眼分出"这是平台的"——
   * 使用者原话："显示名称，如果是内置智能体，后面括号增加『（内置）』的标识"。
   */
  'agents.builtinNameSuffix': { zh: '（内置）', en: ' (built-in)' },
  'agents.entriesLabel': { zh: '入口', en: 'Entry points' },
  /*
   * ★ 2026-11（D147）：顶栏那颗**置灰**的「新建平台成员」。
   *   使用者 D145 拍板：「相关入口**显示但置灰**」——位置要摆出来（保证界面一致），
   *   但要说明为什么造不了，否则它看起来就像坏了。
   */
  /*
   * ★ 2026-11（D150）：**「改为普通智能体」**（detach）。
   *   它是"我只想改一下它的口吻"的正规出口：平台成员只读，改不了就只能自己造一条。
   *   确认框里那句 `detachBody` 说的是**结果**（变成你的 + 平台重新出厂一条），
   *   下面 `detachRef*` 那几条是**影响面**（有几条对话/编排与它有关），按事实列、为 0 不列。
   */
  'agents.newPlatformMember': { zh: '新建平台成员', en: 'New platform member' },
  'agents.newPlatformMemberTitle': {
    zh: '平台成员由平台出厂播种（起草 / 整理记忆 / 生成智能体 / 生成编排各一条），不能在这里新建。用「新建智能体」造出来的是你自己的智能体。',
    en: 'Platform members are seeded by the platform (drafter / memory tidy / agent maker / workflow maker). Use “New agent” to create your own.',
  },
  /*
   * ★ 2026-11（D147）：**半内置**（`builtin: true` 但认不出是哪一条）的标记。
   *   它按使用者自己的智能体处理（能改能删），所以要标出来——否则人看到一条带内置
   *   记号、却不属于任何岗位的智能体，只会以为界面坏了。
   */
  'agents.halfBuiltinBadge': { zh: '配置损坏', en: 'Broken config' },
  'agents.halfBuiltinTitle': {
    zh: '这条记录带着「平台内置」标记，但认不出是哪一条平台成员（多半是手改过数据或老版本写坏的）。它按你自己的智能体处理：可以改，也可以删。',
    en: 'This record is flagged as platform-builtin but matches no known platform member. Treat it as your own agent: editable and deletable.',
  },
  'agents.entryChat': { zh: '对话', en: 'Chat' },
  /*
   * ★ 2026-11（D153）：**平台动作**接入点的名字（`action:<id>`）。
   *
   * 这几个名字以前只活在服务端判据里，界面上一个字都没有。文案按"人按哪一下"起名
   * （与动作注册表的 `startFrom` 说同一件事），而不是按内部 id 直译——`action:memory-tidy`
   * 那个原始值挂在 `title` 里，要查机器名时鼠标一停就有。
   */
  'agents.entriesActionsLabel': { zh: '平台动作', en: 'Platform actions' },
  // ⚠️ D333：原来还有一条 `agents.actionSkillDraft`（「起草技能」——沉淀起草那条动作的徽标名），
  //   随 `skill-draft` 动作退场一起删。
  'agents.actionMemoryTidy': { zh: '整理记忆', en: 'Tidy memory' },
  'agents.actionAgentCommit': { zh: '确认生成智能体', en: 'Confirm new agent' },
  'agents.actionWorkflowCommit': { zh: '确认采纳编排', en: 'Confirm workflow' },
  'agents.entryTask': { zh: '任务', en: 'Tasks' },
  'agents.entryWorkflow': { zh: '编排', en: 'Workflows' },
  /** 一个都不勾时的提示（这是**拒绝**的理由，不是说明文字——所以它跟着校验走）。 */
  'agents.entriesEmpty': {
    zh: '至少要留一个入口。',
    en: 'Keep at least one entry point.',
    /* ★ D428：后半句"一个都没有的智能体，哪个入口都叫不动它"是解释，删掉。 */
  },
  'agents.runtimeFieldLabel': { zh: '用哪个 CLI', en: 'Which CLI' },
  'agents.runtimeUnverified': {
    zh: '（没核对过）',
    en: ' (not checked)',
  },
  /**
   * ★ D530：这个智能体自带的 subagent 定义在**当前选的 CLI** 上用不上（格式不匹配）。
   * 措辞要点：说清"哪一个 runtime 用不上 + 带了几条定义"，并且点破"它可能是为另一种
   * CLI 设计的"——不然使用者会以为"定义在，功能就在"。
   */
  'agents.subagentRuntimeMismatch': {
    zh: '自带的 {n} 个 subagent 定义在 {runtimeKey} 上用不上（格式不匹配）——它可能是为另一种 CLI 设计的',
    en: '{n} bundled subagent definition(s) are not usable on {runtimeKey} (format mismatch) — this agent may be built for another CLI',
  },
  'agents.created': { zh: '智能体已创建', en: 'Agent created' },

  /**
   * ⚠️ 这里原来有一组 `ReviewStandardEditor.svelte` 的词条（"已写 / 没有标准 /
   *    它按这份标准判断产出…"）。那个组件先是被删成一个只读提示、2026-09 又整段
   *    删掉（判断依据并进「指令」，使用者要求「移除审核智能体的『审核标准』」），
   *    所以这组词**一个字都不该再留着**——留着只会让下一个人以为还有一个标准框
   *    要找。
   */
  /**
   * 2026-09：「标准」并进「指令」，不再单独设置（使用者原话：「审核 Agent 的标准也
   * 放 ② 里面，不用单独设置」；后来又一句：「移除审核智能体的『审核标准』」）。
   *
   * ★ 两个地方用它的**两句话**（各自说各自那件事，不合并）：
   *   · **新建表单**用这一条：告诉使用者"没有标准框可填，依据写在上面那条里"；
   *   · **详情页（老数据）**用 `standardLegacyNotice` + `standardBodySummary` +
   *     `standardFoldInEditHint`：那份老的正文还带着，它会被一起投递，并给一键并进来。
   */
  /*
   * ⚠️ 2026-11（S4，D127）：`agents.standardMergedHint`（"判断依据写在上面那条「指令」里"）
   *   原来只在**审核角色**的详情表单里出现。角色退场 ⇒ 新建表单里没有那一格；
   *   老数据的 `reviewStandard` 仍在详情页单独显示、可一键搬进「指令」。
   */
  /*
   * ⚠️ 2026-11（S6）：这里原来有两条**老形态提示**——`standardLegacyNoticeFromSkill`
   *   （"判断依据还来自挂载的技能…下面那颗按钮"）与它内联那一半的兄弟词条。
   *   审核标准、迁移（把挂载的正文并进「指令」）与那颗按钮都随 D125/D126 退场之后，
   *   这两条**全仓库没有任何渲染点**（i18n 的死词条检查一直在红着这两条）。
   *   探针那边原本还留着两条"事实（当前是个真缺口）"的记录，S6 一并删掉——
   *   "缺口"是相对一个已经不存在的界面说的，留着只会让下一个人去找那颗按钮。
   */

  // ── 行动权限（2026-10 起**只属于智能体组**）──
  //
  // ⚠️ 用它的地方变了：以前是 `AgentDetail.svelte` 的「行动权限」段（勾选栏就在
  //    那儿）与 `NewAgentForm.svelte`，现在**只剩智能体组页**（`Groups.svelte` 的
  //    ③ 行动，勾选栏组件 `ActionPicker.svelte`）。智能体页那两处只留一句指路
  //    （`agents.actionsMovedToGroup`）——动作属于"这条链"，不属于某个人：同一个
  //    审核者在不同组里本来就该配不同的权限。
  //
  // 已装工具的那一半词条在 `tools.ts`（`tools.stdTools*`）——那一块的区域前缀
  // 没跟着改，理由写在那边。
  // ⚠️ 2026-11（D123）：这里原来是「行动权限」那一组词条（`agents.sectionActions`、
  //   `agents.actionsMovedToGroup`、调试/未解析/没有工具包这几段）——组页的 ③ 行动
  //   与 `ActionPicker` 一起删了，界面里再没有地方显示或配置动作。

  // ── 编辑态（含只读/记忆/独有技能）──
  'agents.saved': { zh: '已保存', en: 'Saved' },
  // ★ 2026-11：编辑页底部新增「删除」（保存 / 删除 / 取消，与组页同款）。
  //   历史 run 不删（那是执行时的快照）；被智能体组引用 / 是默认智能体时，
  //   服务端会 400 并说明下一步，这里原样展示。
  // ★ 2026-10：内置智能体。它删不掉、挂不上 skill、只能「恢复成默认值」，
  //   所以这三条文案要**解释那个"缺失"**——不然使用者只会看到"这里没有删除按钮"。
  //
  // ⚠️ 分批第 70 批：文案里不再写"沉淀这条链的**起草者**"。内置现在有**两条**
  //    （起草者 + skill 审核者），而这个徽标对**任意** `builtin` 都显示
  //    （`AgentDetail.svelte` 的 `{#if agent.builtin}`）——审核者那一页也在说
  //    "（沉淀这条链的起草者）"，是事实错误，使用者会照着它去改错的那条。
  //    所以这里只说**两条都成立**的话；具体是哪一条由「角色」那一栏说。
  /**
   * ★ 分批第 275 批：徽标**只留两个字**，整句进 `title`。
   *   原来这里是「平台内置：删不掉，只能「恢复成默认值」」——一整句解释被塞进徽标的位置。
   *   它写于 2026-10（那时这一页真的没有删除按钮、也没有技能那一格），现在栏头就有
   *   「恢复成默认值」与「关闭」，"只能"已经不成立；而只读的原因是"平台维护"。
   */
  'agents.builtinBadge': { zh: '平台内置', en: 'Built-in' },
  'agents.builtinBadgeTitle': {
    zh: '平台内置：名字 / 指令 / CLI / 技能 / 记忆都由平台维护，整份只读。改不了也不该改——要回到平台默认用「恢复成默认值」。',
    en: 'Built-in: name, instructions, CLI, skills and memory are all maintained by the platform, so the whole agent is read-only. Use "Restore default" to go back.',
  },
  /**
   * ★ 分批第 192 批：已下线的内置审核者（`role: 'skill-reviewer'`）。
   *
   * 它随沉淀线的评审一起下线（第 137 批），平台上没有任何链路调用它。徽标必须**说实话**
   * ——原来套用上面那句"删不掉、只能恢复默认"，而它既没有默认值可恢复（409）、现在也
   * 删得掉，一句都不成立。
   */
  'agents.retiredReviewerBadge': { zh: '已下线', en: 'Retired' },
  'agents.retiredReviewerBadgeTitle': {
    zh: '已下线的内置审核者：沉淀线不再评审，没有任何链路用它——可以直接删掉',
    en: 'Retired built-in auditor: crystallization no longer reviews, nothing uses it — safe to delete',
  },
  /**
   * ★ 分批第 207 批：起草者这一格现在**真的挂**着「沉淀用技能」（`Agent.skillIds`），
   * 而内置 agent 只读 ⇒ 挂载由平台维护（装/卸技能、启动时对齐）。三句话要说清这三件事。
   */
  /*
   * ⚠️ ★ D280：`skillInstallNow` / `skillInstallDone` / `skillInstallFailed` 三条删掉了——
   *   智能体页那一格不再有「一键安装」（随包那两份由启动对账自动装好并挂上；唯一的装回入口
   *   在「沉淀设置」，而且只在人主动卸过之后才出现）。三条文案留着就是没有调用方的死键。
   */
  /**
   * ★ 分批第 271 批（使用者："感觉显示上就叫 default 好一点"）：下拉里那条**就叫 `default`**。
   *
   * 为什么之前叫「跟随全局默认」：怕使用者把它当成一个叫 default 的**具体 runtime**。
   * 但代价是两个词指的是同一个东西、界面上却各叫各的（连同"CLI：跟随全局默认"那一行），
   * 而且代码/接口/文档里到处都写 `default`——界面上的名字与它们对不上，查起来更绕。
   * 现在统一显示 `default`；**含义**放进 `title`（悬停可见），既不丢解释也不再有两个名字。
   */
  'agents.runtimeFollowDefault': { zh: 'default', en: 'default' },
  /*
   * ⚠️ D428：这里原来还有一条 `runtimeFollowDefaultHint`（"default = 跟随全局默认（agent
   *   没指定 → 全局设定 → 启动时侦测到的那个）"），用作下拉项与标题的 `title`。
   *   那条是**解释**（三级解析链是平台实现细节，人只需要知道"选 default 就跟着全局走"），
   *   而且它只在悬停时才出现——删掉之后 `default` 这个名字本身已经够用。
   */
  'agents.deleteButton': { zh: '删除', en: 'Delete' },
  'agents.confirmDeleteTitle': { zh: '删除智能体', en: 'Delete agent' },
  'agents.confirmDeleteBody': {
    zh: '确定删除「{name}」？历史任务记录会保留（它们带的是执行时的快照），只是它不再出现在智能体列表里。',
    en: 'Delete "{name}"? Past task records keep their snapshot; it will just leave the agent list.',
  },
  'agents.confirmDelete': { zh: '删除', en: 'Delete' },
  // ⚠️ 2026-10：`sectionBehavior` / `sectionSkills` / `sectionRuntime` 三个小节
  //   标题随「详情改成一张卡片」一起删了——字段区现在是 `cell-label`（名字/CLI/
  //   指令/技能）直接当标签，不再有小节。`sectionActions` 保留（还是 `cell-label`）。
  /**
   * ★ 2026-09：这里曾经有一条与新建表单"只有一字之差"的重复提示（各写各的键）。
   *   现在两处用的是**同一句**话（`agents.instructionsHint`）——同一个字段在两处说同一件事，
   *   没有理由两套话。★ 第 254 批把原来那句两行的说明压成一行，细节进 `title`。
   */
  /**
   * 技能那一段的标题（2026-09）。它原来是和「审核标准」挤在同一段里的
   * （那段叫「用什么标准」）——标准并进「指令」、那一段被删掉之后，
   * 这一段只剩它自己的事：**这个 agent 干活时能翻哪些资料包**。
   */
  /**
   * ⚠️ 这里原来还有一对 `legacySkillBefore` / `legacySkillAfter`（「当前它仍然沿用
   *    挂载的 skill「X」当标准…用上面那一栏写上自己的标准即可取而代之」）——
   *    那句话指的是一个**已经不存在的输入框**，而"正文来自挂载 skill"这种形态现在
   *    由 `standardLegacyNoticeFromSkill` + 那颗「并进」按钮说清。两条词一起删掉。
   */
  /**
   * ⚠️ 这条提示同时要说明**动作权限**的出处（D40 收口）：
   *    老数据里动作也写在 skill 上，所以那种 agent 的「行动权限」是空的、
   *    而它实际能动的动作仍然来自 skill。不说清的话，使用者会看到
   *    "行动权限一个都没勾"却能触发动作，进而以为界面坏了。
   */
  'agents.exclusiveSkillsEdit': { zh: '编辑', en: 'Edit' },
  'agents.exclusiveSkillsDelete': { zh: '删除', en: 'Delete' },
  'agents.exclusiveSkillsDeleted': {
    zh: '已删除独有技能「{name}」',
    en: 'Exclusive skill "{name}" deleted',
  },
  'agents.exclusiveSkillsDeleteFailed': {
    zh: '删除失败：{error}',
    en: 'Delete failed: {error}',
  },
  'agents.exclusiveSkillsDeleteConfirm': {
    zh: '删除独有技能「{name}（{name}）」？它只是这条智能体的文件，不会影响技能库。',
    en: 'Delete exclusive skill "{name} ({name})"? It is only this agent\'s file; the skill library is unaffected.',
  },
  'agents.exclusiveSkillsLoading': { zh: '读取中…', en: 'Loading…' },
  'agents.exclusiveSkillsDeleteTitle': {
    zh: '删除独有技能',
    en: 'Delete exclusive skill',
  },
  /**
   * ⚠️ 选择器里**必须**带上来源目录：同 name 可以有好几条（每个来源目录各一条
   *    ——实测 `~/.claude`、`~/.codex`、`~/.cursor` 里都有 `browser-use`）。
   *    只显示 name 的话会出现三个一模一样的东西，使用者只能靠猜。
   */
  // ★ 分批第 209 批：`skillFromDir`（「（来自 {dir}）」）删了——那句话从技能选项上撤掉，
  //   来源目录改为悬停 `title`（见 `AgentForm` 里那段注释）。
  /** 行动权限为空时的说明（在「行动权限」那一段里，与标准无关）。 */
  /**
   * 顿号：一串 skill name 之间的列表分隔符（老数据那两句提示里用）。
   *
   * ⚠️ 原来这条还管"动作名之间的顿号"，那一列随《动作权限》收口与内置动作的
   *    移除一起没有了——现在这里只服务 skill name。
   */
  /** 上面那句末尾的句号（它排在 `{#each}` 后面，是一个独立的文本节点）。 */
  /**
   * ★★ 编辑态：**保存就会并进来**（服务端 `PATCH` 里做的），所以不用按钮。
   *
   * 使用者的原话：「还留着老的信息…建议我重新编辑保存后 就应该去掉这些旧资讯」——
   * 一条只有点另一个按钮才会消失的提示，等于把清理老数据的责任推给他，而他并没有
   * 做错什么。
   *
   * ⚠️ 这条提示必须**在保存之前**说，否则"保存了之后我的指令怎么多了一段"就是一次
   *    没预告的改动。（顺序也在提示里说清：他写的那段在前，老正文接在后面。）
   */
  'agents.standardFoldInEditHint': {
    zh: '⚠️ 保存时它会并进上面这段（你写的在前、老正文接在后面，一字不变），之后就不再依赖那个老字段了。',
    en: '⚠️ Saving folds it into the field above (your text first, the old body after it, verbatim); after that it no longer depends on the old field.',
  },
  /**
   * ★★ 2026-09：落点是**「指令」**（② 身份那一块），不再是那个撤掉的「标准」字段。
   *    措辞跟着改——按钮上写着"转成内联标准"而标准已经不是一个单独的东西，会让人
   *    去找一个不存在的框。
   */
  // 判据已经是"身份非空"（指令 ＋ 老数据的标准）⇒ 措辞跟着改成「指令」
  // ⚠️ 2026-10（使用者的决定）：`sectionRelations` 一节及其全部词条
  // （`reviewerHintDetail` / `reviewerNotApplicable*` / `reviewsWhoLabel` /
  // `noExecutorsPointing` / `reviewerChosenHint` / `reviewerGoneWithId` /
  // `noReviewerChosen`）、以及运行环境里的 `modelLabel` / `modelPlaceholder` /
  // `cliDefault` / `autoWorkDir` / `workDirHint` 随「由谁来审它」「模型」「默认
  // 工作目录」三个设置一起删了。协议字段原样保留（老数据继续有效）。
  'agents.evidenceNoteFallback': {
    zh: '未对照真实程序（字段名是按公开形状推导的）',
    en: 'Not checked against the real program (field names are derived from the public shape)',
  },
  'agents.taskApiTitle': { zh: '用代码发送任务', en: 'Send tasks from code' },
  'agents.taskApiCallable': { zh: '可调用', en: 'Available' },
  'agents.taskApiDisabledBadge': { zh: '未开启', en: 'Not enabled' },
  'agents.taskApiPlatformBadge': { zh: '不可调用', en: 'Unavailable' },
  'agents.taskApiCallableIntro': {
    zh: '把下面的代码放进脚本，修改 prompt 就能让这个智能体执行一次任务。',
    en: 'Paste this into a script and change the prompt to run one task with this agent.',
  },
  'agents.taskApiDisabledIntro': {
    zh: '在上方入口里勾选「任务」并保存后，就可以从本机脚本触发这个智能体。',
    en: 'Enable “Task” above and save, then this agent can be started from a local script.',
  },
  'agents.taskApiPlatformIntro': {
    zh: '平台内置智能体的入口由平台固定；这条智能体不能接收业务任务。',
    en: 'Platform members have fixed entry points, and this one cannot receive business tasks.',
  },
  'agents.taskApiMetaAgent': { zh: '智能体', en: 'Agent' },
  'agents.taskApiMetaLocal': { zh: '仅本机', en: 'Local only' },
  'agents.taskApiMetaRecord': { zh: '自动建一条 [API] 任务', en: 'Creates one [API] task' },
  'agents.taskApiStatusDone': {
    zh: '已跑完：从返回体的 output 读取结果',
    en: 'Finished: read the result from output',
  },
  'agents.taskApiStatusPoll': {
    zh: '仍在运行：用 runId 或 poll 继续查询，任务不会中断',
    en: 'Still running: query with runId or poll; the task keeps running',
  },
  'agents.taskApiWait': {
    zh: '默认最多等 30 秒。代码里的智能体 ID 已填好；删去 agent 字段则改用工作区默认智能体。',
    en: 'Waits up to 30 seconds by default. This agent ID is already filled in; remove agent to use the workspace default.',
  },
  'agents.taskApiParams': { zh: '查看可选参数', en: 'Optional fields' },
  'agents.taskApiParamWorkDir': {
    zh: '项目目录的绝对路径；不传则自动分配',
    en: 'Absolute project directory; omitted means automatically assigned',
  },
  'agents.taskApiParamWait': {
    zh: '0–120 秒；默认 30，0 表示立即返回',
    en: '0–120 seconds; default 30, and 0 returns immediately',
  },
  'agents.taskApiParamMaxTurns': {
    zh: '1–100，限制智能体最多执行多少轮',
    en: '1–100, limits how many turns the agent may take',
  },
  'agents.taskApiParamKey': {
    zh: '可选请求头，脚本重试时避免重复执行',
    en: 'Optional request header that prevents duplicate runs on retry',
  },
  'agents.taskApiCopy': { zh: '复制', en: 'Copy' },
  'agents.taskApiCopyFailed': {
    zh: '复制失败，请手动选择代码',
    en: 'Copy failed; select the code manually',
  },
  'agents.taskApiSavedNote': {
    zh: '代码示例按已保存的配置生成。',
    en: 'Examples reflect the saved configuration.',
  },
  'agents.taskApiLocalNote': {
    zh: '只能从本机调用；不要把 daemon 暴露到网络后再使用这个接口。',
    en: 'Local calls only. Do not expose the daemon to a network and use this endpoint there.',
  },
  'agents.taskApiDisabledTitle': {
    zh: '这个智能体没有「任务」入口',
    en: 'This agent cannot receive tasks',
  },
  'agents.taskApiDisabledBody': {
    zh: '代码调用使用的是一次性任务能力，所以要先允许它接任务。',
    en: 'Code calls use one-off tasks, so this agent must first be allowed to receive tasks.',
  },
  'agents.taskApiDisabledNote': {
    zh: '勾选后还需要保存配置，代码示例才会出现。',
    en: 'The example appears after you enable it and save the configuration.',
  },
  'agents.taskApiPlatformTitle': {
    zh: '这个智能体不能接收业务任务',
    en: 'This agent cannot receive business tasks',
  },
  'agents.taskApiPlatformBody': {
    zh: '它的入口由平台固定，没有「任务」。要定制调用方式，先复制成自建智能体。',
    en: 'Its entry points are fixed by the platform and do not include Task. Copy it as your own agent to customize calls.',
  },
  'agents.taskApiPlatformNote': {
    zh: '平台内置智能体仍可在它自己的平台流程中使用。',
    en: 'A platform agent can still be used by its own platform workflow.',
  },
  /*
   * ⚠️ 2026-11（S6）：这里原来是 `agents.headlineNoInstructions`（"它审不了任何东西：
   *   没有写「指令」…平台不会把产出交给它审"）。审核 run 退场（D125）之后**没有
   *   "审不了"这回事**，详情页也没有任何一处渲染它（死词条检查红着）。删掉。
   */

  // ── ★ v2：从本地清单装智能体时，同名智能体的确认框 ──
  /**
   * 从本地清单装智能体时撞上本机已有同目录智能体（409 name_taken）：弹这个框
   * 让使用者选「拒绝 / 覆盖」。措辞要点：**覆盖保留记忆**——否则"覆盖"会被
   * 理解成"连我攒的记忆一起没了"，而实际上记忆是本机专属、永远不动。
   */
  'agents.conflictTitle': { zh: '同名智能体已存在', en: 'An agent with this name already exists' },
  'agents.conflictBody': {
    zh: '本机已有「{name}」——它的配置是你在本机调过的。覆盖会用清单包里的内容替换它；记忆会保留（记忆是本机专属，永远不动）。要覆盖吗？',
    en: 'This machine already has "{name}", which you configured locally. Replacing it uses the packaged content, and its memory is kept (memory is machine-local and never touched). Replace it?',
  },
  'agents.conflictOverwrite': { zh: '覆盖', en: 'Replace' },
} as const satisfies TextCatalog
