/**
 * 定时任务（2026-11，使用者立项）——`views/Schedules.svelte` 整页：
 * 左栏列表（启用开关 / 人话调度 / 下次触发 / 最近一次状态），右栏新建表单
 * （**表单式调度**：频率 + 时间点，cron 是内部表示；高级折叠直接写 cron）+
 * 详情（摘要 + 触发记录表，每条「查看」跳任务页那次 run）。
 *
 * ⚠️ zh / en 两边都要有，占位符要一致（`i18n.test.ts` 逐条守着）。
 * ⚠️ 词条里不许出现 markdown 记号（`**` 与反引号）——i18n 守卫要求。
 */
export const schedulesText = {
  'schedules.navTitle': { zh: '触发器', en: 'Triggers' },
  'schedules.navHint': { zh: '从事件启动任务', en: 'Start tasks from events' },
  'schedules.titleHint': { zh: '触发器启动的任务在「任务」页查看', en: 'Tasks started by a trigger show up in Tasks' },
  // ⚠️ 2026-11（D136）：`schedules.listTitle`（「所有定时任务」）删了——栏头带
  // 按 D61~D66 **不带标题**（页名已经在顶栏，栏标题与它一字不差时就是噪音）。
  'schedules.search': { zh: '搜索触发器名…', en: 'Search trigger names…' },
  'schedules.emptyHint': { zh: '当前支持定时触发器。', en: 'Scheduled triggers are supported today.' },
  'schedules.emptyFiltered': { zh: '没有匹配的触发器', en: 'No matching triggers' },
  'schedules.emptyFilteredHint': { zh: '换个关键词试试。', en: 'Try another keyword.' },
  'schedules.enabledCount': { zh: '{enabled} 个启用 · 共 {total} 个', en: '{enabled} enabled · {total} total' },
  'schedules.empty': { zh: '还没有触发器。先建一个定时触发器。', en: 'No triggers yet. Start with a scheduled trigger.' },
  // 右栏空态（D138）：没选中时说的是"选一条"，不是"还没有定时任务"（那是假话——左栏明明列着）
  'schedules.pickHint': { zh: '选一条触发器', en: 'Pick a trigger' },
  'schedules.backToList': { zh: '← 返回列表', en: '← Back to list' },
  'schedules.triggeredCount': { zh: '已触发 {n} 次', en: 'Triggered {n} times' },
  'schedules.next': { zh: '下次', en: 'Next' },
  'schedules.last': { zh: '最近', en: 'Last' },
  'schedules.disabled': { zh: '停用中', en: 'Paused' },
  'schedules.enabledTitle': { zh: '启用/停用', en: 'Enable / pause' },
  'schedules.edit': { zh: '编辑', en: 'Edit' },
  'schedules.delete': { zh: '删除', en: 'Delete' },
  'schedules.confirmDelete': { zh: '删除这个触发器？', en: 'Delete this trigger?' },
  'schedules.triggerNow': { zh: '立即触发', en: 'Trigger now' },
  'schedules.sourceSchedule': { zh: '定时', en: 'Schedule' },
  'schedules.sourceDirectory': { zh: '目录', en: 'Directory' },
  'schedules.sourceWebhook': { zh: 'Webhook', en: 'Webhook' },
  'schedules.sectionBasic': { zh: '基本信息', en: 'Basic' },
  'schedules.sectionSource': { zh: '触发源', en: 'Source' },
  'schedules.sectionRouting': { zh: '事件到任务', en: 'Event to task' },
  'schedules.sectionTask': { zh: '任务内容', en: 'Task content' },
  'schedules.sectionExecution': { zh: '执行', en: 'Execution' },
  'schedules.sourceHint': {
    zh: '这里只决定何时或什么会触发；触发后如何变成任务，在下面设置。',
    en: 'Choose what triggers here; how events become tasks is configured below.',
  },
  'schedules.directoryRoot': { zh: '监听目录', en: 'Watched directory' },
  'schedules.directoryRootPlaceholder': { zh: '如：~/agentdeck-inbox/bugs', en: 'e.g. ~/agentdeck-inbox/bugs' },
  'schedules.directoryInclude': { zh: '文件匹配', en: 'File match' },
  'schedules.directoryIncludeHint': {
    zh: '只监听匹配规则的文件。',
    en: 'Only files matching these patterns are watched.',
  },
  'schedules.directoryIncludePlaceholder': {
    zh: '每行一条；logs/*.log 可匹配子目录',
    en: 'One per line; logs/*.log matches subdirectories',
  },
  'schedules.directoryActions': { zh: '什么变化会触发', en: 'What triggers a task' },
  'schedules.directoryActionsHint': {
    zh: '可多选；发生任一选中的变化就触发一次。',
    en: 'Select any; any chosen change triggers once.',
  },
  'schedules.directoryActionAdded': { zh: '新增', en: 'Added' },
  'schedules.directoryActionChanged': { zh: '修改', en: 'Changed' },
  'schedules.directoryActionRemoved': { zh: '删除', en: 'Removed' },
  'schedules.directoryGroupBy': { zh: '哪些文件算一组', en: 'Which files share a group' },
  'schedules.directoryGroupTop': { zh: '按顶层目录', en: 'By top-level directory' },
  'schedules.directoryGroupFile': { zh: '每个文件', en: 'Per file' },
  'schedules.directoryGroupTopHint': {
    zh: '第一层文件夹各算一组；直接放在根目录的文件共同算一组。',
    en: 'Each first-level folder is a group; root files share one group.',
  },
  'schedules.directoryGroupFileHint': {
    zh: '每个文件各自一组。',
    en: 'Each file gets its own group.',
  },
  'schedules.directoryResumeLabel': {
    zh: '再次收到变化时',
    en: 'When another change arrives',
  },
  'schedules.directoryResumeFresh': { zh: '新建任务', en: 'Start a new task' },
  'schedules.directoryResumeHintFresh': {
    zh: '每次变化都新建任务，不复用之前的任务。',
    en: 'Every change starts a new task; earlier tasks are not reused.',
  },
  'schedules.directoryResumeHintTop': {
    zh: '同一顶层目录沿用之前的任务；换顶层目录会新建。',
    en: 'Changes under the same top-level directory continue its task; another directory starts a new task.',
  },
  'schedules.directoryResumeHintFile': {
    zh: '同一文件沿用之前的任务；换文件会新建。',
    en: 'Changes to the same file continue its task; another file starts a new task.',
  },
  'schedules.directoryWorkDirLabel': {
    zh: '任务在哪里执行',
    en: 'Where the task runs',
  },
  'schedules.directoryPreviewTitle': {
    zh: '按当前设置，实际会这样运行',
    en: 'With these settings',
  },
  'schedules.directoryPreviewExample': { zh: '示例', en: 'Example' },
  'schedules.directoryPreviewReceived': { zh: '收到', en: 'Receive' },
  'schedules.directoryPreviewGroup': { zh: '算作一组', en: 'Group' },
  'schedules.directoryPreviewWorkDir': { zh: '执行目录', en: 'Run directory' },
  'schedules.directoryPreviewWatchedRoot': { zh: '监听目录', en: 'Watched directory' },
  'schedules.directoryPreviewAutoWorkDir': {
    zh: '首次触发时自动分配并保持',
    en: 'Assigned on first trigger and kept',
  },
  'schedules.directoryPreviewAgain': { zh: '再收到', en: 'Then receive' },
  'schedules.directoryPreviewNextNew': { zh: '新建任务', en: 'Start a new task' },
  'schedules.directoryPreviewNextNewFile': {
    zh: '新建任务（换了文件）',
    en: 'Start a new task (different file)',
  },
  'schedules.directoryPreviewNextContinue': {
    zh: '延续刚才的任务',
    en: 'Continue the previous task',
  },
  'schedules.directoryAdvanced': {
    zh: '高级：文件稳定等待、扫描周期',
    en: 'Advanced: settle delay and scan interval',
  },
  'schedules.directorySettleMs': { zh: '稳定等待（毫秒）', en: 'Settle delay (ms)' },
  'schedules.directoryPollMs': { zh: '扫描周期（毫秒）', en: 'Poll interval (ms)' },
  'schedules.webhookEventHeader': { zh: '事件类型请求头', en: 'Event type header' },
  'schedules.webhookDeliveryHeader': { zh: '投递 ID 请求头', en: 'Delivery ID header' },
  'schedules.webhookSignatureHeader': { zh: '签名请求头', en: 'Signature header' },
  'schedules.webhookSecretEnv': { zh: '签名密钥环境变量', en: 'Secret environment variable' },
  'schedules.webhookSecretPlaceholder': { zh: '留空则不验签', en: 'Leave empty to skip signatures' },
  'schedules.webhookUrl': { zh: '接收地址', en: 'Endpoint' },
  'schedules.collectorMode': { zh: '到点后', en: 'After trigger' },
  'schedules.collectorModeHint': {
    zh: '直接触发任务，或先运行脚本采集标准事件。',
    en: 'Start the task directly, or collect standard events first.',
  },
  'schedules.collectorDirect': { zh: '直接触发', en: 'Trigger directly' },
  'schedules.collectorScript': { zh: '脚本采集', en: 'Collector script' },
  'schedules.scriptCommand': { zh: '采集命令', en: 'Collector command' },
  'schedules.scriptCommandPlaceholder': { zh: '如：node scripts/monitor.mjs', en: 'e.g. node scripts/monitor.mjs' },
  'schedules.scriptArgs': { zh: '命令参数', en: 'Arguments' },
  'schedules.scriptArgsPlaceholder': { zh: '每行一个参数', en: 'One argument per line' },
  'schedules.scriptTimeoutMs': { zh: '执行超时（毫秒）', en: 'Timeout (ms)' },
  'schedules.scriptCwd': { zh: '脚本工作目录', en: 'Script working directory' },
  'schedules.scriptCwdPlaceholder': { zh: '留空则使用 daemon 工作目录', en: 'Empty uses the daemon working directory' },
  'schedules.titleTemplateLabel': { zh: '新任务标题模板', en: 'New task title template' },
  'schedules.titleTemplatePlaceholder': { zh: '留空则为：触发器名 - 时间', en: 'Empty uses: trigger name - time' },
  'schedules.whenBusyLabel': { zh: '上一轮执行中', en: 'When the previous run is still running' },
  'schedules.directoryWhenBusyLabel': {
    zh: '同一组任务正在执行时',
    en: 'When a task in this group is still running',
  },
  'schedules.whenBusyQueue': { zh: '排队，完成后继续', en: 'Queue until it finishes' },
  'schedules.whenBusySkip': { zh: '跳过本次', en: 'Skip this event' },

  // ── 新建/编辑表单 ──
  'schedules.nameLabel': { zh: '名字', en: 'Name' },
  'schedules.namePlaceholder': { zh: '如：竞品周报', en: 'e.g. Weekly review' },
  'schedules.whenLabel': { zh: '什么时候跑', en: 'When' },
  'schedules.freqDaily': { zh: '每天', en: 'Daily' },
  'schedules.freqWeekly': { zh: '每周', en: 'Weekly' },
  'schedules.freqMonthly': { zh: '每月', en: 'Monthly' },
  'schedules.freqInterval': { zh: '间隔', en: 'Interval' },
  'schedules.freqCustom': { zh: '自定义', en: 'Custom' },
  'schedules.workdaysQuick': { zh: '工作日（周一至周五）', en: 'Weekdays (Mon–Fri)' },
  'schedules.everyMonthDay': { zh: '每月', en: 'Monthly on day' },
  'schedules.lastDay': { zh: '最后一天（L）', en: 'Last day (L)' },
  /**
   * ★★ D490（lint `svelte-text-cjk` 抓到的）：月内日期的选择框原来写的是
   *   `<option>{day} 日</option>`——那个「日」是硬编码的中文，英文界面下会变成
   *   "5 日"。单位后缀必须进词表（英文里什么都不用加）。
   */
  'schedules.dayOfMonth': { zh: '{d} 日', en: '{d}' },
  'schedules.everyInterval': { zh: '每', en: 'Every' },
  'schedules.minutes': { zh: '分钟', en: 'minutes' },
  // 2026-11（使用者："时间显示里'分'不见了"）：时间行两段输入的单位字
  'schedules.hourUnit': { zh: '时', en: 'h' },
  'schedules.minuteUnit': { zh: '分', en: 'min' },
  'schedules.customPlaceholder': { zh: '分 时 日 月 周，如 0 9 * * 1', en: 'min hour dom mon dow, e.g. 0 9 * * 1' },
  'schedules.customHint': { zh: '段序：分 时 日 月 周 · 例：0 9 * * 1 = 每周一 09:00', en: 'Order: min hour dom mon dow · e.g. 0 9 * * 1 = Mondays 09:00' },
  'schedules.weekdayMon': { zh: '周一', en: 'Mon' },
  'schedules.weekdayTue': { zh: '周二', en: 'Tue' },
  'schedules.weekdayWed': { zh: '周三', en: 'Wed' },
  'schedules.weekdayThu': { zh: '周四', en: 'Thu' },
  'schedules.weekdayFri': { zh: '周五', en: 'Fri' },
  'schedules.weekdaySat': { zh: '周六', en: 'Sat' },
  'schedules.weekdaySun': { zh: '周日', en: 'Sun' },
  'schedules.cronLabel': { zh: 'cron', en: 'cron' },
  'schedules.humanLabel': { zh: '人话', en: 'Plain words' },
  'schedules.nextUnavailable': { zh: '保存后计算', en: 'computed on save' },
  'schedules.taskLabel': { zh: '如何新建任务', en: 'New task template' },
  'schedules.taskPlaceholder': { zh: '抓取竞品本周更新，按固定模板写成简报：\n1. 读上一期简报确定增量范围\n2. 抓取各竞品 changelog / 发布页\n3. 输出固定格式的简报', en: 'Grab this week\'s competitor updates:\n1. Read last week\'s report for the delta\n2. Fetch changelogs / release pages\n3. Write the report' },
  'schedules.continueTaskLabel': { zh: '如何延续任务（可选）', en: 'Continuation template (optional)' },
  'schedules.continueTaskPlaceholder': { zh: '说明这次新增了什么，以及接下来要继续处理什么。', en: 'Describe what changed this time and what to do next.' },
  'schedules.continueTaskHint': { zh: '留空时沿用新建任务模板。', en: 'Empty reuses the new-task template.' },
  /**
   * ★ D428：原来那句是「可用变量点一下插入；缺值（如首次没有上次）替换成空。标题自己写，
   *   变量只给内容」——括号里的例子与「标题自己写」都是在解释机制。收成一句怎么用。
   */
  'schedules.varsHint': {
    zh: '点一下插入变量；目录触发还提供文件变化字段。',
    en: 'Click to insert a variable; directory triggers also expose file changes.',
  },
  // 启动方式只决定是否复用任务；工作目录单独配置。
  'schedules.resumeLabel': { zh: '启动方式', en: 'Start mode' },
  'schedules.resumeFresh': { zh: '每次新建', en: 'New task each time' },
  'schedules.resumeLast': { zh: '延续同一个任务', en: 'Continue the same task' },
  'schedules.resumeHint': {
    zh: '工作目录不变；这里只决定是否复用同一个任务。',
    en: 'The work directory stays fixed; this only controls whether the same task is reused.',
  },
  'schedules.workDirPlaceholder': {
    zh: '留空则首次触发时自动分配',
    en: 'Leave empty to assign on first trigger',
  },
  'schedules.workDirMode': { zh: '任务工作目录', en: 'Task work directory' },
  'schedules.workDirModeTriggerDirectory': {
    zh: '跟随事件目录',
    en: 'Follow event directory',
  },
  'schedules.workDirModeFixed': { zh: '固定工作目录', en: 'Fixed work directory' },
  'schedules.workDirModeFollowTopHint': {
    zh: '按顶层目录归组时，BUG-1 下的文件在监听目录下的 BUG-1 执行；根目录文件在监听目录执行。',
    en: 'With top-level grouping, files under BUG-1 run in BUG-1 inside the watched directory; root files run in the watched directory.',
  },
  'schedules.workDirModeFollowFileHint': {
    zh: '每个文件都在它所在目录执行；BUG-1/sub/app.log 使用监听目录下的 BUG-1/sub。',
    en: 'Each file runs in its own directory; BUG-1/sub/app.log uses BUG-1/sub inside the watched directory.',
  },
  'schedules.workDirModeFollowRisk': {
    zh: '任务若写回监听目录，请改用固定目录以避免循环触发。',
    en: 'If tasks write matching files back into the watched tree, use a fixed directory to avoid retriggering.',
  },
  'schedules.workDirModeFixedHint': {
    zh: '以后都在这里执行；修改目录后，延续任务会从新任务重新开始。',
    en: 'Always run here; changing the directory starts a fresh task instead of continuing.',
  },
  'schedules.workDirModeFixedPlaceholder': {
    zh: '留空：首次触发自动分配并保持',
    en: 'Empty: assign on first trigger and keep it',
  },
  'schedules.workDirHint': {
    zh: '留空时首次触发自动分配并固定；也可浏览目录或立刻分配。',
    en: 'When empty, the first trigger assigns and fixes a directory. You can also browse or assign one now.',
  },
  'schedules.workDirAllocate': { zh: '立刻分配', en: 'Assign now' },
  'schedules.workDirAllocating': { zh: '分配中…', en: 'Assigning…' },
  'schedules.workDirAllocated': {
    zh: '已分配工作目录；保存后生效',
    en: 'Work directory assigned; save to apply',
  },
  'schedules.workDirAutoOnFirst': {
    zh: '首次触发时自动分配',
    en: 'Assigned on first trigger',
  },
  'schedules.executorLabel': { zh: '交给谁', en: 'Who runs it' },
  /*
   * ⚠️ 2026-11（S3）：`schedules.executorAgent` / `executorGroup`（「一个智能体 /
   *   一个智能体组」切换）随组退场删——定时任务只能选一个具体 agent。
   */
  // ⚠️ 2026-11（D123）：这里原来还带「允许的动作 {actions}」——动作能力退场，`{actions}` 删掉。
  // ⚠️ 2026-11（D124）：`{reworks}` 那个占位随返工退场删掉——组上不再有返工次数。
  /*
   * ⚠️ 2026-11（D125）：这个键原来叫 `schedules.summary`，文案是
   *   「执行者 {executor} · 审核者 {reviewer}（从智能体组推导）」。
   *   审核 run 退场 ⇒ 定时任务也只报执行者，键名与文案一起改。
   */
  'schedules.summaryExecutor': { zh: '执行者 {executor}', en: 'Runs {executor}' },
  /*
   * ★★ D384：定时任务的执行者也可以是一条**编排**（触发时起一次编排运行）。
   * 下拉里分组显示；被选中时摘要那一行换成「编排 {name}」。
   */
  'schedules.executorAgentGroup': { zh: '智能体', en: 'Agents' },
  'schedules.executorWorkflowGroup': { zh: '编排', en: 'Workflows' },
  'schedules.summaryWorkflow': { zh: '编排 {workflow}', en: 'Workflow {workflow}' },
  /*
   * ★★ D385：编排没有会话可续 ⇒ 「接续·原目录」与「新启动·原目录」在编排下一回事。
   * 这句话只在执行者是编排时出现（见 Schedules.svelte）。
   */
  /**
   * ★ D428：这句**留着**（它防的是「选了「接续」以为会话接上了」这个误解），只把话说短。
   */
  'schedules.resumeWorkflowNote': {
    zh: '编排没有会话可续；「延续同一个任务」会复用同一个任务并新起一次运行。',
    en: 'Workflows have no session to resume; Continue the same task reuses the task in a new run.',
  },
  'schedules.save': { zh: '保存', en: 'Save' },
  'schedules.saveNothing': { zh: '没有改动', en: 'Nothing to save' },
  'schedules.dirHint': {
    zh: '这条触发器的文件（trigger.json / create-task.md / continue-task.md / runtime）——点文件名就能改，保存写回磁盘',
    en: 'This trigger’s files (trigger.json, create-task.md, continue-task.md, runtime); open one to edit and save',
  },
  // 2026-11（使用者要求）：编辑后立刻测试任务执行
  'schedules.saveAndTrigger': { zh: '保存并立即触发', en: 'Save & run now' },
  'schedules.savedAndTriggeredToast': { zh: '已保存，并立即触发了一次', en: 'Saved, and triggered a run now' },
  'schedules.cancel': { zh: '取消', en: 'Cancel' },
  'schedules.updateTitle': { zh: '编辑定时触发器', en: 'Edit scheduled trigger' },
  'schedules.createTitle': { zh: '新建定时触发器', en: 'New scheduled trigger' },

  // ── 详情 / 触发记录 ──
  'schedules.recordsTitle': { zh: '触发记录', en: 'Trigger log' },
  'schedules.noRecords': { zh: '还没有触发记录', en: 'No trigger runs yet' },
  'schedules.recordsHint': { zh: '最近 {n} 次 · 每条对应一个任务，点「查看」去任务页', en: 'Last {n} · each row maps to a task; View opens it in Tasks' },
  'schedules.colTriggeredAt': { zh: '触发时间', en: 'Triggered at' },
  'schedules.colRun': { zh: 'run', en: 'run' },
  'schedules.colStatus': { zh: '状态', en: 'Status' },
  'schedules.colResult': { zh: '结果', en: 'Result' },
  'schedules.view': { zh: '查看', en: 'View' },
  'schedules.statusTriggered': { zh: '已触发', en: 'Triggered' },
  'schedules.statusQueued': { zh: '排队中', en: 'Queued' },
  'schedules.statusSkipped': { zh: '跳过', en: 'Skipped' },
  'schedules.statusIgnored': { zh: '已忽略', en: 'Ignored' },
  'schedules.statusFailed': { zh: '失败', en: 'Failed' },
  'schedules.recordTriggered': { zh: '任务已发起', en: 'Task started' },
  'schedules.recordQueued': { zh: '等待同任务前一次运行结束', en: 'Waiting for the previous task run to finish' },
  'schedules.recordSkipped': { zh: '跳过（上次仍在进行）', en: 'Skipped (previous run still going)' },
  'schedules.recordIgnored': { zh: '重复事件，已忽略', en: 'Duplicate event ignored' },
  'schedules.recordFailed': { zh: '发起失败：{note}', en: 'Failed: {note}' },
  'schedules.required': { zh: '必填', en: 'required' },
  'schedules.createdToast': { zh: '触发器已保存', en: 'Trigger saved' },
  'schedules.deletedToast': { zh: '触发器已删除', en: 'Trigger deleted' },
  'schedules.triggeredToast': { zh: '已触发，任务在「任务」页查看', en: 'Triggered — see it in Tasks' },
  'schedules.updatedToast': { zh: '已更新', en: 'Updated' },
}
