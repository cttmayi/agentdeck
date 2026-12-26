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
  'schedules.navHint': { zh: '事件触发', en: 'From events' },
  // 技能、智能体、编排、触发器四页共用平台管理者入口；目标由调用方传入。
  'schedules.aiDraftAction': { zh: 'AI 生成…', en: 'Generate with AI' },
  'schedules.titleHint': { zh: '触发器启动的任务在「任务」页查看', en: 'Tasks started by a trigger show up in Tasks' },
  // ⚠️ 2026-11（D136）：`schedules.listTitle`（「所有定时任务」）删了——栏头带
  // 按 D61~D66 **不带标题**（页名已经在顶栏，栏标题与它一字不差时就是噪音）。
  'schedules.search': { zh: '搜索触发器名…', en: 'Search trigger names…' },
  'schedules.emptyHint': { zh: '支持定时、目录和 Hook 触发器。', en: 'Supports schedule, directory, and Hook triggers.' },
  'schedules.emptyFiltered': { zh: '没有匹配的触发器', en: 'No matching triggers' },
  'schedules.emptyFilteredHint': { zh: '换个关键词试试。', en: 'Try another keyword.' },
  'schedules.enabledCount': { zh: '{enabled} 个启用 · 共 {total} 个', en: '{enabled} enabled · {total} total' },
  'schedules.empty': { zh: '还没有触发器。先建一个触发器。', en: 'No triggers yet. Create one to get started.' },
  // 右栏空态（D138）：没选中时说的是"选一条"，不是"还没有定时任务"（那是假话——左栏明明列着）
  'schedules.pickHint': { zh: '选一条触发器', en: 'Pick a trigger' },
  'schedules.backToList': { zh: '← 返回列表', en: '← Back to list' },
  'schedules.triggeredCount': { zh: '已触发 {n} 次', en: 'Triggered {n} times' },
  'schedules.next': { zh: '下次', en: 'Next' },
  'schedules.last': { zh: '最近', en: 'Last' },
  'schedules.disabled': { zh: '停用中', en: 'Paused' },
  'schedules.enabledTitle': { zh: '启用/停用', en: 'Enable / pause' },
  'schedules.enabledHint': {
    zh: '停用后保留配置，但不再触发。',
    en: 'Paused triggers keep their settings but stop firing.',
  },
  'schedules.edit': { zh: '编辑', en: 'Edit' },
  'schedules.delete': { zh: '删除', en: 'Delete' },
  'schedules.confirmDelete': { zh: '删除这个触发器？', en: 'Delete this trigger?' },
  'schedules.triggerNow': { zh: '立即触发', en: 'Trigger now' },
  'schedules.checkNow': { zh: '立即检查', en: 'Check now' },
  'schedules.testTriggerNow': { zh: '本地测试触发', en: 'Test locally' },
  'schedules.sourceSchedule': { zh: '定时', en: 'Schedule' },
  'schedules.sourceDirectory': { zh: '目录', en: 'Directory' },
  'schedules.sourceWebhook': { zh: 'Hook', en: 'Hook' },
  'schedules.sectionBasic': { zh: '基本信息', en: 'Basic' },
  'schedules.sectionSource': { zh: '触发源', en: 'Source' },
  'schedules.sectionRouting': { zh: '事件到任务', en: 'Event to task' },
  'schedules.sectionTask': { zh: '任务内容', en: 'Task content' },
  'schedules.sectionExecution': { zh: '执行', en: 'Execution' },
  'schedules.moreSettings': { zh: '更多设置', en: 'More settings' },
  'schedules.moreSettingsHint': {
    zh: '文件匹配、Webhook 请求头、分组、续跑与标题模板等高级项',
    en: 'Advanced options including file matching, webhook headers, grouping, resumed runs and title templates',
  },
  'schedules.sourceHint': {
    zh: '这里设置触发来源和触发条件；任务转换与执行在下面设置。',
    en: 'Configure the source and trigger conditions here; task mapping and execution are configured below.',
  },
  'schedules.directoryRoot': { zh: '监听目录', en: 'Watched directory' },
  'schedules.directoryRootHint': {
    zh: '递归监听此目录及子目录中的文件变化。',
    en: 'Watches this directory and its subdirectories recursively.',
  },
  'schedules.directoryRootPlaceholder': { zh: '如：~/agentdeck-inbox/bugs', en: 'e.g. ~/agentdeck-inbox/bugs' },
  'schedules.directoryInclude': { zh: '文件匹配', en: 'File match' },
  'schedules.directoryIncludeHint': {
    zh: '留空表示任意文件；填写后只监听匹配的文件。',
    en: 'Leave empty to watch any file; when set, only matching files are watched.',
  },
  'schedules.directoryIncludePlaceholder': {
    zh: '留空表示任意文件；每行一条，如 *.log、logs/*.log',
    en: 'Empty means any file; one per line, e.g. *.log, logs/*.log',
  },
  'schedules.directoryActions': { zh: '文件变化', en: 'File changes' },
  'schedules.directoryActionsHint': {
    zh: '可多选；发生任一选中的变化就触发一次。',
    en: 'Select any; any chosen change triggers once.',
  },
  'schedules.directoryActionAdded': { zh: '新增', en: 'Added' },
  'schedules.directoryActionChanged': { zh: '修改', en: 'Changed' },
  'schedules.directoryActionRemoved': { zh: '删除', en: 'Removed' },
  'schedules.groupingLabel': { zh: '分组方式', en: 'Grouping' },
  'schedules.groupingHint': {
    zh: '分组是新建任务、延续任务和忙时处理的单位。',
    en: 'A group is the unit for creating, continuing, and busy-run handling.',
  },
  'schedules.directoryGroupAll': { zh: '顶层目录', en: 'Top directory' },
  'schedules.directoryGroupAllHint': {
    zh: '监听目录下的全部匹配文件属于同一组，不提供子名称。',
    en: 'All matching files under the watched directory share one group and have no sub-name.',
  },
  'schedules.directoryGroupTopSubdirectory': {
    zh: '顶层子目录',
    en: 'Top-level subdirectories',
  },
  'schedules.directoryGroupTopSubdirectoryHint': {
    zh: '每个第一级子目录各算一组；监听目录根部的匹配文件另算一组。',
    en: 'Each first-level subdirectory is a group; matching files at the watched root form a separate group.',
  },
  'schedules.directoryGroupFile': { zh: '每个文件', en: 'Each file' },
  'schedules.directoryGroupFileHint': {
    zh: '每个匹配文件各自一组。',
    en: 'Each matching file is its own group.',
  },
  'schedules.directorySettleMs': { zh: '稳定等待（s）', en: 'Settle delay (s)' },
  'schedules.directorySettleHint': {
    zh: '同一组连续这段时间没有文件变化后才触发；默认 30 秒。',
    en: 'The group fires after this long without file changes; defaults to 30 seconds.',
  },
  'schedules.directoryWatchStatus': { zh: '监听状态', en: 'Watch status' },
  'schedules.directoryWatchStarting': { zh: '启动中', en: 'Starting' },
  'schedules.directoryWatchWatching': { zh: '监听中', en: 'Watching' },
  'schedules.directoryWatchSettling': { zh: '等待组稳定', en: 'Waiting for group to settle' },
  'schedules.directoryWatchError': { zh: '异常重建', en: 'Rebuilding watcher' },
  'schedules.directoryWatchRootMissing': { zh: '根目录不可用', en: 'Watched directory unavailable' },
  'schedules.directoryWatchUnsupported': {
    zh: '实时监听不支持',
    en: 'Live watching unsupported',
  },
  'schedules.directoryWatchStopped': { zh: '已停用', en: 'Paused' },
  'schedules.directoryWatchCheckedAt': { zh: '最近检查 {time}', en: 'Checked {time}' },
  'schedules.directoryWatchUnavailable': { zh: '状态暂时不可用', en: 'Status unavailable' },
  'schedules.directoryWatchReason': { zh: '原因：{error}', en: 'Reason: {error}' },
  'schedules.directoryWatchListener': { zh: '监听方式', en: 'Listener' },
  'schedules.directoryWatchFilesystem': {
    zh: '系统文件监听（无周期扫描）',
    en: 'OS file watch (no periodic scan)',
  },
  'schedules.directoryWatchNone': { zh: '未启用实时监听', en: 'Live watch disabled' },
  'schedules.directoryWatchScan': {
    zh: '最近扫描 {ms} ms',
    en: 'Last scan {ms} ms',
  },
  'schedules.directoryWatchPendingGroups': {
    zh: '{n} 个组等待稳定',
    en: '{n} groups settling',
  },
  'schedules.directoryWatchRemaining': {
    zh: '剩余稳定等待 {seconds} s',
    en: '{seconds} s stability wait remaining',
  },
  'schedules.directoryWatchQueue': {
    zh: '{n} 个事件等待提交',
    en: '{n} events waiting to dispatch',
  },
  'schedules.webhookEventHeader': { zh: '事件类型请求头', en: 'Event type header' },
  'schedules.webhookEventHeaderHint': {
    zh: '读取事件类型；缺失时依次回退到请求体 type、action、webhook.received。',
    en: 'Event type; falls back to body type, action, then webhook.received.',
  },
  'schedules.webhookDeliveryHeader': { zh: '投递 ID 请求头', en: 'Delivery ID header' },
  'schedules.webhookDeliveryHeaderHint': {
    zh: '用于投递去重；缺失时回退到请求体 id，最后按请求体哈希生成。',
    en: 'Used for delivery deduplication; falls back to body id, then a body hash.',
  },
  'schedules.webhookSignatureHeader': { zh: '签名请求头', en: 'Signature header' },
  'schedules.webhookSignatureHeaderHint': {
    zh: '设置密钥后，在此头按原始请求体的 HMAC-SHA256 验签。',
    en: 'With a secret, verifies HMAC-SHA256 of the raw body from this header.',
  },
  'schedules.webhookSecretEnv': { zh: '签名密钥环境变量', en: 'Secret environment variable' },
  'schedules.webhookSecretEnvHint': {
    zh: '环境变量名，不是密钥；留空不验签。',
    en: 'Environment variable name, not the secret; empty skips verification.',
  },
  'schedules.webhookSecretPlaceholder': { zh: '留空则不验签', en: 'Leave empty to skip signatures' },
  'schedules.webhookUrl': { zh: '接收地址', en: 'Endpoint' },
  'schedules.webhookUrlHint': {
    zh: '外部系统向此处 POST JSON 对象即可触发。',
    en: 'External systems trigger this with a POST body containing a JSON object.',
  },
  'schedules.webhookGuideTitle': { zh: '触发代码', en: 'Trigger from code' },
  'schedules.webhookGuideReady': { zh: '可接收请求', en: 'Ready for requests' },
  'schedules.webhookGuideIntro': {
    zh: '向接收地址发送 POST 请求即可触发一次任务。下面三种脚本已带入当前请求头配置，可直接复制或下载。',
    en: 'Send a POST request to the endpoint to trigger a task. The three scripts below include the current header settings and can be copied or downloaded.',
  },
  'schedules.webhookGuidePausedHint': {
    zh: '触发器已停用；现在运行脚本会收到 404。启用后才能触发任务。',
    en: 'This trigger is paused; the scripts will receive 404. Enable the trigger before sending requests.',
  },
  'schedules.webhookGuideEndpoint': { zh: '接收地址', en: 'Endpoint' },
  'schedules.webhookGuideCopyEndpoint': { zh: '复制地址', en: 'Copy endpoint' },
  'schedules.webhookGuideCopyCode': { zh: '复制', en: 'Copy' },
  'schedules.webhookGuideDownload': { zh: '下载', en: 'Download' },
  'schedules.webhookGuideCopyFailed': {
    zh: '复制失败，请手动选择内容',
    en: 'Copy failed; select the content manually',
  },
  'schedules.webhookGuideDownloadFailed': {
    zh: '下载失败，请复制代码后保存',
    en: 'Download failed; copy the code and save it manually',
  },
  'schedules.webhookGuideRunNote': {
    zh: '运行脚本会产生一次真实触发。',
    en: 'Running a script creates a real trigger event.',
  },
  'schedules.webhookGuideSecretNote': {
    zh: '脚本从环境变量 {env} 读取签名密钥；密钥不会写进文件。',
    en: 'The scripts read the signing secret from environment variable {env}; the secret is never written to the file.',
  },
  'schedules.webhookGuideNoSecretNote': {
    zh: '当前未配置签名校验。',
    en: 'Signature verification is not configured.',
  },
  'schedules.webhookGuideHeaders': { zh: '请求头与签名', en: 'Headers and signature' },
  'schedules.webhookGuideEventHeaderNote': {
    zh: '{header} 指定事件类型；没有时依次读取请求体 type、action，最后使用 webhook.received。',
    en: '{header} sets the event type. If absent, type and then action are read from the body, followed by webhook.received.',
  },
  'schedules.webhookGuideDeliveryHeaderNote': {
    zh: '{header} 用于投递去重；没有时读取请求体 id，再按请求体内容生成。',
    en: '{header} deduplicates deliveries. If absent, id is read from the body; otherwise a body hash is used.',
  },
  'schedules.webhookGuideSignatureHeaderNote': {
    zh: '{header} 使用 sha256=...，值为原始请求体的 HMAC-SHA256。',
    en: '{header} uses sha256=... with the HMAC-SHA256 digest of the raw request body.',
  },
  'schedules.webhookGuideBodyVars': {
    zh: '请求体字段会合并到模板变量。例如请求体里的 {field} 字段可写成 {expression}。',
    en: 'Request body fields become template variables. For example, put {field} in the body and reference it as {expression}.',
  },
  'schedules.webhookGuideResponses': { zh: '常见响应', en: 'Common responses' },
  'schedules.webhookGuideResponseAccepted': { zh: '已接收并排队', en: 'Accepted and queued' },
  'schedules.webhookGuideResponseDuplicate': { zh: '重复投递，未重复执行', en: 'Duplicate delivery; not run again' },
  'schedules.webhookGuideResponseInvalid': { zh: '请求体不是 JSON 对象', en: 'Request body is not a JSON object' },
  'schedules.webhookGuideResponseUnauthorized': { zh: '签名校验失败', en: 'Signature verification failed' },
  'schedules.webhookGuideResponseNotFound': { zh: '触发器不存在或已停用', en: 'Trigger not found or paused' },
  'schedules.webhookGuideResponseSecretUnavailable': { zh: '签名环境变量未设置', en: 'Signing environment variable is not set' },
  'schedules.collectorMode': { zh: '到点后', en: 'After trigger' },
  'schedules.collectorModeHint': {
    zh: '直接触发任务，或先运行脚本采集标准事件。',
    en: 'Start the task directly, or collect standard events first.',
  },
  'schedules.collectorDirect': { zh: '直接触发', en: 'Trigger directly' },
  'schedules.collectorScript': { zh: '脚本采集', en: 'Collector script' },
  'schedules.scriptCommand': { zh: '采集命令', en: 'Collector command' },
  'schedules.scriptCommandHint': {
    zh: '直接运行程序，不经过 shell；退出码 0 时读取 stdout 中的 JSON 事件。',
    en: 'Runs directly without a shell; exit code 0 queues JSON events from stdout.',
  },
  'schedules.scriptCommandPlaceholder': { zh: '如：node scripts/monitor.mjs', en: 'e.g. node scripts/monitor.mjs' },
  'schedules.scriptArgs': { zh: '命令参数', en: 'Arguments' },
  'schedules.scriptArgsHint': {
    zh: '每行一个参数，原样传入。',
    en: 'One argument per line, passed unchanged.',
  },
  'schedules.scriptArgsPlaceholder': { zh: '每行一个参数', en: 'One argument per line' },
  'schedules.scriptTimeoutMs': { zh: '执行超时（毫秒）', en: 'Timeout (ms)' },
  'schedules.scriptTimeoutHint': {
    zh: '超时后终止命令；默认 30000 毫秒。',
    en: 'Terminates the command on timeout; defaults to 30000 ms.',
  },
  'schedules.scriptCwd': { zh: '脚本工作目录', en: 'Script working directory' },
  'schedules.scriptCwdHint': {
    zh: '命令的工作目录；留空使用 daemon 当前目录。',
    en: 'Command working directory; empty uses the daemon directory.',
  },
  'schedules.scriptCwdPlaceholder': { zh: '留空则使用 daemon 工作目录', en: 'Empty uses the daemon working directory' },
  'schedules.titleTemplateLabel': { zh: '新任务标题模板', en: 'New task title template' },
  'schedules.titleTemplateHint': {
    zh: '默认值随来源、分组和每组处理方式变化。',
    en: 'The default follows the source, grouping, and group behavior.',
  },
  'schedules.titleTemplatePlaceholder': { zh: '默认值：{value}', en: 'Default: {value}' },
  'schedules.titleTemplateVarsLabel': { zh: '可用变量', en: 'Available variables' },
  'schedules.groupBehaviorLabel': { zh: '每组处理方式', en: 'Action per group' },
  'schedules.groupBehaviorHint': {
    zh: '每个组分别记录自己的任务。',
    en: 'Each group keeps its own task.',
  },
  'schedules.groupBehaviorFresh': {
    zh: '每次新建任务',
    en: 'Create a new task each time',
  },
  'schedules.groupBehaviorResume': {
    zh: '延续同一个任务',
    en: 'Continue the same task',
  },
  'schedules.whenBusyLabel': { zh: '忙时处理', en: 'Busy-run policy' },
  'schedules.whenBusyHint': {
    zh: '同一个组已有执行时，排队或跳过本次。',
    en: 'Queue or skip this event when the same group is already running.',
  },
  'schedules.whenBusyQueue': { zh: '排队，完成后继续', en: 'Queue until it finishes' },
  'schedules.whenBusySkip': { zh: '跳过本次', en: 'Skip this event' },

  // ── 新建/编辑表单 ──
  'schedules.nameLabel': { zh: '名字', en: 'Name' },
  'schedules.namePlaceholder': { zh: '如：竞品周报', en: 'e.g. Weekly review' },
  'schedules.whenLabel': { zh: '时间规则', en: 'Schedule' },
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
  'schedules.taskLabel': { zh: '新建任务模板', en: 'New task template' },
  'schedules.taskPlaceholder': {
    zh: '例如：整理 {{date}} 的竞品更新并输出简报。\n变量会在触发时替换；展开后可点击插入，留空时默认使用 {{name}}。',
    en: 'e.g. Summarize {{date}}\'s competitor updates as a brief.\nVariables are replaced on trigger; expand the editor to insert them, or leave empty to use {{name}}.',
  },
  'schedules.taskPlaceholderDirectory': {
    zh: '例如：处理 {{relativeDirectory}} 中发生变化的文件：{{files}}。\n变量会在触发时替换；展开后可点击插入，留空时默认使用 {{name}}。',
    en: 'e.g. Handle changed files in {{relativeDirectory}}: {{files}}.\nVariables are replaced on trigger; expand the editor to insert them, or leave empty to use {{name}}.',
  },
  'schedules.taskPlaceholderEvent': {
    zh: '例如：处理 {{eventType}} 事件 {{eventId}}，请求体为 {{payload}}。\n顶层字段 repo 写成 {{repo}}，嵌套字段写成 {{payload.commit.sha}}；展开后可点击插入，留空时默认使用 {{name}}。',
    en: 'e.g. Handle {{eventType}} event {{eventId}} with body {{payload}}.\nReference a top-level repo field as {{repo}} and a nested field as {{payload.commit.sha}}. Expand to insert variables, or leave empty to use {{name}}.',
  },
  'schedules.continueTaskLabel': { zh: '延续任务模板（可选）', en: 'Continuation template (optional)' },
  'schedules.continueTaskPlaceholder': { zh: '说明这次新增了什么，以及接下来要继续处理什么。', en: 'Describe what changed this time and what to do next.' },
  'schedules.continueTaskHint': { zh: '留空时沿用新建任务模板。', en: 'Empty reuses the new-task template.' },
  /**
   * ★ D428：原来那句是「可用变量点一下插入；缺值（如首次没有上次）替换成空。标题自己写，
   *   变量只给内容」——括号里的例子与「标题自己写」都是在解释机制。收成一句怎么用。
   */
  'schedules.varsHint': {
    zh: '点一下插入变量；目录触发提供文件变化字段，Webhook 和采集器提供事件类型、事件 ID。',
    en: 'Click to insert a variable; directory triggers expose file changes, while webhooks and collectors expose event type and event ID.',
  },
  'schedules.workDirMode': { zh: '工作目录', en: 'Work directory' },
  'schedules.workDirModeTriggerDirectory': {
    zh: '跟随事件目录',
    en: 'Follow event directory',
  },
  'schedules.workDirModeFixed': { zh: '固定工作目录', en: 'Fixed work directory' },
  'schedules.workDirModeAuto': { zh: '自动分配', en: 'Assign automatically' },
  'schedules.workDirModeFixedHint': {
    zh: '新任务在指定目录执行。',
    en: 'New tasks run in this directory.',
  },
  'schedules.workDirModeAutoHint': {
    zh: '每个新任务第一次开始执行时分配独立目录；延续任务沿用原目录。',
    en: 'Each new task gets its own directory when it first starts; continued tasks keep the original directory.',
  },
  'schedules.workDirModeTriggerDirectoryHint': {
    zh: '新任务使用事件对应的目录；延续任务沿用原任务已绑定的目录。',
    en: 'New tasks use the event directory; continued tasks keep their bound directory.',
  },
  'schedules.workDirModeSwitchHint': {
    zh: '切换工作目录方式不会移动已有任务。',
    en: 'Changing the work directory mode does not move existing tasks.',
  },
  'schedules.workDirFixedPlaceholder': { zh: '输入或选择目录', en: 'Enter or choose a directory' },
  'schedules.workDirAutoOnFirst': {
    zh: '首次执行时自动分配',
    en: 'Assigned when the task first runs',
  },
  'schedules.executorLabel': { zh: '执行者', en: 'Executor' },
  'schedules.executorHint': {
    zh: '触发后由所选智能体执行，或启动所选编排。',
    en: 'Runs the selected agent or starts the selected workflow.',
  },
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
  'schedules.updateTitle': { zh: '编辑触发器', en: 'Edit trigger' },
  'schedules.createTitle': { zh: '新建触发器', en: 'New trigger' },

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
  'schedules.traceDetected': { zh: '已检测', en: 'Detected' },
  'schedules.traceStable': {
    zh: '组稳定（等待 {seconds} s）',
    en: 'Group stable ({seconds} s wait)',
  },
  'schedules.traceScan': { zh: '扫描 {ms} ms', en: 'Scan {ms} ms' },
  'schedules.traceListener': { zh: '系统文件监听', en: 'OS file watch' },
  'schedules.traceAccepted': { zh: '通过去重', en: 'Dedupe passed' },
  'schedules.traceDuplicatePending': {
    zh: '重复事件：仍在待处理队列',
    en: 'Duplicate: still pending',
  },
  'schedules.traceDuplicateProcessed': {
    zh: '重复事件：此前已处理',
    en: 'Duplicate: already processed',
  },
  'schedules.traceAttempt': { zh: '第 {n} 次尝试', en: 'Attempt {n}' },
  'schedules.traceDispatch': {
    zh: '投递 {ms} ms',
    en: 'Dispatch {ms} ms',
  },
  'schedules.required': { zh: '必填', en: 'required' },
  'schedules.createdToast': { zh: '触发器已保存', en: 'Trigger saved' },
  'schedules.deletedToast': { zh: '触发器已删除', en: 'Trigger deleted' },
  'schedules.triggeredToast': { zh: '已触发，任务在「任务」页查看', en: 'Triggered — see it in Tasks' },
  'schedules.checkedToast': {
    zh: '已检查；组稳定后才会触发任务',
    en: 'Checked; the task starts only after the group settles',
  },
  'schedules.updatedToast': { zh: '已更新', en: 'Updated' },
}
