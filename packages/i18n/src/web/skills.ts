import type { TextCatalog } from '../text.ts'

/**
 * Skills 视图：`apps/web/src/views/Skills.svelte`（列表 + 安装抽屉）。
 *
 * ⚠️ 分文件的依据是**代码结构**（一个区域一份），所以"界面上那句话在代码哪儿"
 *    是直接的：看到 `skills.install` 就知道去 `Skills.svelte` 找调用点。
 *
 * ⚠️ zh 的值改之前先看一眼**有没有东西钉着它**：中文是默认语言，既有测试、布局
 *    探针与文档都引用它。⚠️ 但"与迁移之前逐字一致"**不再是判据**（2026-09 的文案
 *    改写把那批文字按"这句话是给谁看的"重写了一遍：去掉开发口径、机器取值与
 *    markdown 残留）。有引用就一起改，没有就按读者改。
 *
 * ⚠️ 被 `<strong>` 拆开的句子按 `…Before` / `…Strong` / `…After` 分段（标记里的
 *    粗体结构原样保留）：分段值里的空格与标点是**渲染结果的一部分**，拼接后必须
 *    与原来那句一字不差。
 */
export const skillsText = {
  /*
   * ⚠️ D333：这六条原来住在 `crystallize.ts`（沉淀页的词条包）里，但**使用者一直是技能页**
   *   ——「我提炼的 / 安装的」分组标题、名字下面那行小字、历史栏的「新增 / 修改 / 删除」。
   *   沉淀退场时不能把它们跟着删掉，所以搬到这里（改名前缀 `crystallize.` → `skills.`）。
   */
  'skills.changeAdded': { zh: '新增', en: 'added' },
  'skills.changeModified': { zh: '修改', en: 'modified' },
  'skills.changeDeleted': { zh: '删除', en: 'deleted' },
  'skills.groupMine': { zh: '我提炼的', en: 'Mine' },
  'skills.groupInstalled': { zh: '安装的', en: 'Installed' },
  /** D266：这条技能是提炼出来的（名字下面那行小字用；分组标题另有 `groupMine`）。 */
  'skills.mineBadge': { zh: '我提炼的', en: 'mine' },
  /**
   * ⚠️ 这里**原有一个 `skills.title`**（= 侧栏那一项的写法），2026-09 改版时删了：
   *    页名现在由顶栏显示，而顶栏与侧栏**共用同一个词条**（`shell.navSkills`，
   *    见 `apps/web/src/lib/view.ts` 的 `VIEW_TITLE_KEYS`）。留着它就等于同一句话
   *    有两个来源，改一处不会报错，只会让两处慢慢不一样。
   *    同一次删掉的还有主区里那行重复的 `<h2>Skills</h2>`。
   */
  /**
   * ★★ D222（使用者要求删掉技能页那段导语）：`skills.headIntro` / `headStrongBody` /
   *    `headStrongFiles` / `headOutro` **四条一起删了**。
   *
   * 那段话的历史：它原本列的是 skill 的"三要素"（审核标准 + 判决结构引用 + 允许执行的
   *   动作子集）；D37 / D40 把后两样搬走之后，它改成"skill 是资料包（正文 + 支持文件），
   *   另外两样住在审核者 / 智能体组身上"。而**那两样到 2026-11 也退场了**
   *   （D122–D129：审核、判决、动作、智能体组全下线）⇒ 这段文字在指不存在的东西。
   * 现在页面**直接从面板头开始**（「已安装的技能 · N 个」，D219 加的那行头），
   *   那行头已经说清"这块是什么"。词条没人用就一起删，不留死接口。 */
  /*
   * ⚠️ 2026-12：`skills.install`（「安装技能」，曾是这一页顶栏的主操作）与
   *   `skills.backToList`（「← 返回技能列表」，曾是安装面板的返回入口）随安装
   *   面板一起搬到**独立一页**（`Install.svelte`）后没有使用者了，词条删除——
   *   那页自己的标题与页签词条在 `install.ts`（`install.title` / `tabSkills` /
   *   `tabAgents`）。
   */
  // 技能、智能体、编排、触发器四页共用平台管理者入口；目标由调用方传入。
  'skills.aiDraftAction': { zh: 'AI 生成…', en: 'Generate with AI' },
  /*
   * ⚠️ 这里原来有 `skills.dirHint`（「目录」那一节的说明）——D264 起展开行**直接就是目录树**，
   *   没有再折一次的题头，那句说明也就没了去处；词条随界面一起删（死词条有测试盯着）。
   */

  'skills.tabRemote': { zh: '从远端目录安装', en: 'Install from the remote catalog' },
  /*
   * ★ 第一个页签（2026-12 使用者拍板：清单排第一、作为默认）：一份**仓库自带**的
   *   JSON 清单，每条写一个安装方法（GitHub 链接或本地路径）。它**不需要**远端服务、
   *   同步工具或登录——点一下由 daemon 现去取。
   *   ⚠️ 2026-12 按使用者要求从「从本地清单安装」改短成「从清单安装」——清单
   *     （catalog v2 起是实体目录）已经不"本地"独占了，页签名不该带那个限定。
   */
  'skills.tabList': { zh: '从清单安装', en: 'Install from the list' },
  'skills.pathLabel': {
    zh: '本地目录的绝对路径，或 GitHub 链接',
    en: 'Absolute path of a local directory, or a GitHub link',
  },
  'skills.sourcePlaceholder': {
    zh: 'https://github.com/owner/repo/tree/main/skills/foo 或 /Users/me/dev/my-skill',
    en: 'https://github.com/owner/repo/tree/main/skills/foo or /Users/me/dev/my-skill',
  },
  'skills.pathHintBefore': { zh: '指向的目录里', en: 'The target directory ' },
  'skills.pathHintStrong': { zh: '必须有 SKILL.md', en: 'must contain SKILL.md' },
  'skills.pathHintMid': {
    zh: '（大写）——技能就是靠「目录里有它」被 CLI 发现的，没有它装进来也不会生效，所以会当场拒绝。同目录下的其它文本文件会作为',
    en: ' (uppercase) — that is how the CLI discovers a skill, and without it the install would not take effect, so it is rejected on the spot. Other text files in the same directory are installed as ',
  },
  'skills.pathHintSupportStrong': { zh: '支持文件', en: 'support files' },
  'skills.pathHintAfter': {
    zh: '一起装上（二进制会被跳过并列出）。',
    en: ' along with it (binaries are skipped and listed).',
  },
  /**
   * ⚠️ 这里原来直接写着 `slug`（2026-09 改写）：那是我们自己代码里的叫法，界面上
   *    一律说「标识」——它在这一页就是"这条 skill 叫什么名字"。
   */
  'skills.nameLabel': { zh: '名字（留空则用目录名）', en: 'Name (empty = use the directory name)' },
  'skills.colName': { zh: '技能', en: 'Skill' },

  'skills.remoteUnavailable': { zh: '远端不可用：{error}', en: 'Remote unavailable: {error}' },
  'skills.remoteDownBefore': { zh: '远端目录在', en: 'The remote catalog runs in ' },
  'skills.remoteDownStrong': { zh: '另一个进程', en: 'another process' },
  'skills.remoteDownAfter': {
    zh: '上（默认 127.0.0.1:4518）。它没起来不影响本机——也可以直接用左边那个页签从 GitHub 或本地路径装。',
    en: ' (default 127.0.0.1:4518). It being down does not affect this machine — you can also use the tab on the left to install from GitHub or a local path.',
  },
  'skills.notSignedIn': { zh: '还没有登录远端账号。', en: 'You are not signed in to the remote account yet.' },
  'skills.notSignedInHint': {
    zh: '目录是公开的，但登录后才会用你的账号去取。登录完成后会自动回到这里并重新加载；也可以直接用「从路径 / GitHub 安装」。',
    en: 'The catalog is public, but it is fetched with your account only once you sign in. You will return here and reload automatically after signing in; or just use "Install from a path / GitHub".',
  },
  'skills.goSignIn': { zh: '去登录', en: 'Sign in' },
  /**
   * ★★ D460：那颗「刷新」是安装清单**唯一**的重取入口（进页取一次，切页签不取）。
   * ⚠️ D461（使用者："去掉『清单来自仓库的 data/catalog/skills.json』……这些说明文字"）：
   *   与它配套的那句"清单从哪来"删掉了——清单从哪儿取不是使用者要读的信息。
   */
  'skills.listRefresh': { zh: '刷新', en: 'Refresh' },
  'skills.listRefreshing': { zh: '刷新中…', en: 'Refreshing…' },
  'skills.colVersion': { zh: '版本', en: 'Version' },
  'skills.colSummary': { zh: '说明', en: 'Summary' },
  /*
   * ★★ D452（使用者："去掉「本地」列"）：这里原来有三条只服务那一列的词条
   *   （`colLocal` / `installedVersion` / `installedNoVersion`），随列一起删。
   *   "装没装、要不要更新"由动作按钮那一列说（`catalogEntryState` 给键：
   *   安装 / 替换 / 更新 / 已是最新）——两处各说一遍，迟早对着同一行说不同的话。
   */

  /**
   * ⚠️ 这里原来有三条只服务那一块"允许这个 skill 触发的动作"的词条
   *    （`actionsLegend` / `actionsHintBefore` / `actionsHintAfter`）：那块 UI 随
   *    D40 收口整块删掉了——动作权限是审核者的能力，装 skill 不再收它，所以给那段
   *    勾选写的说明也一并删掉（留着就是"界面上没有、词表里还在"的死词条）。
   */
  'skills.overwriteLabel': {
    zh: '允许替换同名的技能（会覆盖已有那个的内容）',
    en: 'Allow replacing a skill with the same name (this overwrites the existing one)',
  },
  'skills.pathFootHint': {
    zh: '填好上面的来源，点右下角「检查并安装」。',
    en: 'Fill in the source above, then click "Check and install" at the bottom right.',
  },
  'skills.remoteFootHint': {
    zh: '选一个条目，点它右侧的按钮把它装进来。',
    en: 'Pick an entry and click the button on its right to install it.',
  },

  // ── 本地清单（第三个页签）──
  /*
   * ⚠️ D428：安装面板底部这三条页脚提示（`pathFootHint` / `remoteFootHint` / `listFootHint`）
   *   里的 `listFootHint` 是一条**操作说明写成句子**的典型：分组怎么展开、按钮在右边、
   *   装的时候现去 GitHub 取。删它——同族的另外两条（`pathFootHint`/`remoteFootHint`）
   *   留着，因为它们说的是各自的输入框要填什么。
   */
  /**
   * 类别名（分组折叠区的标题）。
   *
   * ★ 类别 id 是**清单里的机器值**（英文，如 `software`）——它一个字都不翻，翻译只
   *   加在这些标签上（D39）。清单里出现了这里没有的 id 时，界面**原样显示那个 id**
   *   （显示一个英文 id 好过显示一片空白），所以这几个键只管"认得的"那些。
   * ★ emoji 与文字一起放在值里（两种语言同一份）：它只是个视觉锚点，不翻译。
   */
  'skills.catSoftware': { zh: '🧑💻 软件开发 & 工程', en: '🧑💻 Software & engineering' },
  /*
   * ★★ D456：`docs` 的组名从「文档 & 数据处理」收紧成「文档 / 表格 / PDF」——
   *   既然一条技能可以属于多个组（`pptx` 同时在 `docs` 与 `slides`），组名就该
   *   说清"这一组是按**文件格式**列的"，而不是笼统的"文档类"。这样 `pptx` 出现在
   *   两个组里读起来才不矛盾：一组是"它是 Office 格式"，一组是"它是拿来讲的"。
   */
  'skills.catDocs': { zh: '📄 文档 / 表格 / PDF', en: '📄 Docs / sheets / PDF' },
  'skills.catSlides': { zh: '🎞️ 幻灯片 & 演示', en: '🎞️ Slides & decks' },
  'skills.catResearch': { zh: '🔍 调研 & 分析', en: '🔍 Research & analysis' },
  'skills.catPlanning': { zh: '📊 项目管理 & 规划', en: '📊 Planning & project management' },
  'skills.catPersona': { zh: '🧑 角色蒸馏 & 人格模拟', en: '🧑 Persona & role-play' },
  'skills.catWriting': { zh: '✍️ 写作、创意 & 媒体', en: '✍️ Writing, creative & media' },
  'skills.catSecurity': { zh: '🛡️ 安全 & 运维', en: '🛡️ Security & ops' },
  /** ★★ D456：视觉与品牌单独成组（画布设计 / 品牌规范 / 主题工厂）。 */
  'skills.catVisual': { zh: '🎨 视觉与品牌', en: '🎨 Visual & brand' },
  'skills.catOther': { zh: '📦 其它', en: '📦 Other' },
  'skills.listEmpty': { zh: '本地清单里没有条目', en: 'The local list has no entries' },
  'skills.listEmptyHint': {
    zh: '清单文件里现在没有可安装的条目（可能被改空了，或每一条都写得不合法）。',
    en: 'The list file has no installable entries right now (it may have been emptied, or every entry is invalid).',
  },
  /**
   * 清单**本身**坏掉（读不了 / 不是 JSON / 顶层格式不对）。
   * ⚠️ 与"清单是空的"必须分开：那是"读到了，里面就是没有"，这是"根本没读到"——
   *    两者的下一步完全不同（改清单内容 vs 修文件本身）。
   */
  'skills.listLoadFailed': { zh: '本地清单读不了：{error}', en: 'Could not read the local list: {error}' },
  /**
   * 清单里有条目**没**列出来（缺 url/path、主机不在白名单……）。
   * ⚠️ 必须说出来：静默跳过会让"我写了 12 条怎么只有 11 条"无从解释。
   */
  'skills.listSkipped': { zh: '没列出来的条目：{list}', en: 'Entries not listed: {list}' },
  'skills.listFootNote': {
    zh: '上面每一条右侧的按钮就是安装入口。清单是仓库自带的，改它即可增删条目。',
    en: 'The button on the right of each row above is the install entry point. The list ships with the repo; edit it to add or remove entries.',
  },

  'skills.failedTitle': { zh: '没有装上', en: 'Not installed' },
  'skills.installedTitle': { zh: '已安装', en: 'Installed' },
  'skills.noChangesTitle': { zh: '没有改动', en: 'No changes' },
  'skills.includedCount': { zh: '装进来 {count} 个文件：', en: 'Installed {count} file(s):' },
  'skills.ignoredHeading': { zh: '没装进来：', en: 'Not installed:' },
  'skills.source': { zh: '来源：{ref}', en: 'Source: {ref}' },
  'skills.installing': { zh: '正在检查并安装…', en: 'Checking and installing…' },
  'skills.installCheck': { zh: '检查并安装', en: 'Check and install' },
  'skills.remoteFootNote': {
    zh: '上面每一条右侧的按钮就是安装入口。',
    en: 'The button on the right of each row above is the install entry point.',
  },

  'skills.listTitle': { zh: '已安装的技能', en: 'Installed skills' },
  'skills.listCount': { zh: '{n} 个', en: '{n} total' },
  'skills.emptyTitle': { zh: '还没有技能', en: 'No skills yet' },
  'skills.emptyHint': {
    zh: '技能是执行者干活时参考的资料包（可安装、带版本、可带支持文件）。',
    en: 'A skill is a reference pack the executor consults while working (installable, versioned, optionally with support files).',
  },
  'skills.emptyInstallAction': { zh: '去安装技能', en: 'Install a skill' },
  /*
   * ⚠️ D428：这里原来有两段拼成的一句空态文案（`emptyAuditStrong`「判断依据不在这里」+
   *   `emptyAuditAfter`「——它写在**审核者**的「指令」里（智能体页 → 点开那个审核者）」）。
   *   审核者 2026-11 已退场（D122–D129）：这不只是话多，是把新用户指去看一个不存在的角色。
   *   两段一起删，空态只留「还没有技能 + 技能是什么」。
   */

  // ⚠️ 列头「技能」那条在文件更上面（`skills.colName`，D236 前叫 `colSlug`）。
  'skills.colSource': { zh: '来源', en: 'Source' },
  // ⚠️ D264：`skills.colFiles`（「文件」列）已删——文件数在展开后的目录树里就能看到。
  // ⚠️ 这里原来还有一条 `colAllowedActions`（列表里那一列动作）——那一列随
  //    "skill 不再带动作"一起去掉了。
  'skills.colUpdatedAt': { zh: '更新于', en: 'Updated' },
  /** 最后一列是按钮列、没有可见表头，读屏器用这个 aria-label（与工具页同一做法）。 */
  'skills.colActions': { zh: '操作', en: 'Actions' },
  /*
   * ★ D266：来源回到列表里了——但不再是徽标，而是**名字下面那行淡色小字**
   *   （`sourceLineOf()`）。这两句 + `skills.fromDir` 因此重新有用。
   */
  'skills.sourceLocal': { zh: '本机', en: 'Local' },
  'skills.sourceRemote': { zh: '远端', en: 'Remote' },
  /**
   * ⚠️ 这两个键名还带着 `Standard`，而它们按的其实是**这个 skill 的正文**
   *    （`SKILL.md` 展开/收起）。键名留着是为了少改一处调用点，**措辞必须准**：
   *    界面上写「看标准」会让人以为标准还住在 skill 里——D37 之后它就不在那儿了。
   */
  'skills.viewStandard': { zh: '看正文', en: 'View body' },
  'skills.collapseStandard': { zh: '收起正文', en: 'Hide body' },
  'skills.uninstallTitle': {
    zh: '卸载：有智能体仍挂载时会被拒绝，并列出挂载者',
    en: 'Uninstall: blocked while agents still use it; the blockers are listed',
  },
  // ★ 「卸载」/「卸载中…」不放这儿：`common.uninstall` / `common.uninstalling` 就是这两句，
  //   再写一份就有两个出处（改一处漏一处）。只有这句带说明的标题是本区域独有的。

  /*
   * ★ D429（使用者："技能页，安装的技能缺少一个更新按钮，目前只有卸载"）：
   *   「更新」= 照这条技能记录的来源再取一次，不一样就覆盖。
   *   ⚠️ 覆盖**不弹确认**（使用者定的："直接覆盖，用 toast 说一句"）——所以覆盖的
   *     代价只能写在按钮的 `title` 里（他手改过的那份会被来源那份盖掉，安装来的技能
   *     没有 git 历史可回）。这不是解释文字，是**后果**：D428 定的留字标准第一条。
   *   ⚠️ 两条回执都很短：一个说"已经是最新"，一个说"更新了 N 个文件"——数字是使用者
   *     唯一想核实的事（更新到底动了什么）。
   */
  'skills.update': { zh: '更新', en: 'Update' },
  'skills.updating': { zh: '更新中…', en: 'Updating…' },
  'skills.updateTitle': {
    zh: '从来源再取一次：来源那份会覆盖这里的（含你手改过的地方）',
    en: 'Fetch from source again: the source copy overwrites this one (including your edits)',
  },
  'skills.updateUpToDate': { zh: '「{slug}」已是最新', en: '"{slug}" is already up to date' },
  'skills.updated': { zh: '「{slug}」已更新（{n} 个文件）', en: '"{slug}" updated ({n} files)' },
  // ⚠️ D264：`skills.supportFiles`（附件列表的标题）已删——附件在目录树里，正文也在 SKILL.md 上。

  // ── 「本机目录里的技能」（D426：列表下方那一段，把别的 AI 工具那儿的 skill 收编进来）──
  /**
   * ★★ D426 使用者三句话定了这一段（原来是安装面板里的一个页签，那条整条删了）：
   *   · 「技能列表可以看到 ~/.agents/skills 下的 skill」⇒ 挪到主列表下方，同一屏；
   *   · 「可以设定可以看到哪些目录」⇒ 段头那几个目录勾；
   *   · 「智能体选择到这 3 个目录的 skill 后，自动复制到 .agentdeck 目录中
   *     （这样可以防止被删除）」⇒ 行上的「安装」；智能体页勾选后在保存时做同一件事。
   *
   * ⚠️ 库中已有同名的不列（使用者："agentdeck 下有同名，就不用显示其他目录下的内容了"）
   *   ⇒ 所以这里没有「已安装」那种半状态词条了（`skills.dirInstalled` 随之删掉）。
   */
  'skills.localSectionTitle': { zh: '本机目录里的技能', en: 'Skills in local tool folders' },
  /** 段头右侧的计数（与已安装表头那个 `· N 条` 同一句式）。 */
  'skills.localSectionCount': { zh: '{n} 个可装', en: '{n} installable' },
  /** 这几个目录里没有可装的（也包含"都装过了"——那一条已经进库、于是不在这儿）。 */
  'skills.localSectionEmpty': {
    zh: '这几个目录里没有可装的技能',
    en: 'No installable skills in these directories',
  },
  /** 同名在别的目录里也有一份：装的是**最近改过**的那一份，其余目录在悬停里。 */
  'skills.localAlsoIn': { zh: '另有 {count} 个目录里也有', en: 'Also in {count} other folder(s)' },
  /** 按钮上的悬停说明：装的是哪一份、会复制到我们自己的目录。 */
  'skills.localInstallTitle': {
    zh: '装进来：把 {dir} 复制到 AgentDeck 自己的技能目录（之后源目录删了也不影响）',
    en: 'Install: copy {dir} into AgentDeck’s own skills folder (later removal of the source does not affect it)',
  },
  /** 这一段表里"目录"那一列的列头（已安装表那几列没有"目录"这一列）。 */
  'skills.colLocalDir': { zh: '目录', en: 'Folder' },
  /** 这一段表里"修改时间"那一列的列头（已安装表用的是 `skills.colUpdatedAt`）。 */
  'skills.colUpdated': { zh: '修改于', en: 'Modified' },
  'skills.dirsToolClaude': { zh: 'Claude Code', en: 'Claude Code' },
  'skills.dirsToolCodex': { zh: 'Codex', en: 'Codex' },
  'skills.dirsToolAgents': { zh: 'AGENTS 约定目录', en: 'AGENTS convention' },
  /** 目录本身读不了（不存在 / 没权限）——说清是哪个目录、为什么。 */
  'skills.dirReadError': { zh: '这个目录读不了：{error}', en: 'This directory could not be read: {error}' },
  /** 一条待安装技能的按钮。 */
  'skills.dirInstall': { zh: '安装', en: 'Install' },
  /** 看到却没列出来的东西（没有 SKILL.md、太深、解析不了…），带原因。 */
  'skills.dirsSkipped': { zh: '跳过：{list}', en: 'Skipped: {list}' },

  // ── 列表里"这条是从本地目录来的" ──
  // ── 历史（git 版本管理，P2）────────────────────────────────────────
  //
  // 只有「我提炼的」技能有历史（安装来的是外部内容，重新装就行）；系统没有 git
  // 也是**正常状态**（设计 §7.3.1）——所以"没有历史"与"版本管理没启用"是两句
  // 必须分开的话：合成一句会让使用者去装 git，而他的技能其实只是还没沉淀过。
  'skills.historyTitle': { zh: '历史（git）', en: 'History (git)' },
  'skills.historyLoading': { zh: '正在读历史…', en: 'Reading history…' },
  /* ★★ D428：原来写"每次沉淀/进化都会记一条"——沉淀 2026-11 已整条退场（D333）。 */
  'skills.historyEmpty': {
    zh: '还没有历史——这条技能入库之后，每次改动会记一条',
    en: 'No history yet — every change after install records one entry',
  },
  'skills.historyOff': { zh: '版本管理未启用：{reason}', en: 'Versioning off: {reason}' },
  'skills.historyPickHint': {
    zh: '选一条看那一版改了什么（对比它的上一版）',
    en: 'Pick a commit to see what changed in it',
  },
  'skills.historyFirstVersion': { zh: '这一版是首次入库（全部新增）', en: 'First commit (all added)' },
  'skills.historyNoChanges': { zh: '与上一版一字不差', en: 'Identical to the previous version' },
  'skills.historyChanges': { zh: '相对上一版：{n} 个文件', en: 'vs previous: {n} files' },
  'skills.historyCompareFailed': { zh: '对比没算出来：{reason}', en: 'Compare failed: {reason}' },
  /**
   * 名字下面那一行的格式（D266）：**`来源: <值>`**，值是来源标识（`mine:…` / `github:…` /
   * 本地目录路径），没有标识时退回「本机 / 远端 / 我提炼的」。
   */
  /*
   * ⚠️ D430：原来这里有一条 `skills.sourceLine`（`来源: {value}`）——"来源"现在是表格的
   *   一列（表头写着「来源」），值里再拼一遍那两个字就是同一件事说两遍。删。
   */

  // ── 命令式文案：toast / confirm / 就地错误（事件回调里用 `tx`）──
  'skills.errEmptySource': {
    zh: '请填一个本地目录的绝对路径，或一个 GitHub 链接。',
    en: 'Enter an absolute path of a local directory, or a GitHub link.',
  },
  'skills.errNoRemoteEntry': { zh: '远端目录里没有 {slug}', en: 'No {slug} in the remote catalog' },
  /** 目录里是精选推荐（2026-10：推荐清单），不是投稿目录。 */
  /*
   * ⚠️ D428：这里原来有一条 `remotePickedNote`（"目录里是维护者核过来源的推荐项；每条都
   *   写着它的原始 GitHub 来源…"）。它是**解释这个页签是什么**的一句话，而表格里本来就有
   *   「来源」那一列。删。
   */
  /**
   * 目录里现在没有条目。
   * ⚠️ 与"远端不可用""未登录"**必须分开**：那是"没拉到 / 没问到"，这是
   *    "问到了，目录里就是空的"——三者的下一步不同。
   */
  /**
   * 「内容不完整」：维护者在清单里声明了 exclude，所以有几个文件**没有**装进来。
   * ⚠️ 必须在装之前就看得见——装了的东西少了零件而界面上不说，跑起来才知道。
   */
  'skills.remoteIncomplete': {
    // ⚠️ 说"项"而不是"个文件"：维护者写的排除图案可以是**整目录**（`docs/**`），
    //    那时被剪掉的是那一棵子树，报出来的也是目录。
    zh: '内容不完整：跳过了 {count} 项（清单里声明的排除）',
    en: 'Incomplete: {count} item(s) skipped (declared exclusions)',
  },
  'skills.remoteEmpty': { zh: '远端目录里现在没有条目', en: 'The remote catalog has no entries right now' },
  'skills.remoteEmptyHint': {
    zh: '维护者还没同步推荐清单（或清单是空的）。要装东西可以直接在上面那一栏填 GitHub 链接。',
    en: 'The maintainer has not synced the recommended list yet (or it is empty). You can install from a GitHub link in the tab above.',
  },
  'skills.confirmUninstallTitle': { zh: '卸载「{slug}」', en: 'Uninstall "{slug}"' },
  'skills.confirmUninstallBody': {
    zh: '工作目录里的技能副本会在下一次 run 开始时同步掉。',
    en: 'The copy in the working directory is synced away when the next run starts.',
  },
  'skills.uninstalled': { zh: '已卸载 {slug}', en: 'Uninstalled {slug}' },
  'skills.noteFailed': { zh: '失败：{code}', en: 'Failed: {code}' },

  // ── ★ v2：从本地清单装智能体（kind=agent 条目）──
  // ⚠️ 2026-12：`skills.listAgentSection`（清单页签里智能体段的小标题）随安装面板
  //   搬到独立一页后不再使用（智能体页签自己就是"智能体"），词条删除——那页的
  //   页签标题是 `install.tabAgents`。
  'skills.agentInstalled': { zh: '已安装智能体「{name}」', en: 'Agent "{name}" installed' },
  'skills.agentOverwritten': {
    zh: '已覆盖智能体「{name}」（记忆保留）',
    en: 'Agent "{name}" replaced (memory kept)',
  },
} as const satisfies TextCatalog
