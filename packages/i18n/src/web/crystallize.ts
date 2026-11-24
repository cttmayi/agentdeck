import type { TextCatalog } from '../text.ts'

/**
 * 聊天/任务沉淀 skill（D80）——`views/Chat.svelte` 与 `views/Tasks.svelte`
 * 的「沉淀技能&智能体」入口 + `components/CrystallizeView.svelte`
 * 全页流程（设计 §4.1.1 界面改版：任务详情式全页 + 步骤条 + 分节渐进展开）。
 *
 * 流程：选目标（新建必填作用描述 / 更新本次加载的）→ 起草 run → 草稿审阅 →
 * 确认入库；有进行中的起草时可「继续」恢复。
 *
 * ⚠️ zh / en 两边都要有，占位符要一致（`i18n.test.ts` 逐条守着）。
 */
export const crystallizeText = {
  /**
   * ★ 分批第 39 批：入口名字改成「沉淀技能&智能体」。
   *
   * 使用者的原话：「改一下名称吧，『沉淀技能&智能体』，之前的名字以为只有 skill」——
   * 分批第 34–38 批加了"优化一条已有智能体的指令"之后，名字还只提 skill，
   * 那条路等于**从名字上就不存在**（他没找到入口）。
   *
   * 口径：这一格同时用于**页面标题**与**对话页那个按钮**，两处必须是同一个名字
   * （同一个功能在两个地方叫两个名字，是这一族缺陷的老来源）。
   */
  // ★ 分批第 191 批：「沉淀成 Agent」删了 ⇒ 标题只说技能（原来写"技能&智能体"会误导）。
  'crystallize.title': { zh: '沉淀技能', en: 'Crystallize a skill' },

  // ── 导航（三轮：沉淀是独立一页，导航列工具之下） ──
  'crystallize.navTitle': { zh: '沉淀', en: 'Crystallize' },
  // 2026-11：侧栏减半，提示语精简——原来是整整两行的长句，现在只点出
  // "把经验变成 skill"这一个动作（沉淀成 Agent 那条已下线）。
  'crystallize.navHint': {
    zh: '经验 → skill',
    en: 'Chat → skill',
  },
  'crystallize.newEntry': { zh: '新建沉淀', en: 'New' },
  'crystallize.pickHint': {
    // ⚠️ 2026-10-21：原文案末尾写着「（设计 §4.3）」——**内部文档编号漏进了界面**。
    //    使用者看到的是一个他无法查证的编号（探针里量到过），那句话本身也已经说清了规则。
    zh: '来源 = 对话或任务；任务要有审核结论或你给的反馈',
    en: 'Source = a conversation or a task; tasks need a review verdict or your feedback',
  },

  // ── 沉淀任务列表（左栏） ──
  'crystallize.listCount': { zh: '{n} 条沉淀', en: '{n} crystallizations' },
  'crystallize.searchPlaceholder': { zh: '搜来源…', en: 'Search sources…' },
  'crystallize.listEmptyTitle': { zh: '还没有沉淀', en: 'No crystallizations yet' },
  'crystallize.listEmptyHint': {
    zh: '在聊天/任务页点「沉淀成 skill」/「优化 skill」，或点右上角「新建沉淀」',
    en: 'Click "Crystallize" in a chat or "Optimize skill" in a task, or use "New" at the top right',
  },
  // ── 沉淀任务的状态（不是起草 run 的状态） ──
  'crystallize.state.drafting': { zh: '起草中', en: 'Drafting' },
  'crystallize.state.review': { zh: '待审阅', en: 'Awaiting review' },
  'crystallize.state.failed': { zh: '起草失败', en: 'Draft failed' },
  'crystallize.state.stopped': { zh: '已停止', en: 'Stopped' },
  /**
   * ★ 分批第 140 批（U4a）：步骤条删掉之后，顶栏状态徽标要能说全四种状态。
   *   `done` = 已入库（那是沉淀真正的完成线，不是 run 跑完）；`asking` = 还在问问题。
   */
  'crystallize.state.done': { zh: '已入库', en: 'Saved' },
  'crystallize.status.asking': { zh: '提问中', en: 'Asking' },
  /**
   * ★ 分批第 141 批（U4b）：**起点变成页面内的第一问**（「新建沉淀」不再弹 Modal）。
   *   选项 = 最近的会话/任务 + 「从空白或材料起」；一条也没有时如实说可以走空白起。
   */
  'crystallize.newStartBlank': { zh: '从空白或材料起', en: 'Start from blank / materials' },
  'crystallize.newStartBlankHint': {
    zh: '没有可沉淀的记录，只有你接下来给的材料',
    en: 'No conversation to distill — only the materials you provide',
  },
  'crystallize.newStartFrom': {
    zh: '从{kind}「{label}」沉淀成技能',
    en: 'Distill a skill from {kind} "{label}"',
  },
  'crystallize.newStartEmpty': {
    zh: '还没有可选的会话或任务——可以直接从空白或材料起。',
    en: 'No conversations or tasks yet — start from blank or materials.',
  },
  'crystallize.discard': { zh: '放弃这条沉淀', en: 'Discard this crystallization' },
  'crystallize.discardConfirm': {
    zh: '放弃「{label}」这条沉淀？草稿会从列表移除，已入库的技能不受影响。',
    en: 'Discard the crystallization of "{label}"? The draft leaves the list; committed skills are untouched.',
  },
  'crystallize.discarded': { zh: '已放弃', en: 'Discarded' },
  'crystallize.sourceUnknown': { zh: '来源未知', en: 'Unknown source' },
  'crystallize.rowNew': { zh: '新建', en: 'New' },
  /**
   * ★ 分批第 38 批：「沉淀成 Agent」的草稿行。只用 id 尾段——列表接口只给 id，
   * 而为了一个名字把整张智能体表带进列表接口（或反过来在列表里 N+1 查）都不划算。
   */
  'crystallize.rowUpdate': { zh: '更新 {name}', en: 'Update {name}' },

  // ── 步骤条 ──
  'crystallize.stepTarget': { zh: '沉淀目标', en: 'Target' },
  // ── 机械体检（分批第 137 批：§12.15「不要评审，只要体检」的界面说法）──
  //  ⚠️ 措辞不许说"审核/通过（审核意义上）"：入库时只能声称"只过了机械体检（N 项）"（§12.15 代价 ③）。
  'crystallize.newVersionHint': { zh: '这条沉淀有了新一版（你正在编辑，没有自动切过去）', en: 'This crystallization has a new version (not switched automatically while you are editing)' },
  'crystallize.newVersionGo': { zh: '切到新版', en: 'Go to the new version' },
  'crystallize.saveDraft': { zh: '保存改动', en: 'Save changes' },
  'crystallize.saveDraftDone': { zh: '已保存到草稿（审核还没看到它）', en: 'Saved (the audit has not seen this yet)' },
  'crystallize.saveDraftHint': {
    zh: '把改动写回草稿目录——审核者读的是磁盘上那一份，不保存它看不到',
    en: 'Write the edits back to the draft directory — the reviewer reads that file',
  },

  // ── 沉淀目标（目标态） ──
  'crystallize.targetNew': { zh: '新建 skill', en: 'New skill' },
  'crystallize.targetUpdate': { zh: '更新本次加载的 skill', en: 'Update a loaded skill' },
  // ★ 分批第 235 批：`crystallize.targetUpdateHint`（长括注"更新目标就是它（提炼的=进化；
  //   安装的=存为你的版本并遮蔽）"）删了——它被塞在一个选项里，跟着名字挤成两行，而两种
  //   来源的区别在下一屏「是哪一份？」里统一说一次就够了（见 `updateChoiceNote`）。
  'crystallize.loadedCount': { zh: '这次加载过 {n} 份技能', en: '{n} skills were loaded for this run' },
  /**
   * ★ 分批第 235 批（使用者："下面有2个选项，说是什么呀"）：「是哪一份？」那一屏**只出现
   *   一次**的说明——「你的」与「安装的」选中之后分别会发生什么。
   *   从前这段是塞进每个选项的括注里，于是每份技能名后面都跟着一长串，谁也读不出来
   *   "这两项到底差在哪"。
   */
  'crystallize.updateChoiceNote': {
    zh: '「你的」= 在它上面继续改，确认后覆盖那一份；「安装的」= 基于它另存为你自己的一版，安装的那份不动。素材都包含这次的过程与它现有的 SKILL.md。',
    en: '"Yours" = keep editing it; on confirm it overwrites that copy. "Installed" = save your own copy from it, leaving the installed one untouched. Both use this run plus the skill’s current SKILL.md as material.',
  },
  // ★ 分批第 133 批：这条标着"可选"，而 intake 里"新建"**必填**（`purposeMissing` 禁用下一步）、
  //   §12.13 也定了"作用描述必答"——UI 自己前后矛盾。改成"必答"，与行为对上。
  'crystallize.purposeLabel': { zh: '作用描述（必答）', en: 'Purpose (required)' },
  'crystallize.purposePlaceholder': {
    zh: '这个 skill 是做什么的？什么时候用？',
    en: 'What does this skill do? When to use it?',
  },
  'crystallize.purposeHint': {
    zh: '留空则由 skill 从素材推断——审阅时会把推断出的 description 摆在最上面，你一眼就能否定',
    en: 'Leave empty and the skill infers it from the material — the inferred description is shown at the top of the review for you to reject',
  },
  'crystallize.badgeMine': { zh: '你的', en: 'yours' },
  'crystallize.badgeInstalled': { zh: '安装的', en: 'installed' },
  'crystallize.updateIsEvolve': {
    zh: '选中 = 进化：素材 = 本次对话/任务 + 它的现有 SKILL.md，确认后覆盖',
    en: 'Select = evolve: material = this conversation/task + its current SKILL.md, overwrite on confirm',
  },
  'crystallize.updateIsShadow': {
    zh: '选中 = 基于安装版创建你的版本（遮蔽安装版；安装的不会被改动）',
    en: 'Select = create your version from it (shadows the installed one; the installed skill is untouched)',
  },
  'crystallize.userFeedbackLabel': { zh: '补充反馈（可选）', en: 'Additional feedback (optional)' },
  'crystallize.userFeedbackPlaceholder': {
    zh: '哪里不对 / 该怎么改（任务场景：审核判决会自动带上）',
    en: 'What went wrong / how to fix (task: the review verdict is included automatically)',
  },
  // ★ 分批第 150 批：顶栏「开始提炼」删掉之后 `crystallize.start` 没有引用处了
  //   （开始那一问的按钮文字在 `CrystallizeIntake` 里写着"开始提炼"）。
  //   同一个位置换成本条：说明「确认入库」为什么按不动（体检没过 / 名字空）。
  'crystallize.confirmBlocked': {
    zh: '还不能入库：机械体检没过（右上「产物」栏能逐项看）',
    en: 'Not ready: the mechanical check failed (see the artifact pane for details)',
  },

  // ── 素材摘要（起草前就可见，§4.1.1） ──
  'crystallize.materialSummary': {
    zh: '{turns} 轮 · {tools} 次工具调用',
    en: '{turns} turns · {tools} tool calls',
  },
  // ── 对话里那行"我当时给了它什么"（§12.14：与右栏清单**同一份数据现算**）──
  'crystallize.materialCountOnly': { zh: '{n} 项', en: '{n} items' },
  'crystallize.materialCountTrace': { zh: '轨迹 {n}', en: '{n} trace' },
  'crystallize.materialCountGiven': { zh: '使用者给 {n}', en: '{n} from you' },
  'crystallize.scopeConversation': { zh: '对话', en: 'Conversation' },
  'crystallize.scopeTask': { zh: '任务', en: 'Task' },
  /*
   * ⚠️ 2026-11（D125）：这里原来有 `crystallize.reviewedYes` / `reviewedNo`（沉淀页
   *   "有/无审核判决"那一段）与 `crystallize.taskGated`（门槛不通过的悬停解释）。
   *   审核 run 退场 ⇒ 沉淀门槛没有判据，三条一起删。
   */
  'crystallize.noMaterial': {
    zh: '这个 run 没有可沉淀的内容——无法开始',
    en: 'Nothing to crystallize here — cannot start',
  },


  /**
   * ── 起草这一轮（一句话的人话，不是 run 的抬头）──
   *
   * ★ 分批第 193 批：原来这里是 `crystallize.draftSection`（「起草 run」）+
   *   `crystallize.drafting`（「agent 正从素材里提炼 SKILL.md…」）+ `draftLiveHint`。
   *   使用者："目前沉淀还是显示「起草 run run 01M6… 已完成 完整日志」 更像任务，
   *   不像是对话方式" ⇒ 抬头改成**它自己在说话**：正在写 / 写好了 / 没写成。
   *   三条旧词条一起删（i18n 死词条检测会报，留着就是给下一个人一个假线索）。
   */
  /**
   * 气泡上方那行小字里的"谁在说"（与聊天页 `chat.you` 同一位置）。
   *
   * ⚠️ 为什么不取 agent 的名字：起草者是平台内置、**只读**的那一条（分批第 190 批），
   *    为它多拉一次 `/api/runs/:id` 只为读一个名字不划算；而这里需要的是**角色**
   *    （谁在说），与聊天页那个"你"是同一层的信息。
   *
   * ★ 2026-11（D267）：跟着内置记录改名成「技能生成者」——与编排生成者 / 智能体生成者
   *    按产物同名（它在沉淀这条链里把素材写成一条 skill）。原注释保留如下：
   * ★ 2026-11（使用者："名字'起草者'是不是应该改名为'沉淀起草者'"）：这里跟着改成
   *    「沉淀起草者」——它干的是**沉淀这条链**的起草，光叫"起草者"容易被当成
   *    "随便什么起草"（比如生成者也在起草岗位卡）。与智能体默认名保持一致。
   */
  'crystallize.speakerDrafter': { zh: '技能生成者', en: 'Skill maker' },
  /** 人说的话（与聊天页的 `chat.you` 同一个意思、同一个位置）。 */
  'crystallize.speakerYou': { zh: '你', en: 'You' },
  /**
   * ★ 分批第 194 批：对话里**你那一轮**说的话。
   *
   * 起草一开始，目标屏那串问答就整块消失（`CrystallizeIntake` 只在目标态挂着）⇒ 中间栏
   * 只剩"起草 run 01M6…"，读起来像任务建完就没有前因后果。这条把"你让它做什么"补回来。
   */
  'crystallize.requestNew': { zh: '新建一份技能', en: 'New skill' },
  'crystallize.requestUpdate': { zh: '优化「{skill}」', en: 'Improve "{skill}"' },
  /**
   * ★ 分批第 214 批：上面那两句是**标签**（挂在 `who` 行：`你 · 新建一份技能`），
   *   下面几句是**兜底正文**（任务原文还没读到时那一瞬用它）。从前兜底正文是
   *   「{head}：{作用描述}」，于是刚点开始那一瞬显示成「新建一份技能：优化」——
   *   同一句话说了两遍，而且读起来像被截断。
   */
  'crystallize.requestMaterialsBody': {
    zh: '附 {n} 份材料',
    en: 'with {n} material items',
  },
  'crystallize.requestNoPurpose': {
    zh: '（这次没写作用描述——由它从素材里推断）',
    en: '(no purpose given — it infers one from the material)',
  },
  'crystallize.requestNoFeedback': {
    zh: '（这次没写要改什么——按素材里的问题改）',
    en: '(nothing specified — it fixes what the material shows)',
  },
  'crystallize.draftTurnLive': { zh: '正在把素材写成 skill', en: 'Writing the skill' },
  'crystallize.draftProcessShow': { zh: '它怎么做的', en: 'How it got there' },
  'crystallize.draftProcessHide': { zh: '收起过程', en: 'Hide the process' },
  'crystallize.draftFailed': { zh: '这次没写成', en: 'It did not finish' },
  'crystallize.draftStopped': { zh: '已停止', en: 'Stopped' },
  'crystallize.retryDraft': { zh: '重新起草', en: 'Draft again' },

  // ── 草稿审阅 ──
  // ★ 分批第 194 批：`crystallize.reviewTitle`（「审阅草稿」）删了——它只挂在"起草者拒绝"
  //   那块抽屉分节的抬头（`<h3>`）上，而那块已经改成一条消息（气泡）。
  'crystallize.nameLabel': { zh: '名字', en: 'Name' },
  /**
   * ★ 分批第 196 批：「确认入库」的确认框（使用者："中栏的那个标识也不应该显示，
   * 如果要，可以放在「确认入库」后弹出的对话框中"）。
   */
  'crystallize.commitTitle': { zh: '确认入库？', en: 'Save this skill?' },
  'crystallize.commitNameHint': {
    zh: '它的唯一标识（kebab-case）。同名会问到「是不是要更新那一条」。',
    en: 'Its unique id (kebab-case). A clash asks whether to update the existing one.',
  },
  'crystallize.commitFromFrontmatter': { zh: '来自 SKILL.md 的 frontmatter（只读）', en: 'From the SKILL.md frontmatter (read-only)' },
  'crystallize.commitFrontmatterHint': {
    zh: 'name / description 由草稿的 frontmatter 决定——要改就改右栏那份文件。',
    en: 'name / description come from the draft frontmatter — edit the file in the right pane to change them.',
  },
  'crystallize.commitSummary': {
    zh: '入库会整目录替换：{n} 个文件、约 {kb} KB。',
    en: 'Saving replaces the whole directory: {n} files, about {kb} KB.',
  },
  // ⚠️ 2026-10-21 删掉 `crystallize.previewTitle`：使用者说"不需要「预览」"，
  //    那一段折叠预览连同它的 key 一起删了（留着 key 就是给下一个人一个假线索）。
  // ── 四轮：产出是文件集合（文件树 / 变更集 / 校验 / 兜底形态）──
  'crystallize.changeAdded': { zh: '新增', en: 'added' },
  'crystallize.changeModified': { zh: '修改', en: 'modified' },
  'crystallize.changeDeleted': { zh: '删除', en: 'deleted' },
  'crystallize.noFiles': { zh: '没有产出任何文件', en: 'No files were produced' },
  'crystallize.deletedHint': {
    zh: '这个文件在草稿里没有，入库时会被删掉（更新 = 整目录替换）',
    en: 'This file is missing from the draft and will be deleted on save (update replaces the whole directory)',
  },
  /**
   * ★ 分批第 211 批：这一轮的 `who` 行（说的人 + 这一轮的结果）。
   *
   * 它原来套的是「写好了」——而它其实**没交 skill**，两句话在同一屏里是打架的。
   * 从前这句说「这次没有可沉淀的」（`refusedHead`，靠 `REFUSED.md` 才知道）；现在没有那个
   * 协议文件了，说话只能中性：**没交 skill**。它到底是在问、还是判断不值得做，它自己那句
   * 话说得比这个标签清楚。
   */
  'crystallize.noOutputHead': { zh: '这次没交 skill', en: 'nothing delivered this round' },
  /** ★ 分批第 211 批：没交 skill 时的右栏。它**不列体检问题**——没有可体检的东西。 */
  'crystallize.artifactNoOutputNote': {
    zh: '没有产出可体检：这一轮它只说了话，没有交 skill（说了什么在左边那条消息里）',
    en: 'Nothing to check: it only talked this round and delivered no skill (see the message on the left)',
  },
  /** ★ 分批第 211 批：没交 skill 的那一屏，栏脚输入条说这句话就是"接着说"。 */
  'crystallize.noOutputHint': {
    zh: '接着说就是在回答它（你说的会当成补充材料交给它）——不想做了就「放弃」。',
    en: 'Just say what you mean: your message is passed back as extra material. Give up when you are done with it.',
  },
  // ── 四轮 P1：变更集 diff / 素材分节 / 按意见改一版 ──
  'crystallize.tabContent': { zh: '内容', en: 'Content' },
  'crystallize.tabDiff': { zh: '差异', en: 'Diff' },
  'crystallize.diffVsCurrent': { zh: '对比当前版本', en: 'vs current' },
  'crystallize.diffVsPrevious': { zh: '对比上一版草稿', en: 'vs previous draft' },
  // ★ 分批第 18 批：第三条基线——"原 skill 的变化"（使用者定稿：「skill 差异对比也应该是原 skill 变化」）。
  //   ⚠️ 分批第 196 批：那三条**简称**（`vsOriginalShort` 等）随结论条一起删了——那一行没了，
  //   差异说明现在只出现在「差异」页签里，用全称。
  /**
   * ★ 分批第 196 批：**整条链的差异合计**（原来在中栏结论条上，使用者说那一行没必要）。
   * 它跟着"看差异"这件事走——在「差异」页签的表头里，测 `data-diff-total`。
   */
  'crystallize.diffTotal': { zh: '共 +{added} −{removed}', en: '+{added} −{removed} total' },
  'crystallize.diffVsOriginal': { zh: '对比原 skill', en: 'vs original skill' },
  'crystallize.diffLoading': { zh: '正在算差异…', en: 'Computing diff…' },
  'crystallize.diffUnchanged': { zh: '这个文件相对基线没有变化。', en: 'No change against the baseline.' },
  'crystallize.materialTitle': { zh: '素材', en: 'Material' },
  'crystallize.materialEmpty': { zh: '没有素材文件', en: 'No material files' },
  'crystallize.materialTruncated': { zh: '（过长，已截断）', en: '(truncated)' },
  // 列表行上的"第几版"（分批第 17 批）：一行是一个**任务**，版本数是它的属性。
  // 不带 markdown 记号（界面文案守卫）。
  'crystallize.confirm': { zh: '确认入库', en: 'Save' },
  'crystallize.clashMine': {
    zh: '已有你提炼的同名 skill（{name}）——选「覆盖（进化）」或改名',
    en: 'You already crystallized a skill with this name ({name}) — overwrite (evolve) or rename',
  },
  'crystallize.switchToUpdate': { zh: '改为更新它', en: 'Update it instead' },

  // ── 入库之后 ──
  // ★ 分批第 239 批：`doneTitle` / `doneText` / `viewSkill` / `backToSource` 随"完成屏"一起删了
  //   （使用者定：入库后留在这一屏、可以接着改、持续入库）；`abandon` 随「放弃」按钮一起删。
  'crystallize.doneVersioningOn': { zh: '已提交到 git', en: 'Committed to git' },
  'crystallize.committedNote': {
    zh: '已入库：{name}。还可以接着说「这里不对：…」改它，改完再点「确认入库」——会更新同一份。',
    en: '{name} is saved. Keep going with "not quite: …" and press Save again — it updates the same skill.',
  },

  // ── 任务页「沉淀技能&智能体」按钮的触发前置（Skills 列表也在用下面四个） ──
  /*
   * ⚠️ 2026-11（D125）：`crystallize.taskGated`（"这条任务还没有审核结论或用户反馈，
   *   不能沉淀"）随沉淀门槛一起删。
   */
  'crystallize.optimize': { zh: '沉淀技能', en: 'Crystallize' },
  /*
   * ⚠️ D265：「被你的版本遮蔽」那枚徽标随「来源」列一起删了，`crystallize.shadowed`
   *   这条词条也就没有去处——词条删掉（死词条有判据盯着）。语义本身还在（装的那条
   *   被我的同名版本遮蔽时，注入用的是提炼版），只是界面上暂时不显示，见 D265 的待定项。
   */
  'crystallize.groupMine': { zh: '我提炼的', en: 'Mine' },
  'crystallize.groupInstalled': { zh: '安装的', en: 'Installed' },
  /** D266：这条技能是提炼出来的（名字下面那行小字用；分组标题另有 `groupMine`）。 */
  'crystallize.mineBadge': { zh: '我提炼的', en: 'mine' },

  // ── 产物栏（分批第 92 批：U1 骨架的右栏，常驻、不随对话滚走） ──
  // ★ 分批第 155 批：`crystallize.artifactFiles`（"文件"那一节的标题）删掉了——
  //   右栏里的文件清单就是**编辑器的树**，它自己不需要一个"文件"标题（树紧挨着正文）。
  'crystallize.artifactTitle': { zh: '产物', en: 'Artifact' },
  'crystallize.artifactChecks': { zh: '机械体检', en: 'Checks' },
  // 接口只回“哪些项有问题”（`validation.problems`），没有“检查项总数”——
  // 所以这里不能说“N 过 M 缺”，只能说实话：通过了 / 有几项问题。
  'crystallize.artifactChecksPassed': { zh: '通过', en: 'Passed' },
  'crystallize.artifactChecksProblems': { zh: '{n} 项问题', en: '{n} problems' },
  'crystallize.artifactEmpty': {
    zh: '还没有产物。起草完成后，文件会出现在这里；过程仍留在中间那一栏。',
    en: 'No artifact yet. Files show up here once drafting finishes; the process stays in the middle pane.',
  },
  'crystallize.materialDelete': { zh: '删掉', en: 'Delete' },
  /**
   * ★ 分批第 203 批：上传文件到工作目录（📎 / 拖进那一栏）。两条回执都要说清**落到哪、叫什么**——
   * 重名会被加 `-2`，不点名的话人找不到自己刚传的那份。
   */
  // ★ 分批第 205 批：`uploadDone` 删了——上传成功不留在界面上（树里多一行即回执）。
  'crystallize.uploadFailed': {
    zh: '上传失败：{error}',
    en: 'Upload failed: {error}',
  },
  'crystallize.materialDeleteConfirm': { zh: '确认删掉', en: 'Confirm' },
  // ★ 分批第 205 批：`materialDeleteDone` 删了——删除成功不再出那行回执（树少一行即回执）。
  'crystallize.diffBackToContent': { zh: '返回内容', en: 'Back to content' },
  'crystallize.artifactOpen': { zh: '产物', en: 'Artifact' },
  'crystallize.artifactClose': { zh: '收起', en: 'Collapse' },
  // ★ 分批第 171 批：产物栏宽度可拖（把手在中间栏与右栏之间）
  'crystallize.artifactResize': { zh: '拖动调整产物栏宽度', en: 'Drag to resize the artifact pane' },
  // ── 沉淀用技能（分批第 173 批：注入式，但不预置在仓库里，由使用者自己装）──
  'crystallize.draftSkill': { zh: '沉淀用技能', en: 'Skill for drafting' },
  /*
   * ⚠️ D270：`crystallize.draftSkillInstalled`（"已装好：{name}"）删掉了——那一句是"一条技能"
   *   时代的话：一组技能时它只能说出第一条，剩下的看不见。现在改成一**份一行**
   *   （`draftSkillDone` / `draftSkillMissing`）+ 装完的 note（`settingsInstalled`）。
   */
  /**
   * ★ D280：装好是**启动对账自动做的**（随包 vendor）；这里的"装"只剩两种场合：
   *   使用者主动卸过之后装回、或这一轮自动装没成功（vendor 读不出来）。所以文案从
   *   「一键安装（缺的那几份）」改成两个动作、两句话。
   */
  'crystallize.draftSkillInstall': { zh: '重新安装', en: 'Install again' },
  'crystallize.draftSkillRestore': { zh: '装回', en: 'Restore' },
  'crystallize.draftSkillDeclined': { zh: '已卸掉', en: 'removed' },
  /** ★ D270：一组技能，一份一行——装了 / 还缺 各一句。 */
  'crystallize.draftSkillDone': { zh: '已安装', en: 'installed' },
  'crystallize.draftSkillMissing': { zh: '还缺这一份', en: 'missing' },
  /** ★ D278：技能内容随包 vendor，界面显示"内置"（不再显示 GitHub 地址）。 */
  'crystallize.draftSkillBuiltin': { zh: '内置', en: 'built in' },
  /** 随包的那份 vendor 目录缺了/坏了：如实说，不假装装上了。 */
  'crystallize.settingsVendorMissing': {
    zh: '这些内置技能装不上（随包的那份读不到）：{list}',
    en: 'Could not install these built-in skills (bundled copy missing): {list}',
  },
  // ── 沉淀设置页（分批第 175 批）──
  /**
   * ★ 296 批（使用者："把名字也改一下'沉淀设置'改成'设置'"）：这一页就在沉淀页里，
   *   叫「沉淀设置」等于把父级名字念两遍；三处设置页也终于同名（聊天 / 智能体 / 沉淀
   *   都叫「设置」）。
   */
  'crystallize.settingsEntry': { zh: '设置', en: 'Settings' },
  'crystallize.settingsSubtitle': { zh: '沉淀这条线的配置', en: 'Settings for crystallization' },
  'crystallize.settingsSkill': { zh: '沉淀用技能', en: 'Skill for drafting' },
  /**
   * ★ D278/D279：技能内容**随包 vendor**（不联网）；而且它**不是**开始沉淀的前提——
   *   写法以 `material/skill/` 为准，这两份只是可选参考。
   */
  'crystallize.settingsSkillHint': {
    zh: '装了会在起草时一并注入给起草者当参考；不装也能起草（写法以 material/skill 为准）。内容随平台分发，不联网。',
    en: 'If installed, injected into the drafter as a reference. Drafting works without it (the material/skill docs are the authority). Bundled — no network.',
  },
  /**
   * ★ D280：这一条原来叫 `settingsSkillRequired`（"还没安装…"）。自动装之后，"缺"只剩
   *   两种成因，得分开说：人卸了 / 这一轮没装上（vendor 读不出来）。
   */
  'crystallize.settingsSkillDeclined': {
    zh: '这几份你卸掉了：不装也能起草（写法以 material/skill 为准），装回就再挂上。',
    en: 'You removed these — drafting works without them (the material/skill docs are the authority). Restore to mount them again.',
  },
  'crystallize.settingsSkillMissing': {
    zh: '这一轮没装上（随包内容读不出来）：可以重试；装不上也不影响起草。',
    en: 'Not installed this round (the bundled copy could not be read). Retry if you want; drafting works either way.',
  },
  /** ★ D270：一键安装装的是"缺的那几份"，note 里点名装上了哪些。 */
  'crystallize.settingsInstalled': {
    zh: '装好了：{names}。',
    en: 'Installed: {names}.',
  },
  'crystallize.settingsInstalledAll': {
    zh: '这一组都装好了，没有缺的。',
    en: 'All set — nothing missing.',
  },
  /*
   * ⚠️ D279：曾经想另加一条 `settingsInstalledNote`（"装好了：{names}。起草时会一并注入当参考"），
   *   但界面上 `settingsInstalled` 已经会说"装好了：{names}"——多一条同义词条只会让人纠结用哪条。
   *   所以直接把 `settingsInstalled` 那句里的"现在可以开始沉淀"删掉（门禁撤了，那句话不再成立）。
   */
  // ── GitHub 加速器（分批第 187 批：设置项，改完即时生效，不用重启）──
  'crystallize.settingsProxy': { zh: 'GitHub 加速器', en: 'GitHub accelerator' },
  'crystallize.settingsProxyHint': {
    zh: '装技能时下载走哪个加速器。空 = 直连（默认）。它是第三方：能看也能改转发的内容，所以默认关，且走它时不带你的令牌。国内直连不稳时填 https://gh-proxy.org。',
    en: 'Which accelerator to use when installing. Empty = direct (default). It is a third party: it can see and alter what it forwards, so it is off by default and your token is never sent through it.',
  },
  'crystallize.settingsProxySave': { zh: '保存', en: 'Save' },
  'crystallize.settingsProxyClear': { zh: '改回直连', en: 'Use direct' },
  'crystallize.settingsProxyOn': { zh: '已启用：{url}（下次装技能生效）', en: 'Enabled: {url} (applies to the next install)' },
  'crystallize.settingsProxyOff': { zh: '已改回直连。', en: 'Switched back to direct.' },
  // ★ 分批第 207 批：`settingsSkillRequiredShort` 删了——那句话从右栏栏头撤掉（见该组件注释）。

  /**
   * ── 消息流外壳的栏脚 ──
   *
   * ★ 分批第 196 批：占位文案原来写着「（下一批接上）」——那批早接上了（回答提问 / 「这里不对：…」
   * 改一版 / 「追加材料：…」），一直挂着这句就是**界面上的一句假话**。现在直接说清能干什么。
   */
  'crystallize.chatPlaceholder': {
    zh: '说一句话：答它的问题 /「这里不对：…」/「追加材料：…」',
    en: 'Say something: answer it / "not quite: …" / "add material: …"',
  },

  'crystallize.chatSend': { zh: '发送', en: 'Send' },
  // ★ 分批第 232 批：`crystallize.chatHint` 删了（与 `chat.enterHint` 同一个理由：
  //   输入条下面不再有那行小字）。"不能发"的悬停说明仍在（`chatSendNotReady`）。
  'crystallize.chatSendNotReady': { zh: '先写一句话', en: 'Type something first' },

  // ── 错误 ──
  'crystallize.errTargets': { zh: '读取沉淀信息失败：{error}', en: 'Failed to load crystallize info: {error}' },
  'crystallize.errDraftRejected': { zh: '起草未受理：{error}', en: 'Draft not accepted: {error}' },
  'crystallize.errSave': { zh: '入库失败：{error}', en: 'Save failed: {error}' },
} satisfies TextCatalog
