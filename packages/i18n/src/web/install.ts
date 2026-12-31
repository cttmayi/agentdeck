import type { TextCatalog } from '../text.ts'

/**
 * skill 安装：`apps/web/src/lib/skill-catalog.ts`（目录条目该显示什么动作）
 * 与 `apps/web/src/lib/skill-install.ts`（安装结果的说明、错误码的下一步建议）。
 *
 * ⚠️ 这两份文案原来长在**库层**（`catalogEntryState()` 的 `label` / `hint`、
 *    `describeInstall()` / `installErrorHint()` 拼出来的句子）。库层不知道当前
 *    界面语言，所以现在改由库层产出**键 + 插值**，界面用 `$t(id, params)` /
 *    `tx(id, params)` 渲染（那两个函数在 `apps/web/src/lib/i18n.ts`）。
 *
 * ⚠️ zh 的值改之前先看一眼**有没有东西钉着它**：中文是默认语言，既有测试、布局
 *    探针与文档都引用它。⚠️ 但"与迁移之前逐字一致"**不再是判据**（2026-09 的文案
 *    改写把那批文字按"这句话是给谁看的"重写了一遍：去掉开发口径、机器取值与
 *    markdown 残留）。有引用就一起改，没有就按读者改。
 *
 * ⚠️ 过渡成员已经删掉了（D39 收尾）：`CatalogEntryState.label` / `.hint`、
 *    `describeInstall()` / `installErrorHint()`、以及它们里面那份固定的 `zh` 渲染器。
 *    现在这条链上**只有一份中文**——就是下面这些词条，库层只产出键 + 插值。
 */
