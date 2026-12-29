import type { TextCatalog } from '../text.ts'

/** 任务清单 / 执行记录 / 判决展示（`views/Tasks.svelte`、`components/RunLog.svelte`）。 */
export const tasksText = {
  'tasks.boardTitle': { zh: '任务看板', en: 'Task board' },
  /**
   * ⚠️ 这里**原有一个 `tasks.listTitle`**（`任务清单` / `Tasks`），2026-09 改版时
   *    删了：它是列表模式下栏头那个标题，与顶栏的页名**一字不差**（顶栏用的是
   *    `shell.navTasks`）——同一页上下两处写同一句话，看起来像渲染错了。
   *    现在列表模式的栏头**整个不存在**（顶栏页名说明"这是哪一页"），看板模式仍有
   *    一个「任务看板」作为分区标题。
   *
   * ⚠️ 同一次还删了 `tasks.listHint`（"点一条看它的执行记录与产出；需要看整体堆在
   *    哪一步时切到看板。"）：按要求去掉。它的内容**并进了右栏空态**
   *    （`tasks.pickOneHint`）——那句话说的正是"没选中任何东西时右边是什么"，
   *    放在空态里比压在清单上面更贴题，而且只在真的需要它的时候出现。
   */
  'tasks.boardHintBefore': { zh: '按', en: 'Columns show ' },
  'tasks.boardHintStrong': { zh: '实际进行到哪一步', en: 'where a task actually got to' },
  'tasks.boardHintAfter': {
    zh: '分列——不是按人工维护的状态字段，而是从执行记录推出来的事实。',
    en: ' — derived from run records, not from a hand-maintained status field.',
  },
  'tasks.modeList': { zh: '列表', en: 'List' },
  'tasks.modeBoard': { zh: '看板', en: 'Board' },
  'tasks.search': { zh: '搜索标题或说明…', en: 'Search title or description…' },
  // ★ 2026-11（使用者立项）：任务列表分组 + 状态筛选（demo v3 拍板）。
  'tasks.viewGroup': { zh: '分组', en: 'Grouped' },
  'tasks.viewFlat': { zh: '平铺', en: 'Flat' },
  'tasks.viewSwitchLabel': { zh: '列表呈现', en: 'List view' },
  'tasks.filterLabel': { zh: '按状态筛选', en: 'Filter by stage' },
  'tasks.filterAll': { zh: '全部', en: 'All' },
  'tasks.manualGroup': { zh: '手动创建', en: 'Manually created' },
  'tasks.groupCount': { zh: '{n} 个任务', en: '{n} tasks' },
  /**
   * ★★ D458：组内二级（超过 3 天的任务）那张卡片的标题。
   * 说清"更早的"和条数就够——为什么切在 3 天这类解释属于设计文档，界面不写。
   */
  'tasks.olderTasks': { zh: '更早的 {n} 个任务（3 天前）', en: '{n} older tasks (before 3 days)' },
  'tasks.emptyFiltered': { zh: '没有匹配的任务', en: 'No matching tasks' },
  'tasks.empty': { zh: '还没有任务', en: 'No tasks yet' },
  // ★ 2026-11：状态筛选出的空态——"还没有任务"在筛选时是假话（任务都在，
  //   只是这一档没有），空态文案分开说；工具条在 top 插槽里常驻，不会锁死。
  'tasks.emptyStage': { zh: '没有「{stage}」的任务', en: 'No tasks in “{stage}”' },
  'tasks.emptyStageHint': {
    zh: '这一档现在没有任务——点「全部」看全部',
    en: 'Nothing in this stage right now — switch back to “All”',
  },
  'tasks.emptyFilteredHint': { zh: '换个关键词试试。', en: 'Try another keyword.' },
  // ⚠️ 2026-10（D58）：新建任务并进这一页之后，"去『新建任务』"这个指路要改成
  //    **指这一页自己的主操作**（顶栏），否则空态会把人指去一个不存在的侧栏项。
  //    ⚠️ 2026-10：原来写的是"右上角"——从 2026-09 起这一页的动作就搬到顶栏、而且是
  //    靠**左**的（与主区内容共一条竖线），所以那句话一直是错的。
  'tasks.emptyHint': { zh: '点顶栏的「新建任务」建一个，它会立刻派给智能体。', en: 'Use “New task” in the top bar — it is dispatched to an agent right away.' },
  /**
   * 离开「新建任务」那一栏时的确认框（D58）。
   *
   * ⚠️ 三条都只说**会发生什么**（写的东西不留），不说"确定吗"——按钮上写的是
   *    动作名（`leaveCreateConfirm` = 「放弃」），与平台上其他确认框同一个口径。
   */
  'tasks.leaveCreateTitle': { zh: '放弃这条还没建的任务？', en: 'Discard this unsaved task?' },
  'tasks.leaveCreateBody': {
    zh: '表单里已经写了内容，切走之后它不会留下——这条任务不会被创建。',
    en: 'The form has content in it. Leaving will not create the task, and what you wrote is not kept.',
  },
  'tasks.leaveCreateConfirm': { zh: '放弃', en: 'Discard' },
  'tasks.columnEmpty': { zh: '（空）', en: '(empty)' },
  /**
   * 列表模式栏头左侧的计数（D61）：搜索框并进栏头右侧之后，左边得有个同伴，
   * 否则栏头就是半空。数的是**当前列表里实际显示的条数**（过滤之后）。
   */
  'tasks.listCount': { zh: '共 {count} 条', en: '{count} tasks' },
  'tasks.backToList': { zh: '← 返回任务清单', en: '← Back to tasks' },
  'tasks.updatedAt': { zh: '更新于 {time}', en: 'Updated {time}' },
  'tasks.descriptionHeading': { zh: '说明', en: 'Description' },
  'tasks.neverRunTitle': { zh: '这个任务还没有执行过', en: 'This task has not run yet' },
  'tasks.neverRunHint': { zh: '在「新建任务」里创建时会自动派发一次。', en: 'Creating it under “New task” dispatches a run automatically.' },
  // ── 智能体工作台（任务页看板模式，能力开关 `issue-workbench`）──
  'tasks.workbenchEyebrow': { zh: '工作台', en: 'Workbench' },
  'tasks.workbenchTitle': { zh: '智能体工作台', en: 'Agent workbench' },
  'tasks.workbenchSubtitle': {
    zh: '先处理等你确认的结果，再看智能体正在做什么。处理完的任务收在下面，不占地方。',
    en: 'Review results that need your decision first, then see what agents are doing. Finished tasks stay below, out of the way.',
  },
  'tasks.workbenchIdle': { zh: '目前没有运行中的任务', en: 'No agents running right now' },
  'tasks.workbenchWorking': { zh: '{n} 个任务正在执行', en: '{n} tasks running' },
  'tasks.workbenchPulseHint': {
    zh: '任务完成后会在这里留下“新结果”',
    en: 'Finished work lands here as a “new result”',
  },
  'tasks.workbenchFilterLabel': { zh: '按状态筛选', en: 'Filter by status' },
  'tasks.workbenchTimeLabel': { zh: '按时间范围筛选', en: 'Filter by time range' },
  'tasks.workbenchSearch': { zh: '搜索任务或智能体', en: 'Search tasks or agents' },
  'tasks.workbenchEmptyHint': { zh: '换个筛选条件或搜索词试试。', en: 'Try another filter or search term.' },
  'tasks.workbenchGroupAttention': { zh: '需要你处理', en: 'Needs your attention' },
  'tasks.workbenchGroupActive': { zh: '进行中', en: 'In progress' },
  'tasks.workbenchGroupCompleted': { zh: '已完成', en: 'Completed' },
  'tasks.workbenchGroupSummaryUnread': { zh: '{n} 条新结果', en: '{n} new results' },
  'tasks.workbenchGroupSummaryReview': { zh: '{n} 条待确认', en: '{n} to confirm' },
  'tasks.workbenchGroupSummaryFailed': { zh: '{n} 条失败', en: '{n} failed' },
  'tasks.workbenchGroupSummaryRunning': { zh: '{n} 个正在工作', en: '{n} working' },
  'tasks.workbenchGroupSummaryQueued': { zh: '{n} 个排队中', en: '{n} queued' },
  'tasks.workbenchGroupDoneSummary': { zh: '已确认完成', en: 'Confirmed complete' },
  'tasks.workbenchGroupSummaryAbandoned': { zh: '{n} 条已放弃', en: '{n} dropped' },
  'tasks.workbenchOlderHidden': {
    zh: '当前范围外还有 {n} 项，可选择“全部时间”查看',
    en: '{n} more outside this range. Choose “All time” to see them.',
  },
  'tasks.workbenchExpand': { zh: '展开', en: 'Expand' },
  'tasks.workbenchSourceManual': { zh: '手动创建', en: 'Manual' },
  'tasks.workbenchStatusUnread': { zh: '新结果', en: 'New result' },
  'tasks.workbenchStatusReview': { zh: '待你确认', en: 'Needs confirmation' },
  'tasks.workbenchStatusRunning': { zh: '正在工作', en: 'Working' },
  'tasks.workbenchStatusDone': { zh: '已完成', en: 'Completed' },
  'tasks.workbenchStatusAbandoned': { zh: '已放弃', en: 'Dropped' },
  'tasks.workbenchPreviewUnread': { zh: '有新结果，点开查看', en: 'New result ready. Open to view.' },
  'tasks.workbenchPreviewReview': {
    zh: '结果已查看，等你确认完成',
    en: 'Result viewed. Confirm when ready.',
  },
  'tasks.workbenchPreviewRunning': {
    zh: '智能体正在处理，结果会留在这里',
    en: 'The agent is working. The result will appear here.',
  },
  'tasks.workbenchPreviewWaiting': { zh: '正在等待执行', en: 'Waiting to run' },
  'tasks.workbenchPreviewDone': { zh: '已确认完成', en: 'Confirmed complete' },
  'tasks.workbenchPreviewAbandoned': { zh: '已放弃，可随时恢复', en: 'Dropped. You can recover it at any time.' },
  'tasks.workbenchFilterRunning': { zh: '正在工作', en: 'Working' },
  'tasks.workbenchFilterUnread': { zh: '待查看', en: 'New' },
  'tasks.workbenchFilterReview': { zh: '待确认', en: 'To confirm' },
  'tasks.workbenchFilterFailed': { zh: '需要处理', en: 'Needs attention' },
  'tasks.workbenchFilterDone': { zh: '已完成', en: 'Completed' },
  'tasks.workbenchTimeToday': { zh: '今天', en: 'Today' },
  'tasks.workbenchTime7d': { zh: '近 7 天', en: 'Last 7 days' },
  'tasks.workbenchTimeAll': { zh: '全部时间', en: 'All time' },
  'tasks.workbenchBack': { zh: '← 工作台', en: '← Workbench' },
  'tasks.workbenchNeverRun': { zh: '还没有执行过', en: 'Not run yet' },
  'tasks.workbenchTurns': { zh: '{n} 轮执行', en: '{n} runs' },
  'tasks.workbenchComplete': { zh: '完成', en: 'Complete' },
  'tasks.workbenchCompleted': { zh: '已完成', en: 'Done' },
  'tasks.workbenchConfirming': { zh: '正在确认…', en: 'Confirming…' },
  'tasks.workbenchCompleteReady': { zh: '确认这条任务已经完成', en: 'Confirm this task is complete' },
  'tasks.workbenchCompleteUnavailable': {
    zh: '需要智能体执行完成后才能确认',
    en: 'Available after the agent finishes the run',
  },
  'tasks.workbenchNextUnavailable': {
    zh: '当前没有下一项需要你处理',
    en: 'There is no next task waiting for you',
  },
  'tasks.workbenchCompleteNext': { zh: '完成并打开下一项', en: 'Complete and open next' },
  'tasks.workbenchCompleteNextHint': {
    zh: '确认完成，并打开下一条需要处理的任务',
    en: 'Confirm this task and open the next task that needs attention',
  },
  'tasks.workbenchOpen': { zh: '打开 →', en: 'Open →' },
  'tasks.kindReview': { zh: '审核', en: 'Review' },
  'tasks.inputNotRecorded': { zh: '这条历史执行没有记录输入', en: 'This historical run did not record its input' },
  'tasks.sourceUnknown': { zh: '来源未记录', en: 'Source not recorded' },
  'tasks.sourceMention': { zh: '评论提及', en: 'Mention' },
  'tasks.sourceChat': { zh: '聊天', en: 'Chat' },
  'tasks.sourceSchedule': { zh: '定时任务', en: 'Schedule' },
  'tasks.sourceDirectory': { zh: '目录触发', en: 'Directory' },
  'tasks.sourceWebhook': { zh: 'Webhook', en: 'Webhook' },
  'tasks.sourceService': { zh: '程序触发', en: 'Trigger service' },
  'tasks.sourceWorkflow': { zh: '编排', en: 'Workflow' },
  'tasks.sourceApi': { zh: 'API', en: 'API' },
  'tasks.sourceInternal': { zh: '平台内部', en: 'Internal' },
  'tasks.sourceThirdParty': { zh: '第三方', en: 'Third party' },
  'tasks.sourceVerdictAction': { zh: '判决动作', en: 'Verdict action' },
  'tasks.viewProcess': { zh: '查看过程', en: 'View process' },
  'tasks.loadingOutput': { zh: '正在载入这次执行的产出', en: 'Loading this run’s output' },
  'tasks.loadOutputFailed': { zh: '这次执行的产出读取失败', en: 'Could not load this run’s output' },
  'tasks.runFailed': { zh: '执行失败', en: 'Run failed' },
  'tasks.runCancelled': { zh: '这次执行已取消', en: 'This run was cancelled' },
  'tasks.composerPlaceholder': {
    zh: '继续交代任务…（Enter 发送，Shift+Enter 换行）',
    en: 'Continue this task… (Enter to send, Shift+Enter for a new line)',
  },
  'tasks.sending': { zh: '发送中…', en: 'Sending…' },
  'tasks.sendEmpty': { zh: '先写下要继续交代的内容', en: 'Write what to continue with first' },
  'tasks.sendNeedsRun': { zh: '这条任务还没有可继续的执行', en: 'This task has no run to continue from yet' },
  'tasks.sendAbandoned': { zh: '这条任务已放弃，恢复后才能继续发送', en: 'This task is dropped; recover it before sending again' },
  'tasks.noTextOutput': { zh: '这次执行没有留下文字产出', en: 'This run left no text output' },
  /** 放弃任务前的确认（它**会顺手取消正在跑的 run**，那一步不可逆）。 */
  'tasks.confirmAbandonTitle': { zh: '放弃这条任务', en: 'Drop this task' },
  'tasks.confirmAbandonBody': {
    zh: '放弃会顺手取消正在跑的那次执行——这一步不可逆。任务本身之后还能「恢复」，但被取消的执行不会自己接着跑。',
    en: 'Dropping also cancels the run in flight — that part cannot be undone. The task itself can be recovered later, but the cancelled run will not resume on its own.',
  },
  /** 取消执行的确认（停下来就不可逆）。 */
  'tasks.confirmCancelRunBody': {
    zh: '这次执行会被停下，而且不会自己接着跑——要接着做只能重新派一次。',
    en: 'This run will be stopped and will not resume on its own — carrying on means dispatching a new one.',
  },
  'tasks.cancelRun': { zh: '取消这次执行', en: 'Cancel this run' },
  /*
   * ⚠️ 2026-11（D125）：这里原来还有判决卡上的五条词条——`tasks.verdictHeading`
   *   （判决）、`tasks.verdictDetails` / `verdictDetailCount`（明细与"N 条发现"）、
   *   `tasks.confidence`（置信度 N%）、`tasks.needsHuman`（需要你判断：{reason}）、
   *   `tasks.noFindings`（没有具体发现项）。判决退场 ⇒ 五条全删。
   */
  /**
   * 右栏空态：**没有任何任务被选中时**右边是什么。
   *
   * ⚠️ 这里合并了原来压在清单上面那句提示（`tasks.listHint`，2026-09 删）：
   *    "点一条看它的执行记录与产出；需要看整体堆在哪一步时切到看板。"
   *    两句合成一句之后，使用者只在**真需要指引的那一刻**（什么都没选）看到它。
   *    "切到看板"的入口在顶栏——所以写"上方的「看板」"，不是"这一栏的某个开关"。
   */
  'tasks.pickOneTitle': { zh: '选一个任务看它的执行与产出', en: 'Pick a task to see its runs and output' },
  /* ★★ D428：去掉「以及判决」（退场词汇），其余收成一句。 */
  'tasks.pickOneHint': {
    zh: '点左边一条看它的执行记录与产出；看整体进度切到上方「看板」。',
    en: 'Open a row on the left to see its runs and output; switch to Board above for the overall picture.',
  },
  'tasks.unassigned': { zh: '未指派', en: 'Unassigned' },
  'tasks.agentGone': { zh: '这条执行用的智能体已经不在了，无法继续。请新建任务并指定一个智能体。', en: 'The agent for this run no longer exists, so it cannot continue. Create a task and pick an agent.' },

  // ── 阶段：看板列头、表格短标签、行内提示 ─────────────────────────────
  // ⚠️ 列头（`tasks.col.*`）与表格里的短标签（`term.stage.*`）**分开**：
  //   列头是**粗分组**（2026-11 精简后只有三列：进行中 / 待处理 / 已结束），
  //   短标签才是每一档的名字（卡片/行内显示它）。
  // ★ 2026-11 精简（使用者：「太多了，精简一下，同步看板也精简」）：六列并三列，
  //   旧六组词条（executing/awaiting_review/action_running/needs_human/reviewed/
  //   abandoned 的 title/hint）随列一起删——死键 i18n.test 会拦。
  'tasks.col.ongoing.title': { zh: '进行中', en: 'Ongoing' },
  'tasks.col.ongoing.hint': {
    zh: '平台正在推进（执行还在跑）',
    en: 'the platform is working (the run is still executing)',
  },
  /*
   * ⚠️ 2026-11（D125）：这里原来还有「待处理」那一列的两条词条
   *   （`tasks.col.pending.title` / `.hint`）——它收的是"等审核判决"与"判决说
   *   得人来定"两档。审核 run 与判决一起退场 ⇒ 没有"等审核"，那一列删。
   *   代价说清：**看板上不再有"这件事还等着你"的位置**（见 `pipeline.ts` 里
   *   `PIPELINE_COLUMNS` 的说明）。
   */
  // 2026-11（使用者："任务里面，不需要显示「这次由谁审」"）：整个区连同四句词条
  //   （heading/none/fromGroup/overridden）一起删——死键 i18n.test 会拦
  /*
   * ⚠️ 2026-11（D123）：这里原来有三条词条——`tasks.noteActionRunning`（"正在执行
   *   判决要求的动作"）、`tasks.actionFailed`（"失败原因：{reason}"）、
   *   `tasks.warnActionFailed` / `tasks.warnActionFailedNoReason`（行动失败那一档的
   *   行内提示）。动作能力退场 ⇒ 没有"行动失败"这一档，四条一起删。
   */
  'tasks.col.finished.title': { zh: '已结束', en: 'Finished' },
  'tasks.col.finished.hint': {
    zh: '不再动了：执行跑完了（或失败了），或你决定不管它了（还能恢复）',
    en: 'no longer moving: the run finished (or failed), or you dropped it (recoverable)',
  },

  // 行内 note：只给标签**之外**的信息（与标签重复的字样不要说）。
  'tasks.noteNotStarted': { zh: '还没开始执行', en: 'Not started yet' },
  'tasks.noteWaitingDir': { zh: '排队中（工作目录被占用）', en: 'Queued (work directory in use)' },
  /*
   * ⚠️ 2026-11（D125）：`tasks.noteReviewing`（「审核中」）随审核 run 一起删。
   */

  // 行内 warning：只有"需要你介入"才会出现的那几句。
  'tasks.warnExecFailed': { zh: '执行失败了', en: 'Execution failed' },
  'tasks.warnExecFailedReason': { zh: '执行失败了（{reason}）', en: 'Execution failed ({reason})' },
  'tasks.warnExecCancelled': { zh: '执行被取消了', en: 'Execution was cancelled' },
  'tasks.warnExecCancelledReason': {
    zh: '执行被取消了（{reason}）',
    en: 'Execution was cancelled ({reason})',
  },
  /*
   * ⚠️ 2026-11（D125）：这一组原来有四条围着审核判决转的提示——
   *   `tasks.warnNoReview`（"没有派审核，去查『由谁审它』"）、`tasks.warnNeedsHuman`
   *   / `tasks.warnNeedsHumanNoReason`（"判决要求人介入"）与 `tasks.warnRejected`
   *   （"审核不通过，需要你来改"；D124 时它刚改过名）。
   *
   *   审核 run 与判决一起退场 ⇒ 四条全删。**"执行失败/取消"那两条留下**（它们
   *   说的是执行自己的事实，与审核无关）。
   *
   *   ⚠️ `tasks.warnRejected` 记的那条教训仍然成立：**平台自己不处置的事，就必须
   *   进人的队列**——否则"判了不通过"在界面上看起来和"一切正常"一模一样。
   */
  /*
   * ⚠️ 2026-11（D123）：这里原来是「行动」那一段的四个事实词条
   *   （`tasks.actionExitCode` / `tasks.actionDuration` / `tasks.actionDebug`
   *   / `tasks.actionParamsSummary`）。动作能力退场 ⇒ 界面不再画动作，四个一起删。
   */
  // ── 放弃 / 恢复 ──
  'tasks.decideAbandonHint': {
    zh: '「放弃」：不再管这条任务，它移出「需要注意」。正在跑的 run 会被取消；run 与审计都留着，随时可以恢复。',
    en: 'Drop: stop tracking this task — it leaves “needs attention”. A running run is cancelled; runs and audits are all kept, and you can recover it any time.',
  },
  'tasks.decideAbandon': { zh: '放弃', en: 'Drop' },
  'tasks.decideRecover': { zh: '恢复这条任务', en: 'Recover this task' },
  'tasks.decideRecovering': { zh: '正在恢复…', en: 'Recovering…' },
  'tasks.decideAbandoning': { zh: '正在放弃…', en: 'Dropping…' },
  'tasks.abandonNote': {
    zh: '这条任务已经放弃了 —— 它不再出现在「需要注意」里。要接着做就点「恢复」。',
    en: 'This task was dropped — it no longer shows under “needs attention”. Recover it to pick it back up.',
  },
  // 删除任务（列表每项右侧的「×」）——与「放弃」不同：放弃只是改状态，
  // 删除是**连同全部执行记录一起删掉**（连带范围见 daemon 侧 `Store.deleteIssue`）。
  // ⚠️ D333：原来还有一条 `tasks.optimizeNeedsFinishedRun`（任务栏头「沉淀技能」置灰时的说明），
  //   那颗按钮随沉淀退场一起删了。
  'tasks.delete': { zh: '删除任务', en: 'Delete task' },
  'tasks.deleteConfirm': {
    // ★ D373：与对话删除同一个口径——agent 的产出不会被删。
    // ★ D380：任务侧也补上了"平台自己写的会清掉、没有产出就连目录删"。
    // ★★ D383：**工作目录那一句不再写死在这里**——使用者报的那条任务，它的目录其实是
    //   另一个任务的（还被另外 7 条 run 共用），写死"issue-<任务 id>"等于说错。
    //   现在由 `GET /api/issues/:id/delete-preview` 算出来、按真实结果补一句
    //   （与删对话共用 `workDirSentence`，见 `apps/web/src/lib/delete-preview.ts`）。
    zh: '删除后，这条任务的执行记录（消息、审核结果、产物）会一起删掉，且无法找回。',
    en: 'Deleting this task also removes all of its runs (messages, verdicts, artifacts), and it cannot be recovered.',
  },
  'tasks.deleted': { zh: '任务已删除', en: 'Task deleted' },
} as const satisfies TextCatalog