export const installText = {
  // ── ★ 安装页（2026-12，使用者立项）：装技能和智能体的独立一页 ──────
  // 页面标题（顶栏页名是 shell.navInstall「安装」；这里的是那一页自身的可读名）。
  'install.title': { zh: '安装技能与智能体', en: 'Install skills and agents' },
  // ★ 大页签：先选**装什么**（两条接口、两个库，是最该分清楚的一件事）。
  'install.tabSkills': { zh: '技能', en: 'Skills' },
  'install.tabAgents': { zh: '智能体', en: 'Agents' },
  'install.typeSkill': { zh: '技能', en: 'Skill' },
  'install.typeSkillPack': { zh: '技能包', en: 'Skill pack' },
  'install.typeAgent': { zh: '智能体', en: 'Agent' },
  'install.chooseSource': { zh: '选择安装来源', en: 'Choose an install source' },
  'install.tabCatalog': { zh: '从目录安装', en: 'Install from catalog' },
  'install.sourceCatalogHint': {
    zh: '本地清单与远端目录',
    en: 'Local list and remote directory',
  },
  'install.sourceLinkHint': {
    zh: '粘贴 GitHub 地址或本机包目录',
    en: 'Paste a GitHub URL or local package folder',
  },
  'install.sourceFilter': { zh: '筛选目录来源', en: 'Filter catalog sources' },
  'install.sourceAll': { zh: '全部', en: 'All' },
  'install.sourceLocal': { zh: '本地清单', en: 'Local list' },
  'install.sourceRemote': { zh: '远端目录', en: 'Remote directory' },
  'install.remoteSettings': { zh: '远端目录设置', en: 'Remote directory settings' },
  'install.catalogLoading': { zh: '正在刷新…', en: 'Refreshing…' },
  'install.catalogRefresh': { zh: '刷新目录', en: 'Refresh catalog' },
  'install.remoteFileCount': { zh: '{count} 个支持文件', en: '{count} support files' },
  'install.remoteAgentContents': {
    zh: '{skills} 个技能 · {subagents} 个子智能体',
    en: '{skills} skills · {subagents} subagents',
  },
  'install.managedHint': { zh: '已经装好的技能在技能页管理。', en: 'Manage installed skills on the Skills page.' },
  'install.tabLink': { zh: '链接 / GitHub / 包目录', en: 'Link / GitHub / package folder' },
  'install.openSkills': { zh: '管理已安装的技能', en: 'Manage installed skills' },
  'install.linkHint': {
    zh: '粘贴 GitHub 地址，或指向已有技能目录；本机工具目录里的技能请到「技能 → 本机目录里的技能」收进。',
    en: 'Paste a GitHub address or point to an existing skill folder. To import skills found in local tool folders, use Skills → local tool folders.',
  },
  'install.catalogEmptySkills': { zh: '没有可安装的技能', en: 'No installable skills' },
  'install.catalogEmptyAgents': { zh: '没有可安装的智能体', en: 'No installable agents' },
  'install.catalogEmptyHint': {
    zh: '换个来源筛选，或直接粘贴链接 / 包目录安装。',
    en: 'Try another source filter, or paste a link or package folder instead.',
  },
  'install.goLinkAction': { zh: '从链接安装', en: 'Install from a link' },
  // ── 智能体实体包「检查更新」（2026-12）：实体包装过的条目才出现 ────
  // 只比不写：没变化 toast「已是最新」；有变化弹确认（列出三类差异）→ 覆盖重装。
  'install.agentCheckUpdate': { zh: '检查更新', en: 'Check for updates' },
  'install.agentCheckUpdateHint': {
    zh: '照来源再取一次，逐文件比包内容（只比不写；有变化会先问你）',
    en: 'Re-fetch the source and compare package contents (read-only; you will be asked before any change)',
  },
  'install.agentUpToDate': { zh: '「{name}」已是最新', en: '"{name}" is up to date' },
  'install.agentUpdateTitle': { zh: '「{name}」包内容有变化', en: '"{name}" has package changes' },
  'install.agentUpdateBody': {
    zh: '新增 {added} 个、改动 {modified} 个、删除 {removed} 个。\n{files}',
    en: 'Added {added}, modified {modified}, removed {removed}.\n{files}',
  },
  'install.agentUpdateApply': { zh: '覆盖重装', en: 'Reinstall' },
  // 安装成功但包里有些东西没落盘（memory.jsonl 本机专属、二进制被拒）——一行说清。
  'install.agentIgnoredNote': {
    zh: '装好了；没装进来：{list}',
    en: 'Installed; not included: {list}',
  },
  // ── 智能体手输来源（2026-12 拍板"可统一的都统一"：补上与技能页签同款入口）──
  'install.agentPathHint': {
    zh: '智能体包是一个目录：agent.json + instructions.md（+ skills/）。链接/路径指到那个目录。',
    en: 'An agent package is a directory: agent.json + instructions.md (+ skills/). Point the link/path at that directory.',
  },
  'install.agentNamePlaceholder': {
    zh: '留空 = 用包内 agent.json 的名字',
    en: 'empty = use the name in agent.json',
  },
  // ── 目录条目的按钮：四种动作各有各的字 ──────────────────────────────
  // 拆成"四个完整动作名"而不是"一个动词 + 一个版本号"：中文里 `更新` 能直接加版本
  // 变成 `更新到 1.1.0`，英文的 Update + to 也是同理，但**不能**指望两种语言都能
  // 这样拼，所以带版本号的那两条写死成完整句子（`install.actionUpdateTo`）。
  'install.actionInstall': { zh: '安装', en: 'Install' },
  'install.actionReplace': { zh: '替换本地同名', en: 'Replace local copy' },
  'install.actionInstalled': { zh: '已安装', en: 'Installed' },
  'install.actionUpdate': { zh: '更新', en: 'Update' },
  'install.actionUpdateTo': { zh: '更新到 {version}', en: 'Update to {version}' },
  'install.actionDowngradeTo': { zh: '退回 {version}', en: 'Roll back to {version}' },

  // ── 目录条目的说明：为什么是那个动作 ──────────────────────────────
  'install.foundInDir': {
    zh: '目录里有 {name} {version}，本地还没有。',
    en: 'The catalog has {name} {version}, and nothing is installed locally yet.',
  },
  /**
   * 目录里这条**没有版本号**（推荐清单取不到上游提交）时的两句话。
   * ⚠️ 别拿 `{version}` 硬套：那会渲染成一个空位（"目录里有 foo ，本地还没有"）。
   */
  'install.foundInDirNoVersion': {
    zh: '目录里有 {name}，本地还没有（这条没有版本号：取不到上游提交）。',
    en: 'The catalog has {name} and nothing is installed locally (no version for this one — the upstream commit could not be read).',
  },
  'install.replaceNoRemoteVersion': {
    zh: '本地已有一个同名的 {name}，而目录里这条也没有版本号（取不到上游提交）——所以无法判断是不是同一份内容。替换会用目录里的内容覆盖它。',
    en: 'A local {name} with the same name exists, and the catalog entry has no version either (the upstream commit could not be read), so we cannot tell whether it is the same content. Replacing overwrites it with the catalog copy.',
  },
  'install.replaceLocalHint': {
    zh: '本地已有一个同名的 {name}，但它没有版本信息（本机自建，或从路径/GitHub 装的）——所以无法判断是不是同一份内容。替换会用目录里的 {version} 覆盖它。',
    en: 'A local {name} with the same name already exists, but it carries no version information (built on this machine, or installed from a path/GitHub), so we cannot tell whether it is the same content. Replacing overwrites it with {version} from the catalog.',
  },
  'install.installedHint': {
    zh: '本地这份就是目录里的 {version}，目录里没有更新的版本。',
    en: 'The local copy is {version} from the catalog, and the catalog has no newer version.',
  },
  // ── ★ v2：智能体条目（没有版本概念，只有装 / 已装两态）──
  /**
   * 智能体没有版本（名字即身份，D164），所以这两句只说"装没装"，
   * 不说"同不同一份内容"。
   */
  'install.agentNotInstalledHint': {
    zh: '本机还没有「{name}」。',
    en: '{name} is not installed on this machine yet.',
  },
  'install.agentInstalledHint': {
    zh: '本机已装了「{name}」。',
    en: '{name} is already installed on this machine.',
  },
  'install.skillPackNotInstalledHint': {
    zh: '技能包「{name}」尚未安装；安装时会一次写入它的全部技能。',
    en: 'The skill pack "{name}" is not installed; installing writes all of its skills at once.',
  },
  'install.skillPackInstalledHint': {
    zh: '技能包「{name}」已安装。',
    en: 'The skill pack "{name}" is installed.',
  },
  // 两个版本号认不出新旧时**不猜大小**，把两个字符串都摆出来让人自己看。
  'install.updateUnknownHint': {
    zh: '本地 {local} → 目录 {remote}（这两个版本号不是 x.y.z 形式，无法判断新旧，请自行确认）。',
    en: 'Local {local} → catalog {remote} (neither is an x.y.z version, so the order cannot be determined — please check yourself).',
  },
  'install.updateHint': {
    zh: '本地 {local} → 目录 {remote}。',
    en: 'Local {local} → catalog {remote}.',
  },
  // 降级不许说成"更新"：这里逐字保留那句"点下去是往回退"。
  'install.downgradeHint': {
    zh: '本地 {local} 比目录里的 {remote} 更新。点下去是往回退，不是更新——确认这是你要的。',
    en: 'The local {local} is newer than {remote} in the catalog. Clicking goes backwards, not forwards — make sure that is what you want.',
  },

  // ── 安装结果的说明（`describeInstallMessages`）──────────────────────
  // 结果里可能有**一串** name、**一串**被忽略的文件，所以列表由界面 join：
  // `{names}` / `{items}` 的值是数组，界面用下面这条分隔符连接（见
  // `skill-install.ts` 的 `renderInstallMessage`）。
  'install.installedList': { zh: '已安装 {names}', en: 'Installed {names}' },
  // 与 `agents.listSeparator` 同形同值，仍按"一个区域一份"单列：这里连接的是
  // skill name，那边连接的是动作名，语境不同，不跟着词表走。
  'install.listSeparator': { zh: '、', en: ', ' },
  // zh 没有前导空格（中文全角括号自带间隔），en 有——空格是**渲染结果的一部分**。
  'install.fromSource': { zh: '（来自 {source}）', en: ' (from {source})' },
  'install.ignoredList': { zh: '；没装进来：{items}', en: '; not installed: {items}' },
  'install.ignoredItem': { zh: '{path}（{reason}）', en: '{path} ({reason})' },
  'install.skipped': { zh: '；跳过 {name}：{reason}', en: '; skipped {name}: {reason}' },
  'install.noChange': { zh: '没有任何改动', en: 'Nothing changed' },
  // ★ 下面两条是**只有括号**的词条（括号里装的是 daemon 给的值，值本身不翻译）。
  //   为什么要单独两条：`install.ignoredItem` 把路径包在句子里面，而界面上那处
  //   路径要用 `<code>` 包住（等宽字体）——想复用那条词条就得把 `<code>` 从标记里
  //   拿掉，等于为了词表改渲染结构。全角括号一旦写死在标记里，英文界面里就会冒出
  //   中文标点（这正是 D39 要消掉的那类"一半中文"）。
  'install.errDetail': { zh: '（{detail}）', en: ' ({detail})' },
  'install.ignoredReason': { zh: '（{reason}）', en: ' ({reason})' },

  // ── 安装失败时"那我该怎么做"（按错误码给）────────────────────────
  // 错误码本身（`blocked_host`…）是契约值，不翻译；翻译的是**下一步的建议**。
  'install.errBlockedHost': {
    zh: '只支持 GitHub 的公开仓库链接。本机上的技能请改用「本地目录」并填绝对路径。',
    en: 'Only public GitHub repository links are supported. For a skill on this machine, use "local directory" and enter an absolute path instead.',
  },
  'install.errRateLimited': {
    zh: 'GitHub 匿名访问有每小时 60 次的限制。等一会儿再试；或者先设好 AGENTDECK_GITHUB_TOKEN 这个环境变量，再启动本机 daemon。',
    en: 'Anonymous GitHub access is capped at 60 requests per hour. Wait a while and retry, or set the AGENTDECK_GITHUB_TOKEN environment variable and start the local daemon again.',
  },
  'install.errMissingSkillMd': {
    zh: '技能是一个目录，里面必须有 SKILL.md（大写）。请把链接/路径指到那个目录。',
    en: 'A skill is a directory, and it must contain SKILL.md (uppercase). Point the link/path at that directory.',
  },
  'install.errBadName': {
    zh: '标识只能用小写字母、数字与连字符。也可以自己指定一个。',
    en: 'An ID may only contain lowercase letters, digits and hyphens. You can also specify one yourself.',
  },
  'install.errNotFound': {
    zh: '检查路径/链接：仓库是否为私有、分支名与目录是否写对。',
    en: 'Check the path/link: whether the repository is private, and whether the branch name and directory are correct.',
  },
  'install.errTooLarge': {
    zh: '技能应当是少量文本文件。请精简后再装。',
    en: 'A skill should be a small number of text files. Trim it down and install it again.',
  },
} as const satisfies TextCatalog
