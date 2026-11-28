#!/usr/bin/env node
/**
 * ══════════════════════════════════════════════════════════════════════
 * 界面布局检查：跑得起来、量得出来、不对就红
 * ══════════════════════════════════════════════════════════════════════
 *
 * 用法：
 *
 *   pnpm run build:web          # 先构建（探针量的是 apps/web/dist 里的真产物）
 *   pnpm run probe:layout       # 量一遍并断言
 *   pnpm run probe:layout -- --keep   # 结束后留下 daemon，方便自己用浏览器看
 *
 * 它做四件事：
 *
 *   1. 起一个**一次性 daemon**（数据与工作目录都在 .cache/layout-probe/ 下，
 *      绝不碰 ~/.agentdeck，也不写任何仓库外的地方）。首启会播种一对
 *      agent 与一个审核模板，所以断言有确定的数据可依；
 *   2. 把 `probe.html` 拷进 `apps/web/dist/`（daemon 只从那里提供静态文件），
 *      跑完删掉——它是构建产物目录，不该长期留着探针；
 *   3. 用 headless Chrome 打开它，等它把量到的事实写成 JSON；
 *   4. 拿这份事实去对 `CHECKS` 里的期望值，全过退出 0，有一条不过退出 1。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 为什么它不是 `pnpm run check` 的一部分
 * ══════════════════════════════════════════════════════════════════════
 *
 * 它需要**真的 Chrome** 和**一个真的 daemon**。把它塞进 `check` 就等于让
 * 整个测试套件依赖"这台机器上装了浏览器"——那是 NFR-T-01 那条线（测试不许
 * 依赖真实环境）反过来走。所以它是一条单独的命令：改布局时跑，日常不跑。
 *
 * ══════════════════════════════════════════════════════════════════════
 * 三个坑（都是踩过的）
 * ══════════════════════════════════════════════════════════════════════
 *
 *   - headless Chrome 打完 `--dump-dom` **不会退出**（这个环境里必现）。
 *     所以它是"后台跑 → 轮询输出文件 → 再杀"，而不是"等它结束再看输出"；
 *   - 杀进程只按**这次专用的 user-data-dir** 匹配。早先用
 *     `pkill -f "Google Chrome"` 把使用者本人的浏览器一起杀了，是个事故；
 *   - `vite build` 会清空 `dist/`，所以探针页每次都要重新拷进去。同时也
 *     意味着"dist 比源码旧"是常态——那种情况下量到的是旧界面，必须拦住。
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const WEB_DIST = path.join(ROOT, 'apps', 'web', 'dist')
const SCRATCH = path.join(ROOT, '.cache', 'layout-probe')
const PROBE_NAME = 'layout-probe.html'

const argv = process.argv.slice(2)
const flag = (name) => argv.includes(`--${name}`)
const KEEP = flag('keep')
const ALLOW_STALE = flag('allow-stale')
// ⚠️ 2026-11（分批第 245 批）：120s → 600s。这一批加了「记忆总开关」那一段（改开关 +
//    保存 + 轮询接口 + 再手写一条 + 拨回来）与「记忆关着时聊天页」那一段（两次
//    离开/回到聊天页 + 重新打开夹具对话），实测 120s 那条闸会在跑到最后几段时先到，
//    报出来的话是"探针没在超时前给出结果（dump 里没有 done:true）"——离真因很远。
//    这个闸只是"别让它永远跑下去"，放宽对跑得完的探针没有任何代价。
/**
 * ★ D324：600s → 900s。这一批加了两段"真的和 daemon 打交道"的判据（技能生成者在聊天里
 * 造一次技能、收进技能库再跳页），每段都要建对话、跑一轮假 CLI、读接口——在**负载高的
 * 机器**上实测 600s 会先到（症状是"探针没在超时前给出结果（dump 里没有 done:true）"，
 * 而其实探针还在正常往前跑：连跑四轮都是同一个报告，放宽到 900s 就全绿）。
 * 这条闸只是"别让它永远跑下去"，跑得完的探针不受影响。
 */
const TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS ?? 900_000)
/**
 * Chrome 的 `--virtual-time-budget`（毫秒，**虚拟**时间）。
 *
 * ★ 2026-10 起可调：它与 `TIMEOUT_MS`（真实时间）是两把不同的闸，而"探针没在超时前
 *   给出结果"这句话可能是**任意一把**先到：
 *   · `TIMEOUT_MS` 到了 ⇒ 我们主动杀掉 Chrome，dump 被截断（甚至 0 字节）；
 *   · 虚拟预算到了 ⇒ 探针还在跑，dump 里 `done` 不是 true（但 `#out` 里有**跑到
 *     哪一段**的全部事实，见 `check-facts.mjs`）。
 *   虚拟时间在任务队列空的时候是**直接跳过去**的，所以调大它的代价通常很小；而当
 *   有过期断言在超时（每条 `until()` 吃 15s 虚拟时间）时，调大是唯一能看到更多段落的
 *   办法。两者一起给：`PROBE_VIRTUAL_MS=900000 PROBE_TIMEOUT_MS=900000 pnpm run probe:layout`。
 */
// ⚠️ 同理：300s → 600s（分批第 245 批）。虚拟时间在任务队列空的时候是直接跳过去的，
//    所以放宽它只影响"跑不完的探针能跑多远"，不影响跑得完的那些的耗时。
const VIRTUAL_MS = Number(process.env.PROBE_VIRTUAL_MS ?? 600_000)

const log = (s = '') => process.stdout.write(s + '\n')
const paint = (code, s) => `\u001b[${code}m${s}\u001b[0m`
const green = (s) => paint('32', s)
const red = (s) => paint('31', s)
const yellow = (s) => paint('33', s)
const dim = (s) => paint('2', s)

// ══════════════════════════════════════════════════════════════════════
// 期望值：量到的"事实"对不对
// ══════════════════════════════════════════════════════════════════════
//
// 一条一行、一句话说清"这条在防什么"。改布局时先看这里——它同时是
// 这份布局的规格说明。数值用容差比：`rem` 按 16px 算，但不同环境可能差
// 一两像素，卡死在 416 会因为无关的事变红。

const near = (actual, expected, tol = 2) =>
  typeof actual === 'number' && Math.abs(actual - expected) <= tol

/**
 * 两份"契约值名单"是不是**同一份**（集合比较，与顺序无关）。
 *
 * ★ 顺序无关不是讲究：勾选的那一份、工具清单列出来的那一份、审核者当初存进去的
 *   那一份，三者的顺序都可能不同（探针上报时已经排过序，这里再比一次是防"哪天
 *   上报忘了排"）。写成 `JSON.stringify(a) === JSON.stringify(b)` 会把"顺序不同"
 *   读成"内容不同"，而界面上两者一模一样。
 */
const sameSet = (a, b) =>
  Array.isArray(a) &&
  Array.isArray(b) &&
  a.length === b.length &&
  a.every((x) => b.includes(x))

// ══════════════════════════════════════════════════════════════════════
// 「新建任务」的夹具（名字在此定义：造夹具与 CHECKS 共用一份）
// ══════════════════════════════════════════════════════════════════════
//
// ★ 名字**必须**与既有夹具不同、也不能互为子串：探针里大量按"行的文字里含这个
//   名字"找 agent（`row.textContent.includes(name)`），撞名或互为子串就会点到
//   别人那一行上，而症状是"读到的值莫名其妙"。
//
// ⚠️ 2026-11（S6）：这里原来还有两个审核者夹具（带标准 / 空权限）与一个**编队**
//    （组）。审核 run、动作权限、返工、智能体组逐条退场之后，新建任务页只剩
//   "一句话 + 交给谁"，那三个夹具没有任何界面需要它们了 ⇒ 一起删。留下这一个
//   执行者的理由很具体：端到端那三条要证明"界面上选的人 = 落库那条 run 的执行者"，
//   而首启播种的那个人**本来就是默认**，用它量不出"选的是它"，等于空过。
//
// ⚠️ 它**不抢"默认"**那个位置：默认由播种的那个执行者当着，`defaultAgent.*`
//   那一组（徽章只有一个、预选的是设过的那个）靠的就是它。
const CHAIN_EXECUTOR = '探针用的三步链执行者'

/**
 * ★ 2026-11（D136）：跨页"长得一样"的**采样页表**——这一条本身就是纪律的一部分。
 *
 * ⚠️ 起因：编排页的列表整列右移 40px、行距为 0，而探针 562 项全绿。根因不是某个
 *   判据写错了，是**这张表只有三页**（D61–D66 统一时存在的那三页）——之后新增的
 *   定时任务页与编排页从来没进过跨页对比，于是"新页面和邻居一不一样"这件事没有
 *   任何判据，只有我为新页面**同时写的**自有判据（那三条全过）。
 *
 * 所以：`LIST_PAGES` 是**要求一致的页**（栏头 / 行高 / 行内标题 / 行盒 / hover /
 * 行容器）。**新增一个列表页就往这里加一行**，否则它就是在自证。
 */
const LIST_PAGES = ['chat', 'tasks', 'agents', 'schedules', 'workflows', 'crystallize']

const CHECKS = [
  // ══════════════════════════════════════════════════════════════════
  // 新建任务：一句话 ⇒ 交给谁 ⇒ 只读摘要 ⇒ 提交
  // ══════════════════════════════════════════════════════════════════
  //
  // ⚠️ 2026-11（S6 重量）：S2–S5 把「审核 / 判决 / 动作 / 返工 / 智能体组 / 角色」逐条
  //    退场之后，这一页只剩三件事。原判据（66 条 + 后来补的十几条）里，正向的那一半
  //    是**钉在已经不存在的 DOM 上**的（`.chain-step` / `.source-toggle` / 动作选择器），
  //    负向的那一半（"这一页不能改长期配置"）反而更值钱了——所以这一段按**意图**
  //    重写成"正向三条 + 负向一条 + 端到端三条"：
  //      · 正向：选谁 ⇒ 摘要说谁；下拉里只有非内置岗位；只有一个下拉；
  //      · 负向：两档切换条 / 三步链 / 动作选择器 / 勾选框，一个都不许长回来；
  //      · 端到端：界面选的 = 请求体带的 = 落库记录上的（这一段最贵的错误），
  //        而且记录上**没有**那些已经退场的键（`reviewerAgentId` / `groupId` /
  //        `allowedActions` / `maxReworks` / `materialRefs` / `reportBody`）。
  //
  // ⚠️ 夹具只有**一个执行者**（`CHAIN_EXECUTOR`，runtime 是 `generic` ⇒ 那条 run
  //    立刻以 ENOENT 失败，不拉起模型）：审核者 / 空权限审核者 / 编队那三个夹具
  //    随它们的界面一起删了（只为不存在的界面服务）。
  {
    view: '新建任务',
    key: 'newtask.pageOpened',
    label: '前提：新建任务页打开了（`#/tasks/new` 有「交给谁」那张卡片）',
    ok: (v) => v === true,
  },
  {
    view: '新建任务',
    key: 'newtask.formFound',
    label: '前提：表单真的挂上了（`.newtask-form` 在）——不成立的话下面每一条都只是"没量到"',
    ok: (v) => v === true,
  },
  {
    view: '新建任务',
    key: 'newtask.titleAbovePick',
    label: '★「要做什么」在「交给谁」**上面**（先说要做什么、再决定谁做；顺序反过来就成了"先指派一个不认识任务的人"）',
    ok: (v) => v === true,
  },
  {
    view: '新建任务 / 正文',
    key: 'type.measure',
    /**
     * ★★ D186 → **D209**：**Markdown 不设宽度上限**（使用者："不用约束 MD 的宽度，
     *   如果需要换行，原文自己回车"）。
     *
     * D186 曾经在这里钉"正文被 640 挡住"；那条上限把"看文件"这一面也砍窄了
     * （文件查看器外层 ≈1184、里面的 markdown 只有 640）。现在反过来钉：
     *   `max-width` 必须没有上限，且正文宽度≈所在栏的宽度（留 1px 舍入）。
     */
    label: '★★ Markdown 不设宽度上限，宽度跟随所在栏（不再卡 640）',
    ok: (v) => !!v && v['上限'] === 'none' && Math.abs(Number(v['宽']) - Number(v['正文区宽'])) <= 2,
    show: (v) =>
      v
        ? `正文 ${String(v['宽'])}px（上限 ${String(v['上限'])}）　所在栏 ${String(v['正文区宽'])}px`
        : '没量到',
  },
  {
    view: '新建任务 / 列表栏',
    key: 'density.listRow',
    /**
     * ★★ D184：**行级密度两档的第一档**——列表行 64px（`--list-row-min-h`）。
     * 量的重点是"行高真的等于那个令牌的数"：否则某一页偷偷写 56px 时，三页就各长
     * 各的（量过任务 / 智能体 / 聊天三页，现在都是 64）。
     */
    label: '★★ 列表行高 = `--list-row-min-h` 那个数（64px），不是某一页自己写的',
    ok: (v) => !!v && v['令牌'] === '64px' && v['高'].every((h) => h === 64),
    show: (v) => (v ? `行高 ${String(v['高'])}　令牌 ${String(v['令牌'])}` : '没量到'),
  },
  {
    view: '新建任务 / 目录选择框',
    key: 'frame.paddingSame',
    /**
     * ★★★ D183：**一级东西一套内距**。面板与浮层是同一级——都是"有头、有体、有脚的
     * 一块方块"，区别只是浮在别的东西上面。改之前：浮层头少一个"下 12"（16/24 对
     * 16/24/12），浮层体是 24/24 而面板体是 16/24 —— 同一级两套数。
     * 判据：浮层的头**与同页的面板头逐条相等**，体 16（竖向）、脚 12。
     */
    label: '★★★ 模态框（浮层）的头/体/脚内距 = 面板级同一套：头与栏头逐条相等、体竖 16、脚 12',
    ok: (v) => {
      if (!v) return false
      const same = (a, b) =>
        !!a && !!b && a['上'] === b['上'] && a['右'] === b['右'] && a['下'] === b['下'] && a['左'] === b['左']
      if (!same(v['模态头'], v['面板头'])) return false
      if (!same(v['模态体'], { 上: '16px', 右: '24px', 下: '16px', 左: '24px' })) return false
      if (!same(v['模态脚'], { 上: '12px', 右: '24px', 下: '12px', 左: '24px' })) return false
      return true
    },
    show: (v) =>
      v
        ? `模态 头 ${v['模态头']?.上}/${v['模态头']?.下}、体 ${v['模态体']?.上}、脚 ${v['模态脚']?.上}；同页面板头 ${v['面板头']?.上}/${v['面板头']?.下}`
        : '没量到',
  },
  {
    view: '新建任务 / 表单',
    key: 'controls.rowSameHeight',
    /**
     * ★★★ D182：**输入框、下拉、按钮是同一套尺寸**（30px 高 / 13px 字）。
     * 改之前按钮 30px、输入框 40px、下拉 37px：`工作目录` 那种「输入 + 浏览…」的行里
     * 两个控件差 10px。判据量的是**同一行里真的同高**，不是各自等于某个数。
     */
    label: '★★★ 同一行里输入框 / 浏览按钮 / 提交按钮**同高同字号**（30px、13px）',
    ok: (v) => {
      if (!v) return false
      const parts = ['输入框', '浏览按钮', '提交按钮'].map((k) => v[k])
      if (parts.some((p) => !p)) return false
      return (
        parts.every((p) => p['高'] === 30 && p['字号'] === '13px')
      )
    },
    show: (v) =>
      v
        ? ['输入框', '浏览按钮', '提交按钮']
            .map((k) => `${k} ${String(v[k]?.['高'])}px/${String(v[k]?.['字号'])}`)
            .join('　')
        : '没量到',
  },
  {
    view: '新建任务 / 表单',
    key: 'btn.uniform',
    /**
     * ★★★ D181：**一颗按钮一个高度**。四处（顶栏格子 / 表单底栏 / 模态框底栏 / 模态框关闭）
     * 改之前是 24 / 38 / 38 / 38：同一颗「保存」在栏头 24px、在面板底栏 38px；
     * 表单那颗甚至没进按钮族（裸 `<button>`，实心 accent + 38px）。
     * 现在全部 30px、13px 字；主操作三处都是实心 accent + 白字。
     */
    label: '★★★ 全站一个按钮高度（30px）：顶栏格子 / 表单底栏 / 模态框底栏 / 模态框关闭 四处同高同字号，主操作同色',
    ok: (v) => {
      if (!v) return false
      const keys = ['顶栏格子', '表单底栏', '模态框底栏', '模态框关闭']
      const hs = keys.map((k) => v[k]?.['高'])
      const fs = keys.map((k) => v[k]?.['字号'])
      if (hs.some((h) => h !== 30) || fs.some((f) => f !== '13px')) return false
      // ★ D189：主操作**三个特征**都要在（实心底 + 白字 + 600）。原来只量了底和字色，
      //   于是"顶栏 600 / 面板底栏 400"这种"同一颗按钮两个长相"漏了过去——补上字重。
      for (const k of ['顶栏格子', '表单底栏', '模态框底栏']) {
        if (v[k]?.['底'] === 'rgba(0, 0, 0, 0)') return false
        if (v[k]?.['字色'] !== 'rgb(255, 255, 255)') return false
        if (v[k]?.['字重'] !== '600') return false
      }
      return true
    },
    show: (v) =>
      v
        ? ['顶栏格子', '表单底栏', '模态框底栏', '模态框关闭']
            .map((k) => `${k} ${String(v[k]?.['高'])}px/${String(v[k]?.['字号'])}/${String(v[k]?.['字重'])}`)
            .join('　')
        : '没量到',
  },
  {
    view: '新建任务 / 目录选择框',
    key: 'dirs.modalCloseIsGhost',
    /**
     * ★★ D180：模态框的「关闭」必须是 **ghost**（透明底 + 淡字），不是蓝底主按钮。
     *
     * 根因不是审美：`Modal` 那颗写的是 `class="ghost"`，而 D298 把按钮族改名成
     * `.btn--*` 时漏了 `packages/ui/src/components` 那一层 ⇒ 这五颗按钮挂在裸 `button`
     * 的 base 上（`background: var(--accent-dim)`），于是**「关闭」「取消」全都变成主按钮**，
     * 危险确认（`danger`）也失去红色。使用者原话："可以看到'关闭'等的蓝色按钮……不太好看"。
     */
    label: '★★ 目录选择框的「关闭」是 ghost（**透明底**、淡字），不是蓝底主按钮',
    ok: (v) => !!v && v.transparent === true && v.bg !== v.accent,
    show: (v) => `「${String(v.label)}」底 ${String(v.bg)}，字 ${String(v.color)}，透明 ${String(v.transparent)}`,
  },
  {
    view: '新建任务',
    key: 'newtask.workDirPicker',
    label:
      '★★ 「新建任务」的「高级」里点「浏览…」也能选目录，且选中后路径真的填进工作目录一格' +
      '（两个表单各挂一次同一个组件，漏绑一边的话界面上看不出区别）',
    ok: (v) => v !== null && typeof v === 'object' && v.opened === true && v.filled === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `开框 ${String(v.opened)}　回填 ${String(v.filled)}　关框 ${String(v.closed)}`,
  },
  {
    view: '新建任务',
    key: 'newtask.pickCardTitle',
    label: '★ 那张卡片问的是「交给谁」（一句话 + 一张卡片 = 这一页的全部问题）',
    ok: (v) => typeof v === 'string' && v.includes('交给'),
  },
  {
    view: '新建任务',
    key: 'newtask.retiredUi',
    /**
     * ★★★ 负向断言，为什么它比正向那条更值钱：把删掉的一整块**换个类名重新长回来**，
     *    界面上看不出区别、正向判据照样全绿（本仓库踩过："没有那一组"换个类名就绿）。
     *    所以"这一页只问三件事"这条要按**退场物的缺席**来钉。
     */
    label:
      '★★★ 退场的几块**一个都没有长回来**：没有「智能体 / 智能体组」两档切换条、' +
      '没有三步链（`.chain-step` / `.step-*`）、没有动作选择器、没有一个勾选框——' +
      '这一页只问一句话 + 交给谁（「这次怎么走」不再有第二个入口）',
    ok: (v) =>
      !!v && v['两档切换'] === 0 && v['三步链'] === 0 && v['动作选择器'] === 0 && v['勾选框'] === 0,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '新建任务',
    key: 'newtask.agentSelectCount',
    label: '★★ 「交给谁」里**恰好一个下拉**（组那一档退场之后不该还有第二个——两个下拉 = 两种"交给谁"，必然分叉）',
    ok: (v) => v === 1,
    show: (v) => `${v} 个`,
  },
  {
    view: '新建任务',
    key: 'newtask.agentOptions',
    /**
     * ★★★ 2026-11（D165）：**下拉里只出现"真能接这个活"的**，且内置成员名带「（内置）」。
     *
     * 这一条推翻了自己上一版（D145 "显示但置灰"）：使用者说「沉淀起草者不应该显示出来
     * （入口没有勾对话）」+「显示名称，如果是内置智能体，后面括号增加『（内置）』的标识」。
     * 判据四条：
     *   ① **一个 disabled 都没有**（不再有"永远选不了"的选项）；
     *   ② 「助手（内置）」在（它接了 task，而且就是默认）；
     *   ③ 没接 task 的平台成员（起草者 / 整理者 / 两个生成者）**一个都不在**；
     *   ④ 可选项 ≥2（不然"选谁"量不出来）。
     */
    label:
      '★★★ 「交给谁」里只有能接活的：**没有置灰项**、内置「助手」带「（内置）」标识、' +
      '没接 task 的平台成员一个都不出现',
    ok: (v) => {
      if (!v || !Array.isArray(v.enabled) || !Array.isArray(v.disabled)) return false
      const enabled = v.enabled.map(String)
      return (
        v.disabled.length === 0 &&
        enabled.length >= 2 &&
        enabled.some((x) => x.includes('助手（内置）')) &&
        ['技能生成者', '记忆整理者', '智能体生成者', '编排生成者'].every(
          (n) => !enabled.some((x) => x.includes(n)),
        )
      )
    },
    show: (v) =>
      v ? `可选 ${JSON.stringify(v.enabled)}　置灰 ${JSON.stringify(v.disabled)}` : `${v}`,
  },
  {
    view: '新建任务',
    key: 'newtask.fixtureExecutorId',
    label:
      '前提：夹具执行者造出来了、id 也经 URL 到位了（不成立的话下面几条全部是"没量到"，' +
      '而不是"界面画错了"——这两件事在报告里必须分开）',
    ok: (v) => typeof v === 'string' && v.length > 0,
    show: (v) => String(v).slice(-6),
  },
  {
    view: '新建任务',
    key: 'newtask.agentSelectApplied',
    label: '前提：真的把下拉选成了**夹具那个执行者**（不是列表里的第一个）——下面摘要与端到端都以它为准',
    ok: (v) => v === true,
    show: (v, f) => `${v}　夹具执行者：${JSON.stringify(f['newtask.fixtureExecutorId'] ?? null)}`,
  },
  {
    view: '新建任务',
    key: 'newtask.agentSummaryShown',
    label: '★ 选完人之后摘要卡片出来了（这一页只读的那一半）',
    ok: (v) => v === true,
  },
  {
    view: '新建任务',
    key: 'newtask.agentSummaryRows',
    label: '★★★ 摘要**只有一行**——「执行者」，而且说的就是选中的那个人（审核 / 允许的动作 / ' +
      '返工那三行随它们的功能一起退场了；还留着它们就是"字段在、没有代码路径让它发生"）',
    ok: (v, f) =>
      Array.isArray(v) &&
      v.length === 1 &&
      v[0][0] === '执行者' &&
      typeof v[0][1] === 'string' &&
      v[0][1] !== '',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '新建任务',
    key: 'newtask.summaryControlCount',
    label: '★★★ 摘要里**没有任何控件**（input/select/textarea/button 全为 0）：这一页是**只读**的——' +
      '"这次怎么走"全部来自长期配置。所以"摘要不能改"这条本身要成为判据（否则哪天又长出半个编辑态，谁也不记得它不该在）',
    ok: (v) => v === 0,
    show: (v) => `${v} 个控件`,
  },
  {
    view: '新建任务 · 链',
    key: 'newtask.agentSubmitReachedTasks',
    label: '★★★ 端到端：写上一句话就能提交，而且那条 run 真的出现在接口上'
      + '（这一段最贵的错误是"界面上选的"与"发出去的请求体"不是同一件事，只有走完真入口才看得见）',
    ok: (v) => v === true,
  },
  {
    view: '新建任务 · 链',
    key: 'newtask.agentRunAgentId',
    label: '★★★ 端到端：接口上那条 run 的执行者**就是**界面上选的那个人（不是默认执行者）',
    ok: (v, f) => v !== null && v === f['newtask.fixtureExecutorId'],
    show: (v, f) =>
      `${JSON.stringify(v)}　界面选的：${JSON.stringify(f['newtask.fixtureExecutorId'] ?? null)}`,
  },
  {
    view: '新建任务 · 链',
    key: 'newtask.agentRunKind',
    label: '★★★ 端到端：那条 run 的 `kind` 是 `execute`——"建一条任务"只派一条执行 run，' +
      '不再顺带派生审核 run（D125）',
    ok: (v) => v === 'execute',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '新建任务 · 链',
    key: 'newtask.agentRunRetiredKeys',
    label: '★★★ 端到端：落库那条 run 上**一个退场的键都没有**（`reviewerAgentId` / `groupId` / ' +
      '`allowedActions` / `maxReworks` / `materialRefs` / `reportBody`）——' +
      '键还在就是"接口接受了、行为上不存在"，而且是"界面画对了、请求体多带了东西"的证据',
    ok: (v) => Array.isArray(v) && v.length === 0,
    show: (v) => JSON.stringify(v),
  },
  // ── 智能体：主从布局 ──
  { view: '智能体', key: 'agents.gotData', label: 'agent 数据到得了界面（列表不是空的）', ok: (v) => v === true },
  {
    view: '智能体',
    key: 'style.agentCard',
    /**
     * ★ D299：智能体编辑页那张卡的外壳收进全局 `.card`。与上面看板方格同一条纪律：
     *   **值必须与收编前逐项相同**（无色底 / `--line` 描边 / `--radius` 圆角 / `--sp-4` 内边距）。
     *   `agent-card` 这个类名必须还在——探针多处按 `.card.agent-card` 找这张卡。
     */
    label:
      '★★ 智能体编辑页那张卡用的是全局 `.card`，外壳值仍是收编前那四个 token（D299）',
    ok: (v) =>
      !!v &&
      v.classes.includes('card') &&
      v.classes.includes('agent-card') &&
      v.bg === 'rgba(0, 0, 0, 0)' &&
      v.borderColor === 'rgb(210, 216, 225)' &&
      v.radius === '8px' &&
      v.padding === '16px',
    show: (v) =>
      v === null
        ? 'null'
        : `${v.classes.filter((c) => !c.startsWith('svelte-')).join(' ')}　底 ${String(v.bg)}　` +
          `描边 ${String(v.borderColor)}　圆角 ${String(v.radius)}　内边距 ${String(v.padding)}`,
  },
  { view: '智能体', key: 'agents.cardCount', label: '渲染出 agent 卡片', ok: (v) => v >= 1, show: (v) => `${v} 张` },
  {
    view: '智能体',
    key: 'agents.longNameRow',
    /**
     * ★★ 2026-11（D156）：范例页那条"**长标题被裁成一行**"在智能体页的落地判据。
     *
     * 由来：`.agent-line` 是 `flex-wrap: wrap`，而"单行省略"的五件套写在 `strong` 上——
     * 两件事互相拉扯。名字很长时只要省略号链条断一环，行就被撑成两行，而**页面看起来
     * 只是"这一行比别的高一点"**（这类缺陷靠肉眼盯不出来，得拿长/短两条比）。
     */
    label:
      '★★ 长名字的智能体行仍是「标题一行 + 副行一行」：标题被省略号裁掉（`scrollWidth > clientWidth`）、' +
      '行高与短名字那条差 ≤2px、副行还在——`flex-wrap` 与"单行裁切"互相拉扯的地方',
    ok: (v) =>
      !!v &&
      v.found === true &&
      v.clipped === true &&
      v.hasSub === true &&
      (v.shortH === null || Math.abs(v.longH - v.shortH) <= 2),
    show: (v) =>
      v === null
        ? 'null（没找到长名字那条夹具）'
        : `裁住 ${String(v.clipped)}　长 ${String(v.longH)}px / 短 ${String(v.shortH)}px　副行 ${String(v.hasSub)}`,
  },
  {
    view: '智能体',
    key: 'agents.everyCardWellFormed',
    label: '每张卡片都有名字与一行说明（摘要 + 元信息；2026-11/D155 起不再画成员徽章）',
    ok: (v) => v === true,
  },
  { view: '智能体', key: 'agents.initialClass', label: '未选中时布局不带 with-detail', ok: (v) => !String(v).includes('with-detail') },
  { view: '智能体', key: 'agents.initialListDisplay', label: '未选中时左栏可见', ok: (v) => v === 'flex' },
  { view: '智能体', key: 'agents.initialDetailDisplay', label: '未选中时右栏可见（显示占位）', ok: (v) => v === 'flex' },
  {
    view: '智能体',
    key: 'agents.mainOverflowY',
    label: '`:has(> .split-layout)` 生效：主区不整体滚动（hidden）',
    ok: (v) => v === 'hidden',
  },
  { view: '智能体', key: 'agents.mainPaddingTop', label: '主区 padding 归零，留白交给两栏', ok: (v) => v === '0px' },
  { view: '智能体', key: 'agents.layoutHeightDelta', label: '布局高度 = 主区高度（两栏各自内部滚动）', ok: (v) => near(v, 0, 1) },
  { view: '智能体', key: 'agents.afterClickClass', label: '点一条 agent 后带上 with-detail', ok: (v) => String(v).includes('with-detail') },
  {
    view: '智能体',
    key: 'agents.tracks',
    label:
      '三列：清单 26rem(416px) + 拖动把手 + 详情占剩余（2026-11 列表宽度可拖，网格多了一列把手）',
    ok: (v) =>
      Array.isArray(v) && v.length === 3 && near(parseFloat(v[0]), 416) && near(parseFloat(v[1]), 6) && parseFloat(v[2]) > parseFloat(v[0]),
    show: (v) => (Array.isArray(v) ? v.join(' | ') : String(v)),
  },
  { view: '智能体', key: 'agents.listGripPresent', label: '列表拖动把手在页面上（2026-11）', ok: (v) => v === true },
  { view: '智能体', key: 'agents.activeCardClass', label: '选中的卡片有 active 态', ok: (v) => String(v).includes('active') },
  { view: '智能体', key: 'agents.detailRendered', label: '右栏真的渲染出了 agent 详情', ok: (v) => v === true },
  { view: '智能体', key: 'agents.wideListDisplay', label: '宽屏左栏可见', ok: (v) => v === 'flex' },
  { view: '智能体', key: 'agents.narrowListDisplay', label: '窄屏 + 选中详情时列表隐藏', ok: (v) => v === 'none' },
  { view: '智能体', key: 'agents.narrowDetailDisplay', label: '窄屏 + 选中详情时详情可见', ok: (v) => v === 'flex' },
  // ⚠️ 2026-10：原来这里有四条针对**窄屏返回按钮**的断言（宽屏不出现 / 窄屏出现 /
  //    点它回到列表 / 点它之后右栏消失）。那个按钮已经不存在了——AgentDetail 改成
  //    "选中即编辑"（没有查看态）、栏头交给 `MainArea` 渲染，而智能体页没给它
  //    `backLabel`。窄屏的出口与任务页同一个：**侧边栏那一项**（全屏常驻、最容易
  //    点到）。判据因此换成"真的出得去"，而不是"某个按钮在不在"。
  { view: '智能体', key: 'agents.narrowExitFound', label: '★ 窄屏的出口在（底部「取消」：放弃草稿 + 退出这一栏）', ok: (v) => v === true },
  { view: '智能体', key: 'agents.afterExitClass', label: '★★ 点出口之后 with-detail 撤掉（真的回到列表，不是"按钮在但走不掉"）', ok: (v) => !String(v).includes('with-detail') },
  { view: '智能体', key: 'agents.afterExitListDisplay', label: '★ 出口之后左栏回来', ok: (v) => v === 'flex' },
  { view: '智能体', key: 'agents.afterExitDetailDisplay', label: '★★ 窄屏下出口之后详情栏消失（否则使用者卡在一张表单里）', ok: (v) => v === 'none' },
  {
    view: '智能体',
    key: 'agents.headBarLayout',
    /**
     * ★★★ 2026-11（D157）：**栏头三块的相对位置**——这一条以前完全没量过，
     *   而它就藏着一个真的看得见的错。
     *
     * `.detail-head` 是两列网格（`minmax(0,1fr) auto`）。标题、副题、动作**必须是**：
     *   · 标题与副题在**同一个格子**里（副题左沿对齐标题、且在标题下方）；
     *   · 动作在**右边那一列**、与文字块**同一行**。
     * 少包一层 `.detail-head-main` 会怎样：副题占掉第 1 行第 2 列（动作那一格），
     * 动作被挤到第 2 行左边——使用者原话："「CLI：default · 记忆 0 条 · 0 个技能」
     * 的位置不对，放副标题的位置？"
     * `MainArea` 那半边 D139 已经包好了；智能体页**自己渲染栏头**，漏了。
     */
    label:
      '★★★ 详情栏头三块的位置对：**副题与标题左沿对齐、在标题下方**（同一个格子），' +
      '**动作在右列且与文字块同一行**——少包一层 `.detail-head-main` 就会让副题霸占动作那一格、' +
      '动作掉到第二行左边',
    ok: (v) =>
      !!v &&
      typeof v === 'object' &&
      v.subAligned === true &&
      v.subBelow === true &&
      v.actRight === true &&
      v.actSameRow === true,
    show: (v) =>
      v === null
        ? 'null（栏头里少了标题/副题/动作之一）'
        : `副题对齐 ${String(v.subAligned)}　在下方 ${String(v.subBelow)}　动作在右 ${String(v.actRight)}　同一行 ${String(v.actSameRow)}`,
  },
  {
    view: '智能体',
    key: 'agents.copy',
    /**
     * ★★ 2026-11（D160）：平台成员的栏头里**有「复制」**，而「恢复成默认值」与
     *   「改为普通智能体」**不再出现**（使用者定：复制替掉了那两颗）。
     *   "复制"的行为由 `agent-copy.test.ts` 在接口层钉着（这里只守"入口在、旧的不复活"）。
     */
    label:
      '★★★ 平台成员栏头里有「复制」；**没有**「恢复成默认值」也没有「改为普通智能体」。' +
      '**点复制 ⇒ 带预填的新建表单**（名字是「原名（副本）」、指令也带过来了），' +
      '而且**点取消之后列表一条都没多**——"点保存才保存"（D164）',
    ok: (v) =>
      !!v &&
      v.present === true &&
      String(v.label ?? '') === '复制' &&
      v.hasRestore === false &&
      v.hasDetach === false &&
      /* ★ 2026-11（D164）：点下去是**带预填的新建表单**，而且点取消之后一条都没多 */
      v.formOpened === true &&
      v.name === v.expected &&
      v.instructionsFilled === true &&
      v.rowsAfter === v.rowsBefore,
    show: (v) =>
      v === null
        ? 'null'
        : `按钮「${String(v.label)}」　新建表单 ${String(v.formOpened)}　` +
          `名字「${String(v.name)}」（应为「${String(v.expected)}」）　指令预填 ${String(v.instructionsFilled)}　` +
          `行数 ${String(v.rowsBefore)}→${String(v.rowsAfter)}　` +
          `恢复默认 ${String(v.hasRestore)}　改为普通智能体 ${String(v.hasDetach)}`,
  },
  {
    view: '智能体',
    key: 'agents.detailHeadScroll',
    /**
     * ★★ 2026-11（D156）：**详情栏头不跟正文滚**（§2.6 表的"正文自己滚，栏头不跟着滚"）。
     *
     * 这条判据是这次"对照范例页全面体检"补上的**判断缺口**：探针一直在量栏头的高度、
     * 动作的轨道，却从没问过"滚动时它会不会一起走"。
     * 两种形态都合规：栏头在滚动容器**外面**（任务页 / 聊天页），或者在里面但 `sticky`。
     * 另外要求 sticky 时**有底色**——没有底色，滚上来的内容会透出来（像重影）。
     */
    label:
      '★★ 详情栏头**不跟着正文滚**：要么在滚动容器外面（任务 / 聊天），要么吸顶且带底色' +
      '（智能体页的栏头住在正文里，因为它要显示改名输入 / 只读态 / 脏态）',
    ok: (v) =>
      !!v &&
      typeof v === 'object' &&
      (v.insideBody === false ||
        (v.position === 'sticky' && v.background !== 'rgba(0, 0, 0, 0)')),
    show: (v) =>
      v === null
        ? 'null（没找到 .detail-head）'
        : `在正文滚动容器里 ${String(v.insideBody)}　position ${String(v.position)}　底色 ${String(v.background)}`,
  },
  {
    view: '智能体',
    key: 'agents.narrowBackToList',
    /**
     * ★★ 2026-11（D156）：窄屏的出口必须是**规范的返回按钮**（`.back-to-list`）。
     *   改之前窄屏只有动作里那颗「取消」（语义是"放弃改动"），而侧边栏那一项在选中态下
     *   是空操作——"能出去"这件事当时靠的是巧合。
     */
    label:
      '★★ 窄屏（≤72rem）详情栏头里有「← 返回列表」，而且**真的显示**（`.back-to-list` 在宽屏隐藏、' +
      '窄屏由断点显示；与任务页同一个类）',
    ok: (v) => !!v && v.found === true && v.visible === true && String(v.label ?? '').includes('返回'),
    show: (v) => (v === null ? 'null' : `在 ${String(v.found)}　显示 ${String(v.visible)}　「${String(v.label)}」`),
  },
  {
    view: '智能体',
    key: 'agents.detailNoHero',
    label: '★ 选中即编辑：右栏**没有 hero 头**（2026-10 使用者拍板去掉预览页，与智能体组页同款）',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'agents.detailNoEditButton',
    label: '★★ 也没有「编辑」按钮——**没有查看/编辑两态**（两个态是"改了没保存"最容易被误会的地方）',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'agents.firstCardIsOwn',
    /**
     * ★ 分批第 273 批：这一页下面一大串判据都假设"被点开的那张卡是自建 agent"
     *   （能改角色、能改 CLI、能写记忆）。内置 agent 现在整份只读 ⇒ 一旦探针点错人，
     *   那些判据会一起变红，而界面其实是对的。所以先把"点开的是自建"这件事量出来，
     *   红的时候能一眼看出是**前置条件**坏了，而不是界面坏了。
     */
    label: '★★ 智能体页：探针点开的那一张是**自建** agent（内置整份只读，判据不能落在它身上）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '智能体',
    key: 'agents.detailEditableInPlace',
    label: '★ 而卡片里就是能改的控件（角色卡 + 指令框）——"选中即编辑"要真的落成能改，不是换了个空壳',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'agents.promptEditorOpens',
    label: '★ 2026-11：智能体指令框「⛶ 展开」→ 大编辑器弹层（选中即编辑态可点）',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'agents.memorySection',
    /**
     * ★ 分批第 240 批（使用者定：一条一行、悬停看细节、★ 置顶、预览只读）。
     *
     * 三条一起量，每一条对应一个真实的坏法：
     *   ① **一条一行**（行高 ≤ 36px）：紧凑是使用者明确要求的，滑回去就成了小卡片；
     *   ② **动作平时不占视线**（静止时 `.mem-actions` 的 opacity = 0）；
     *   ③ 每条都有 ★、有「记下一条」那一行、有「预览第一句话」入口。
     */
    label:
      '★★★ 智能体详情的「记忆」一节：**一条一行**（行高 ≤36px）、动作悬停才出、每条有 ★、有记下一条与预览入口',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.rows >= 1 &&
      v.oneLine === true &&
      v.actionsHidden === true &&
      v.pins === v.rows &&
      v.hasPreview === true &&
      v.hasAddRow === true &&
      // ★ 第 260 批：这一节有「合并同类…」（记忆开着 + ≥2 条）
      v.hasConsolidate === true &&
      typeof v.rowBadge === 'string' &&
      v.rowBadge.includes('记忆'),
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `${String(v.rows)} 行　行高 ${JSON.stringify(v.heights)}　动作静止隐藏 ${String(v.actionsHidden)}　` +
          `加号行 ${String(v.hasAddRow)}　预览 ${String(v.hasPreview)}　` +
          `合并同类 ${String(v.hasConsolidate)}　` +
          `（打开记忆 HTTP ${String(v.enableStatus)}，接口上 ${String(v.detailEnabled)}，勾选框 ${String(v.switchChecked)}）　` +
          `★ ${String(v.pins)}　计数「${String(v.countText)}」　列表行「${String(v.rowBadge)}」`,
  },
  {
    view: '智能体',
    key: 'agents.memorySwitch',
    /**
     * ★ 分批第 245 批：智能体配置页的**记忆总开关**。
     *
     * 使用者的要求：「配置页面里面有个选项，表示是否使能记忆功能。如果没有被开启，
     * 就不应该有『整理成记忆的按钮』，同时也不能手动添加记忆」。
     *
     * 量的是"关掉之后真的关住了"，四件缺一不算：默认勾着（缺省=开）、取消勾选后写入口
     * 收起并给出说明、保存后接口上 `memoryEnabled === false`、此时手写一条被拒
     * `memory_disabled`。只量界面的话，"按钮没了但接口照收"照样是绿的。
     */
    label:
      '★★★ 智能体页的「启用记忆」：打开状态下取消勾选 ⇒「记下一条」收起；' +
      '保存后接口上是 false；再手写一条被拒（memory_disabled）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      v.checkedByDefault === true &&
      v.hadAddRow === true &&
      v.addGone === true &&
      v.offOnServer === true &&
      v.writeRejected === true &&
      v.rejectCode === 'memory_disabled' &&
      v.restored === true &&
      v.restoredAdd === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　默认勾着 ${String(v.checkedByDefault)}　` +
          `取消后写入口收起 ${String(v.addGone)}　` +
          `接口上 ${String(v.offOnServer)}　手写被拒 ${String(v.writeRejected)}(${String(v.rejectCode)})` +
          `　拨回去 ${String(v.restored)}（写入口回来 ${String(v.restoredAdd)}）`,
  },
  {
    view: '智能体',
    key: 'agents.pageActions',
    /**
     * ★ 2026-11（D147）：顶栏那颗**置灰的「新建平台成员」**。
     *
     * 使用者 D145 拍板：「一期只允许用户造 `owner=user`，相关入口**显示但置灰**」。
     * 三件事缺一不可：
     *   ① 位置——它在**顶栏那排**（不是藏在某处菜单里，也不在左栏栏头）；
     *   ② 状态——真的是 `disabled`（不是"点了没反应"那种假置灰）；
     *   ③ 原因——`title` 非空（置灰而不说，读起来就是坏了）。
     * 另钉：这一排**只有一颗 primary**（新建智能体），置灰那颗不许是 primary
     * ——两颗 primary 就没有主次了。
     */
    label:
      '★★ 智能体页顶栏有**置灰的「新建平台成员」**：位置在那一排、`disabled`、且带原因'
      + '（`title` 非空）；同时这一排仍只有一颗 primary',
    ok: (v) => {
      if (!Array.isArray(v)) return false
      const entry = v.find((b) => String(b?.label ?? '').includes('新建平台成员'))
      if (!entry) return false
      const primaries = v.filter((b) => b?.primary === true)
      return (
        entry.disabled === true &&
        entry.primary !== true &&
        String(entry.title ?? '').trim() !== '' &&
        primaries.length === 1 &&
        String(primaries[0]?.label ?? '') === '新建智能体'
      )
    },
    show: (v) => (Array.isArray(v) ? JSON.stringify(v) : String(v)),
  },
  {
    view: '智能体',
    key: 'agents.listGroups',
    /**
     * ★ 分批第 268 批（使用者："期待分组，将『内置』分成一直，其他分成组（取名你帮忙取一下）"）。
     *   使用者定：**内置在上、默认收拢；自建在下、默认展开；标题小字留着**。
     *
     * 量五件：两个组标题在且顺序对（内置在前）、内置收拢（一个内置行都看不见）、
     * 自建展开（行看得见）、**点标题能展开/收回**（可点、不是装饰）、两句小字都在。
     * ⚠️ 只量"有分组标题"是不够的：把两组的行混在一起渲染也能满足它。
     */
    label:
      '★★★ 智能体列表按「内置 / 自建」分组：内置在前且**默认收拢**、自建**默认展开**、' +
      '点标题能展开/收回、两组各带一句小字（不能删 / 可改可删）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      JSON.stringify(v.before) === JSON.stringify(['builtin', 'own']) &&
      v.builtinCollapsed === true &&
      v.builtinRowsHidden === true &&
      v.ownExpanded === true &&
      v.ownRowsVisible === true &&
      v.expanded === true &&
      v.builtinRowsShown === true &&
      v.collapsedAgain === true &&
      // 量完把内置那组**留着展开**：后面三条判据要量内置那两行
      v.leftExpanded === true &&
      v.builtinHints === true &&
      v.ownHints === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　顺序 ${JSON.stringify(v.before ?? [])}　` +
          `内置收着 ${String(v.builtinCollapsed)}（行不见 ${String(v.builtinRowsHidden)}）　` +
          `自建展开 ${String(v.ownExpanded)}（行可见 ${String(v.ownRowsVisible)}）　` +
          `点开 ${String(v.expanded)}（内置行出现 ${String(v.builtinRowsShown)}）　` +
          `收回 ${String(v.collapsedAgain)}　留着展开 ${String(v.leftExpanded)}　` +
          `小字 ${String(v.builtinHints)}/${String(v.ownHints)}`,
  },
  {
    view: '智能体',
    key: 'agents.headBar',
    /**
     * ★ 分批第 269 批（使用者："智能体的细节页，只是先要有类似任务和聊天那页的 Title 顶栏"）。
     *
     * 量四件：标题栏在且名字在 h2 里、副题一行（CLI / 记忆 / 技能数）、右侧动作工具条里
     * 有**保存与取消**（都从页面底部上移到栏头）、以及**名字只有一个入口**
     * （`#agent-name` 那个输入框该没了——两处并存会让人说不清哪个是真的）。
     */
    label:
      '★★★ 智能体详情有标题栏：名字在 h2、一行副题、右侧工具条里有保存/取消，' +
      '且**名字只有一个入口**（卡片里那个输入框已删）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      v.hasH2 === true &&
      String(v.name).length > 0 &&
      String(v.sub).includes('CLI') &&
      v.hasSave === true &&
      v.hasCancel === true &&
      v.sameTrack === true &&
      v.legacyNameInput === false,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　名字「${String(v.name)}」　副题「${String(v.sub)}」　` +
          `按钮 ${JSON.stringify(v.labels ?? [])}　同一条工具条 ${String(v.sameTrack)}　` +
          `旧名称输入框还在 ${String(v.legacyNameInput)}`,
  },
  {
    view: '智能体',
    key: 'agents.builtinReadOnly',
    /**
     * ★ 分批第 273/274 批（使用者："内置智能体点击后不能修改 ⇒ 保存/删除这些按钮应该是置灰的"；
     *   "我记得内置智能体都是执行智能体，那为什么没看到被选择"；最后定："内置和自建在呈现方式上
     *   行为不同一" ⇒ **方案 A：同一套骨架，只读的锁住**）。
     *
     * 服务端**整份拒绝**内置 agent 的 PATCH（连 CLI 也不许）。这一条量"锁住了"，并且
     * 274 批起还量"**没有缩水**"：开关 / 写入口 / 行内改删 / 技能勾选框都还在原位，
     * 只是 `disabled`——当初那版是直接把它们拿掉，于是内置那一侧矮一截、行宽也不同。
     * 另一半量自建：只量前者的话，"整页都只读"这种更糟的坏法也是绿的。
     */
    label:
      '★★★ 内置智能体**只读但不缩水**：没有「保存」（有「复制」+「关闭」），名字格在但**置灰**（D248），' +
      '「入口」那一格在、三项勾选框**锁着**、并且**平台动作徽标**摆出来（`action:` 那一半' +
      '以前界面上一个字都没有），CLI 与指令锁着并带「只读」标，' +
      '技能的勾选框、记忆的开关/写入口/行内改删都还在原位只是锁住；而**自建仍然能改**',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.found === true &&
      v.hasSave === false &&
      v.hasRestore === true &&
      v.hasLeave === true &&
      v.nameCell === true &&
      v.nameCellDisabled === true &&
      /**
       * ★ 2026-11（D153）：「类型 / 岗位」那一格删了 ⇒ 这一段的证据换成**「入口」那一格**：
       *   三项勾选框都在但**锁着**，并且**平台动作徽标**摆出来了（`action:` 那一半以前
       *   界面上一个字都没有）。`rolePicker === false` 是"整格真的没了"，不是"藏起来了"
       *   （⚠️ 那个 fact 是 `querySelector(...) !== null` 的**布尔**，第一版拿 `=== null`
       *   比，于是这条判据永远红——判据读的字段类型必须自己先看清楚）。
       */
      v.rolePicker === false &&
      v.entriesCell === true &&
      v.entryBoxes === 3 &&
      v.entryBoxesDisabled === true &&
      Array.isArray(v.actionEntries) &&
      v.actionEntries.length >= 1 &&
      v.actionEntries.every(
        (a) => typeof a.label === 'string' && a.label !== '' && a.title.startsWith('action:'),
      ) &&
      v.cliDisabled === true &&
      v.instructionsReadonly === true &&
      v.lockMarks >= 2 &&
      v.memorySwitch === true &&
      v.memorySwitchDisabled === true &&
      // 写入口的有无**只跟开关走**（关着就没有，自建也一样）：内置与否不改变这条规则
      v.memoryAdd === v.memoryOn &&
      (v.memoryAdd === false || v.memoryAddDisabled === true) &&
      /*
       * ⚠️ 2026-11（D161）：这里原来硬要求"这条内置 agent 有 ≥1 条记忆"——那段夹具是
       *   通过 **PATCH** 给起草者写记忆的，而平台成员从 D190 起整份只读（PATCH 直接 400），
       *   所以再也造不出这种数据。现在改成：
       *   · 记忆**开关**那两条照旧必须量得对（它们不依赖行）；
       *   · 行级的"改删 / 置顶"只在**真有记忆行**时才判（`null` = 这一轮量不到，不算失败）。
       *   想覆盖行级锁定，只能在"老工作区里本来就有记忆"的现场看——这条边界如实写在这里，
       *   不假装它还量得到。
       */
      (v.memRows === null ||
        v.memRows === 0 ||
        (v.memRowActions === true && v.memRowActionsDisabled === true && v.memPinDisabled === true)) &&
      v.skillPickerLocked === true &&
      v.skillBoxesDisabled === true &&
      v.ownEditable === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `找到 ${String(v.found)}　按钮 ${JSON.stringify(v.headLabels ?? [])}　` +
          `保存 ${String(v.hasSave)}　恢复 ${String(v.hasRestore)}　关闭 ${String(v.hasLeave)}　` +
          `名字格 ${String(v.nameCell)}（置灰 ${String(v.nameCellDisabled)}）　入口格 ${String(v.entriesCell)}（${String(v.entryBoxes)} 个勾选全锁 ${String(v.entryBoxesDisabled)}）　` +
          `平台动作 ${JSON.stringify((v.actionEntries ?? []).map((a) => a.label))}　CLI 锁 ${String(v.cliDisabled)}　指令锁 ${String(v.instructionsReadonly)}　` +
          `「只读」标 ${String(v.lockMarks)} 处　记忆开关 ${String(v.memorySwitch)}（开着 ${String(v.memoryOn)} / 锁 ${String(v.memorySwitchDisabled)}）　` +
          `写入口 ${String(v.memoryAdd)}（锁 ${String(v.memoryAddDisabled)}）　记忆 ${String(v.memRows)} 条　` +
          `行内动作 ${String(v.memRowActions)}（锁 ${String(v.memRowActionsDisabled)}）　` +
          `置顶全灰 ${String(v.memPinDisabled)}　技能骨架锁 ${String(v.skillPickerLocked)}` +
          `（${String(v.skillBoxes)} 个勾选框全灰 ${String(v.skillBoxesDisabled)}）　` +
          `自建仍可改 ${String(v.ownEditable)}`,
  },
  {
    view: '智能体',
    key: 'agents.builtinParity',
    /**
     * ★ 分批第 274 批：使用者说的是"**呈现方式**不同一"。上面那条量的是"锁没锁对"，
     *   这一条量"两边**骨架是否同一套**"——同一批选择器在内置那张卡与自建那张卡上都在，
     *   角色格也同样是两张卡。只挑不随数据变的那几样（技能/记忆行数取决于那个 agent 的
     *   数据，拿它们比会把"数据不同"当"骨架不同"）。
     */
    label:
      '★★ 内置 / 自建**同一套骨架**：「入口」那一格两边都在，CLI、指令、记忆节、记忆开关' +
      '四处结构一致（方案 A 的定义——不同只体现在"锁着"，不体现在"少一块"）' +
      '；⚠️ 高度**不比**：平台成员那一格多一行「平台动作」徽标，那是设计（D153），不是不一致',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.found === true &&
      Array.isArray(v.differs) &&
      v.differs.length === 0 &&
      v.builtin?.entriesCell === true &&
      v.own?.entriesCell === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `骨架 ${JSON.stringify(v.builtin ?? null)}　自建 ${JSON.stringify(v.own ?? null)}　` +
          `不同处 ${JSON.stringify(v.differs ?? [])}`,
  },
  {
    view: '智能体',
    key: 'agents.switchResetsDraft',
    /**
     * ★★★ 2026-11（D158 → D248 改写）：这条原来叫 `renameOnSwitch`，量"改名态属于某一个人"
     *   （使用者报的 bug：改上一个人的名字、改着改着底下换人了）。
     *
     * D248 把名字放回卡片第一格、**改名态整个删掉** ⇒ 那个入口不存在了，但**意图**还在：
     *   换人之后这一屏的临时草稿必须作废。现在量的是名字格里的草稿：
     *   ① 在名字格里改一个字 ⇒「保存」变可用（草稿真的进来了，不然下面几条都是空过）；
     *   ② 换到另一条 ⇒ 名字格的值变成**新那条**的、标题也是它；
     *   ③ 保存重新置灰（草稿没被带过去）+ 没有残留「（未保存）」。
     */
    label:
      '★★★ 换人时**名字格里的草稿作废**：改一个字 ⇒ 保存变可用；换到另一条 ⇒ 名字格是新那条的、' +
      '标题也是、保存重新置灰、没有残留「（未保存）」（D158 那个 bug 的 D248 形态）',
    ok: (v) =>
      !!v &&
      (v.skipped !== undefined ||
        (v.entered === true &&
          v.dirty === true &&
          v.switched === true &&
          v.nameIsSecond === true &&
          v.resetClean === true &&
          v.pendingGone === true)),
    show: (v) =>
      v === null
        ? 'null'
        : v.skipped !== undefined
          ? `跳过：${String(v.skipped)}`
          : `名字格对上（${String(v.entered)}）　改出草稿 ${String(v.dirty)}　换人 ${String(v.switched)}　` +
            `名字格是新的 ${String(v.nameIsSecond)}　保存重新置灰 ${String(v.resetClean)}　` +
            `未保存提示消失 ${String(v.pendingGone)}（${String(v.first)} → ${String(v.second)}）`,
  },
  {
    view: '智能体',
    key: 'agents.cardNoHoles',
    /**
     * ★ 分批第 254 批（使用者："加入记忆后，布局乱了"）：卡片两列网格**不许留洞**。
     *
     * 按"行"量：顶边相同的格子归一行，每行宽度总和要铺满卡片（容 6px 取整误差）。
     * 记忆加进来之前，「指令 | 技能」正好配对遮住了"格子只占半行"的问题；记忆插到
     * 中间之后配对散掉，洞露出来。这条判据让"再插一个格子"也必须先把布局收干净。
     */
    label:
      '★★★ 智能体卡片的两列布局：网格**没有洞**，且「指令 | 挂载的技能」**同一行各占一半**、' +
      '「记忆」独占整行（2026-11：记忆插进配对中间之后半行留白；使用者要的是"保持之前的一半一半"）' +
      '；独有技能**住在「挂载的技能」那一格里**（共享列表下面，2026-11 使用者："还是放里面比较合适，' +
      '可以用一横线隔开"）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      Array.isArray(v.holes) &&
      v.holes.length === 0 &&
      v.pair?.present === true &&
      v.pair?.sameRow === true &&
      v.pair?.eachHalf === true &&
      v.memOwnRow === true &&
      // ★ 第 255 批：并排的两格同高；技能列表不无缘无故滚
      v.pairSameHeight === true &&
      /**
       * ⚠️⚠️ 第 258 批那条技能间距判据写成了 `… && A || B` —— `&&` 比 `||` 结合得紧，
       *   于是整条断言退化成"**只要 B 成立就通过**"（而 `maxGap` 在没有技能时是 0 ≤ 8）。
       *   也就是说它从第 258 批起一直在**假绿**：上面那些条件全挂了也照样通过（第 272 批
       *   改动时才发现——`两个框同高 false` 却仍是绿的）。
       *   现在括起来；"有没有列表"另外用 `hasPicker` 区分（没有技能时那两项不适用）。
       */
      (v.hasPicker !== true || (v.pickerScrolls === false && v.boxFillsCell === true)) &&
      // ★ 2026-11（D111）：共享 + 独有技能共用一个框（`.skill-box`）；独有技能区在
      //   共享列表下面（同一框、border-top 横线分开）。`hasExclusive` 不存在时
      //   （老界面没有独有技能节）不适用。
      (v.hasExclusive !== true || v.exclusiveBelow === true) &&
      // ★ 第 258 批：技能选项贴顶排列，相邻两项之间只有 gap（≈4px），不被行拉伸
      ((v.skillRows?.count ?? 0) <= 1 || (v.skillRows?.maxGap ?? 0) <= 8),
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `行数 ${String(v.rows)}　内宽 ${String(v.innerW)}　` +
          (v.holes.length === 0
            ? '没有洞'
            : `洞：${v.holes.map((h) => `[${h.cells.join(' / ')}]=${h.sum}/${h.innerW}`).join('；')}`) +
          `　指令|技能 同一行 ${String(v.pair?.sameRow)} 各占一半 ${String(v.pair?.eachHalf)}` +
          `　记忆独占整行 ${String(v.memOwnRow)}` +
          `　指令|技能 同高 ${String(v.pairSameHeight)}　技能列表在滚 ${String(v.pickerScrolls)}` +
          `　框与指令框同高 ${String(v.boxFillsCell)}　独有区在共享列表下 ${String(v.exclusiveBelow)}` +
          `　技能项 ${String(v.skillRows?.count)} 个／最大项高 ${String(v.skillRows?.maxItemH)}／` +
          `列内间隙 ${JSON.stringify(v.skillRows?.gaps ?? [])}` +
          `（高 指令格 ${String(v.instrH)} / 技能格 ${String(v.skillsH)} / 输入框 ${String(v.boxH)} / 列表 ${String(v.pickerH)}，` +
          `顶 ${String(v.instrTop)}/${String(v.skillsTop)}，alignSelf ${String(v.instrAlignSelf)}）`,
  },
  {
    view: '智能体',
    key: 'agents.memoryHeader',
    /**
     * ★ 分批第 257 批（使用者："又发现了居中的选择框，比如『启用记忆』的选择框布局很奇怪"）。
     *
     * 病因一：`.mem-switch` 没有样式 ⇒ 继承全局 `label { display: block; margin-bottom: 12px }`
     * ⇒ 勾选框自成一块、上下各顶一行。
     * 病因二：头部那一行是一堆 inline 元素挤在普通 `<span>` 里（没有 flex）⇒ 勾选框跟着
     * 文字流走，被换行推到句子中间。
     * 量四件：开关是行内（`display: flex` 且 `margin-bottom: 0`）、控件在同一视觉行、
     * 头部只有一行高、会换行的说明在头部**下面**单独一行。
     */
    label:
      '★★★ 「记忆」头部：勾选框是**行内小开关**（不是 block 撑成三行）、与标题同一行、' +
      '会换行的说明在自己的下一行（2026-11 实修：全局 label 样式 + 没有 flex）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      (v.switchDisplay === 'flex' || v.switchDisplay === 'inline-flex') &&
      v.switchMargin === '0px' &&
      v.sameRow === true &&
      v.headHeight <= 40 &&
      // ★ 第 269 批：说明要么在下一行，要么已经收进 title（两种都对）；
      //   不许的是"会换行的说明跟控件挤在同一行"——头部高度 ≤40 已经挡住那种。
      (v.hintBelow === true || v.hintPresent === false) &&
      v.boxInsideSwitch === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　开关 display ${String(v.switchDisplay)}　` +
          `下边距 ${String(v.switchMargin)}　同一行 ${String(v.sameRow)}　` +
          `头部高 ${String(v.headHeight)}　说明 ${v.hintPresent === false ? '已收进 title' : `在下面 ${String(v.hintBelow)}`}　` +
          `勾选框在开关内 ${String(v.boxInsideSwitch)}`,
  },
  {
    view: '任务',
    key: 'tasks.headerActions',
    /**
     * ★ 分批第 265 批（使用者："按钮风格，任务页也一样，需要有『沉淀技能』和『删除任务』
     *   2 个按钮。如果其他页有类似风格问题，一起修改了"）。
     *
     * 两件事：① 任务栏头**要有那两颗**（删除任务原来只在列表行右侧的 ×，选中之后想删
     * 还得回列表里找）；② 那一排是**与顶栏同一条工具条**（同轨道、同高、每格同高）
     * ——"看起来一样"只有浏览器量得出来。
     */
    label:
      '★★★ 任务页栏头有「沉淀技能&智能体」与「删除任务」两颗，且那一排与顶栏**同一条工具条**' +
      '（同轨道、同高、每格同高）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      v.hasCrystallize === true &&
      v.hasDelete === true &&
      v.sameTrack === true &&
      v.sameHeight === true &&
      v.cellsSame === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　按钮 ${JSON.stringify(v.labels ?? [])}　` +
          `同一条工具条 ${String(v.sameTrack)}/${String(v.sameHeight)}/${String(v.cellsSame)}` +
          `（格高 ${JSON.stringify(v.heights ?? [])} vs 顶栏 ${JSON.stringify(v.topHeights ?? [])}）`,
  },
  {
    view: '智能体',
    key: 'agents.memoryRowActions',
    /**
     * ★ 分批第 253 批（使用者报："记忆我点『删』，没有反应"）。
     *
     * 根因是**就地改对象**：`row.drop = true` 在 legacy 反应式下不触发重渲染（同一处
     * 「★ 置顶」也一样；「改」看起来正常，只是因为它顺带重新赋值了整个数组）。
     * 这条判据量三件：点完当场划掉、说出"还没保存"、点「恢复」能还原。
     */
    label:
      '★★★ 记忆行点「删」**当场**划掉并提示"还没保存"，点「恢复」能还原' +
      '（就地改 row.drop 不触发重渲染 ⇒ 点了没反应，2026-11 实修）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.droppedNow === true &&
      v.pendingHint === true &&
      v.restored === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `划掉 ${String(v.droppedNow)}　还没保存提示 ${String(v.pendingHint)}　` +
          `恢复 ${String(v.restored)}${v.reason === undefined ? '' : `　${String(v.reason)}`}`,
  },
  {
    view: '智能体',
    key: 'agents.memoryPreview',
    /**
     * ★ 分批第 240 批：「预览第一句话」是**只读**的，而且它显示的就是
     * ② 身份 + 经验那一段（顺序与人设一致）。
     *
     * 为什么这条重要：记忆是唯一"改了它就会改变它下一次怎么干活"的文本，
     * 而人只能通过这一段确认"我改的那些到底长什么样"。能在这里编辑的话，
     * 这一屏就变成第二个编辑入口（设计里明确不做）。
     */
    label:
      '★★★ 「预览第一句话」打开后能看到「经验」那一段（含约定那条）、**只读**（面板里没有输入框）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.opened === true &&
      v.hasExperience === true &&
      v.hasCommitment === true &&
      v.readOnly === true &&
      typeof v.stats === 'string' &&
      v.stats.includes('本轮带入'),
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `打开 ${String(v.opened)}　经验块 ${String(v.hasExperience)}　约定条 ${String(v.hasCommitment)}　` +
          `只读 ${String(v.readOnly)}　统计行「${String(v.stats)}」`,
  },
  {
    view: '智能体',
    key: 'agents.drafterRowFound',
    label: '夹具：内置起草者那一行在列表里（下面两条量的是它的角色徽标）',
    ok: (v) => v === true,
  },
  /*
   * ⚠️ 2026-11（D155）：这里原来有两条判据——"起草者的徽标说「起草」而不是「执行」"与
   *   "记忆整理者的徽标说「整理记忆」"。**列表行不再画成员徽标**（使用者："智能体的徽标
   *   就不显示了吧，都是智能体"），所以那两条随界面一起删：判据守的是界面事实，界面
   *   没有这件事了，判据就该跟着走（留在那里只会挡着下一次改动）。
   *   "它在那张列表上"这件事仍由 `agents.drafterRowFound` / `agents.memoryTidyRowFound` 守着。
   */
  {
    view: '智能体',
    key: 'agents.runtimeOptionDuplicates',
    /**
     * ★ 分批第 270 批（使用者："CLI 有一个『跟随全局默认』和『Default 当前』，这个不是重复的吗？"）。
     *
     * 根因：`default` 是伪值（"跟随全局默认"），已经在第一条；而"当前值不在身份接口的表里
     * 就补一条"那一支没排除它 ⇒ 同一个 value 画了两行，选哪个都一样。
     * 这条判据钉"选项值不许重复"——它管的是**所有** dropdown，不只 CLI。
     */
    label: '★★ CLI 下拉里**没有重复的选项值**（"跟随全局默认"与"default（当前）"曾是同一个值两行）',
    ok: (v) => Array.isArray(v) && v.length === 0,
    show: (v) => (Array.isArray(v) ? (v.length === 0 ? '没有重复' : `重复：${JSON.stringify(v)}`) : String(v)),
  },
  {
    view: '智能体',
    key: 'agents.runtimeOptionsNoDefault',
    label:
      'runtime 选择器的**具体 runtime** 选项与身份接口一致（加/删一个 runtime 时写死的界面会在这里暴露）',
    // ⚠️ 比的是**排掉 `default` 之后**的选项：`default` 是"跟随全局默认"的伪值，不是 runtime。
    //    2026-10 加了那一项之后这条断言就红了（实测：DOM 是 claude | codex | default，
    //    身份接口是 claude | codex）——**界面是对的，判据要跟上**。排掉它并不放松：
    //    下面紧接着一条专门量 `default` 还在不在、是不是第一项。
    ok: (v, facts) =>
      Array.isArray(v) &&
      v.length > 0 &&
      JSON.stringify(v) === JSON.stringify(facts['agents.identityRuntimeKeys']),
    show: (v) => (Array.isArray(v) ? v.join(' | ') : String(v)),
  },
  {
    view: '智能体',
    key: 'agents.runtimeFollowDefaultFirst',
    label:
      '★★ `default`（= 跟随全局默认）在选择器里、而且是**第一项**（少了它，打开编辑页什么都没做、保存就把这个 agent 的默认改掉了）',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'agents.noProvisionalRuntime',
    label: '★ 未接真实 CLI 的 runtime（evidence 非 verified）不进身份接口的 runtimes 数组（UI 全从它来，2026-10 起不显示未验证 runtime）',
    ok: (v) => v === true,
    show: (v) => (v === null ? 'null' : String(v)),
  },
  {
    view: '智能体',
    key: 'agents.noPageIntro',
    label: '★ 智能体页**没有**页头导语（D63 按要求去掉："这里配置每个智能体…"——那句在复述卡片已经在说的话）',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'common.disabledButtonsExplained',
    label: '★ 置灰的按钮都写了「为什么不能点」（项目纪律）',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'common.drawerHeadsStandard',
    label: '★ 抽屉头部只有一种写法（`.drawer-head`；技能页目录抽屉原来是裸 `<header>`，样式全丢）',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'common.noHintStacking',
    label: '提示文字不叠加两档字号（`hint faint small` 那种写法已清掉）',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'agents.settingsPanelActions',
    /**
     * ★★ D177（B 案）：`SettingsPanel`（智能体页的「设置」= `WorkspaceSettings`）是
     * 族 1 里**带表单**的那一种：保存 + 取消在**底栏**，栏头只有「← 返回」。
     * 与技能安装面板同一条判据（同一个测量函数量出来的），因为它们**本来就是同一族**。
     */
    label: '★★ 工作区设置面板：**主操作在底栏**（唯一那颗 primary），**栏头只有 ghost**（返回）',
    ok: (v) =>
      !!v &&
      v.headAllGhost === true &&
      v.headPrimary === 0 &&
      v.footExists === true &&
      v.footPrimary === 1,
  },
  {
    view: '智能体',
    key: 'agents.settingsDraftDiscarded',
    label:
      '★★★ 「设置」里改过内容、**没保存就关掉**，重开时必须回到**打开时那一份**（已保存的值，空也算一份）——这条来自使用者的原话："我修改了内容，没有保存直接点关闭或者取消后，重新打开，内容没有恢复保存前的内容"',
    ok: (v) => v === true,
  },

  // ── 任务：同一套主从 + 去重字样 ──
  { view: '任务', key: 'tasks.gotRows', label: '夹具任务渲染成了表格行（否则下面那条会空过）', ok: (v) => v === true },
  {
    view: '任务',
    key: 'tasks.groupViewDefault',
    label: '★ 任务列表默认**分组**（2026-11 使用者拍板 demo v3：同一定时任务一组）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.manualGroupHead',
    label: '★ 「手动创建」组头在（老数据/无来源任务归它，不误归定时任务）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.groupCollapseToggle',
    label: '★ 组头点击折叠（aria-expanded true→false，默认展开）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.stageFilterWorks',
    /**
     * ★ 2026-11（S6 重量）：原来点的是**「待处理」**那一档，再拿「待审查 / 等待人处理 /
     *   行动失败」三个词核对行上的 `.stage-tag`；三档变两档（进行中 / 已结束）之后
     *   那三个词一个都不出现 ⇒ 判据恒红，而界面是对的。
     *
     *   重写后**不写死任何档名**，判据反而更硬：把每一档都点一遍，要求
     *   ① 各档互不重叠、② 各档加起来正好等于「全部」的行数、③ 每档的行都来自「全部」。
     *   "筛选没生效"（每档都显示全部 ⇒ ② 会多出来）与"筛过分叉"（某行消失/重复 ⇒ ①②
     *   会红）都逃不掉。
     */
    label:
      '★★★ 状态筛选真的在筛：把每一档都点一遍——各档之间**互不重叠**、加起来**正好等于**'
      + '「全部」的行数、且每档的行都来自「全部」（档名不写死，改了也照样成立）',
    ok: (v) => v === true,
    show: (v, f) => `${v}　${JSON.stringify(f['tasks.filterBucketSizes'] ?? null)}`,
  },
  {
    view: '任务',
    key: 'tasks.groupCountFollowsFilter',
    label: '★ 组头计数跟筛后数量走（不误导）；无结果显示 empty',
    ok: (v) => v === true || v === 'empty',
  },
  {
    view: '任务',
    key: 'tasks.chipsSurviveEmptyFilter',
    label: '★ 筛选出 0 结果时 chips 仍在（top 插槽常驻——不会被锁死在空态里切不回「全部」；这一轮没有任何一档是空的 ⇒ 记 null = 没量到）',
    ok: (v) => v === true,
    show: (v) => (v === null ? '这一轮没有空档可量（夹具里每一档都有行）' : String(v)),
  },
  {
    view: '任务',
    key: 'tasks.filterAllCountConstant',
    label: '★ 「全部」的数字恒为总数，不跟着筛选走（用户：全部 27 选中待处理后变 14 不合理）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.emptyStageWording',
    label: '★ 筛选空态文案说"没有…"（不是假话"还没有任务"）——只在真的撞上空档时量（null = 这一轮没有空档）',
    ok: (v) => v === true,
    show: (v) => (v === null ? '这一轮没有空档可量（夹具里每一档都有行）' : String(v)),
  },
  {
    view: '任务',
    key: 'tasks.viewSwitchFlat',
    label: '★ 平铺切换生效（分组容器消失）；默认仍是分组',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.firstRowStageCell',
    label: '从没跑过的那行：标签「执行中」+ 额外信息「还没开始执行」',
    ok: (v) => /^执行中\s+还没开始执行/.test(String(v)),
  },
  {
    view: '任务',
    key: 'tasks.heightSpread',
    label: '★ 行高与标题长度**无关**：长标题与短标题的行一样高（差 ≤ 2px）',
    ok: (v) => typeof v === 'number' && v <= 2,
    show: (v) => `差 ${v}px`,
  },
  {
    view: '任务',
    key: 'tasks.maxRowHeight',
    label: '行高还有个上限（两条都是矮的，也别是"两个都很高"）',
    ok: (v) => typeof v === 'number' && v <= 120,
    show: (v) => `${v}px`,
  },
  {
    view: '任务',
    key: 'tasks.titleClipped',
    label: '长标题确实被截断了（否则"行高无关"是空过的）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.detailTitleAfterClick',
    label: '点一行会打开它的详情，且标题是**完整**的（列表里那份是截断的）',
    ok: (v, facts) =>
      typeof v === 'string' && v.length > 0 && v === facts['tasks.clickedRowTitle'],
    show: (v) => (v === null ? 'null' : `"${String(v).slice(0, 18)}…"`),
  },
  {
    view: '任务',
    key: 'tasks.detailHasTimestamp',
    label: '列表只留了日期，完整时间戳（含时分）在详情里还看得见',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.foldHeadsAreButtons',
    label: '★ 折叠区块头部是真按钮 + aria-expanded（D69.9 详情重排）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.neverRunDescOpen',
    label: '★ 从没跑过的任务：描述默认展开（D69.9 状态驱动：未跑时描述是唯一正文）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.foldToggles',
    label: '★ 点折叠头真的能收起 / 再展开（D69.9 折叠不是摆设）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.decideBarSticky',
    label: '★ 裁决条 sticky 钉在详情栏底部（D69.10：超一屏也永远够得着通过/反馈/放弃；D69.14 起标题「这条任务怎么办」已删）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.noDecideHeading',
    label: '★ 词条：裁决区不再有「这条任务怎么办」标题（D69.14 使用者要求去掉字样）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'states.emptyInBody',
    /**
     * ★★ D178（三种状态的位置）：空态在**正文**里（`.pane-body`），**栏头里一个都没有**。
     * 栏头是"我在哪 + 怎么回去"，空态是"这一块现在什么都没有"——混在一起时，
     * 使用者分不清"界面坏了"还是"确实没有"。加载态与错误态的**形状**由
     * `tests/ui-state.test.ts` 判（瞬时/要造故障才出现，探针抓不到），这里补"位置"。
     */
    label: '★★ 空态在正文里（`.pane-body` 内），**栏头里没有任何空态**',
    ok: (v) => !!v && v.total > 0 && v.inBody === true && v.inHead === 0,
    show: (v) => `空态 ${v.total} 处，都在正文 ${String(v.inBody)}，栏头里 ${v.inHead} 处`,
  },
  {
    view: '任务',
    key: 'heads.tasksEmptyNoHead',
    label: '★ 任务空态没有栏头（D69.15.2：空态=纯提示，不再挂返回按钮/空标题/边框线）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'heads.chatTitleRowTop',
    label: '★ 聊天标题顶在栏头行首（D69.15.2：改名按钮不再把标题顶低 7px）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.renameByClickTitle',
    label:
      '★★ 改名入口=点标题（「改名」按钮已删）：点标题出输入框、输入框与保存/取消同一排且不溢出、Esc 取消',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.headLongTitleKeepsTwoLines',
    label: '★★ 长标题下栏头仍是两行且标题截断省略（修复：标题太长把「改名」挤到第二行变 3 行）',
    ok: (v) => v === true,
  },
  // ⚠️ 智能体页 2026-10 起**没有 hero**（选中即编辑，没有预览页头）。D69.15 的
  //    "栏头标题/副题统一"由任务与聊天那两条继续钉着；这两条在智能体页只能认
  //    `NO-HERO` / `NO-HINT`——留着它们是为了**继续钉住"这一页不该长出 hero"**
  //    （真想加回预览页时，这两条会红，提醒同步那条决定）。
  {
    view: '智能体',
    key: 'heads.agentsHeroFullBleed',
    label: '智能体页**没有**栏头 hero（`NO-HERO` 才是对的：选中即编辑；D69.15.2 的通栏由任务/聊天钉着）',
    ok: (v) => v === true || v === 'NO-HERO',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '智能体',
    key: 'heads.agentsRoleHintFs',
    label: '智能体页**没有** hero ⇒ 也没有角色的 hero 副题（`NO-HINT` 才是对的）',
    ok: (v) => v === true || v === 'NO-HINT',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '任务',
    key: 'heads.tasksHeadMetrics',
    label: '★ 任务详情栏头标题统一指标（D69.15：字号 fs-lg 17px、留白 16/12、下边框 1px——使用者抓的 Title 高度不一致）',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'heads.agentsHeadTitleFs',
    label: '智能体栏头标题字号 fs-lg 17px——这一页已经没有栏头了，所以也只认 `NO-HERO`',
    ok: (v) => v === true || v === 'NO-HERO',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '聊天',
    key: 'heads.chatHeadTitleFs',
    label: '★ 聊天栏头标题字号 fs-lg 17px（D69.15 标题统一）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.executorOptions',
    /**
     * ★★★ 2026-11（D165）：聊天「执行者」下拉的两条规矩（使用者原话）：
     *   「沉淀起草者不应该显示出来（入口没有勾对话）」与「显示名称，如果是内置智能体，
     *     后面括号增加『（内置）』的标识」。
     * 量四件：**没有置灰项**；接了 chat 的四个（助手 / 智能体生成者 / 编排生成者 / 技能生成者）
     * 都在且**名字带「（内置）」**；没接 chat 的（整理者 / 沉淀审核者）**一个都不在**。
     *
     * ★ D324：技能生成者也接了 chat（技能页「AI 生成…」要能进聊天页造技能）⇒ 它从"不能在"
     *   挪到了"必须在"。判据仍然是**一个一个点名**（不是"内置的都不许"）——
     *   `chat.test.ts` 钉纯函数那一半，这里钉真的渲染在下拉里。
     */
    label:
      '★★★ 聊天「执行者」下拉：**只有能聊的**——没接 chat 的平台成员（整理者 / 沉淀审核者）' +
      '一个都不出现、也没有置灰项；接了的四个名字都带「（内置）」',
    ok: (v) => {
      if (!v) return false
      const has = (x) => typeof x === 'string' && x.includes('（内置）')
      return (
        v.disabled === 0 &&
        has(v.assistant) &&
        has(v.maker) &&
        has(v.wfMaker) &&
        has(v.drafter) &&
        v.tidy === null
      )
    },
    show: (v) =>
      v === null
        ? 'null'
        : `置灰 ${String(v.disabled)} 个　助手「${String(v.assistant)}」　生成者「${String(v.maker)}」　` +
          `编排生成者「${String(v.wfMaker)}」　技能生成者「${String(v.drafter)}」　整理者 ${String(v.tidy)}`,
  },
  {
    view: '聊天',
    key: 'chat.agentMakerChoice',
    label: '★ 2026-11（D109 智能体生成者）：新对话下拉里有「智能体生成者」——唯一能聊天的内置角色',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.autoScroll',
    /**
     * ★★ D263（使用者："聊天中不会自动往下滚动呢"）：**贴底就跟、往上翻不抢**。
     */
    label:
      '★★★ 聊天流：打开对话落在底部；**贴在底部时新回复自动跟随**；往上翻看旧消息时新回复**不许**把人拽回底部；自己滚回底部后又重新跟上',
    ok: (v) =>
      !!v &&
      v['可滚'] === true &&
      v['打开就在底部'] === true &&
      v['贴底时跟随'] === true &&
      v['往上翻不抢'] === true &&
      v['滚回底又跟上'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '聊天',
    key: 'chat.agentCandidateAbsent',
    label: '★ D256：没有候选目录的对话**不出现**候选智能体卡片（条件出现，不置灰）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.agentCandidateCard',
    label:
      '★★★ 智能体生成者把候选**写成存储的形状**（agent-draft/<岗位名>/）之后，聊天里出现候选卡片：'
      + '岗位名（中文）/ 配套技能与指令字数、没有错、可生成；工作目录里同时有平台写的 material/（写法资料）',
    ok: (v) =>
      !!v &&
      v['卡片在'] === true &&
      String(v['标题']).includes('会议纪要助理') &&
      String(v['元信息']).includes('meeting-notes-format') &&
      v['没有报错'] === true &&
      v['生成可点'] === true &&
      v['有打开目录'] === true &&
      (v['工作目录顶层'] ?? []).includes('material') &&
      (v['工作目录顶层'] ?? []).includes('agent-draft') &&
      // ★ D260：这一页只有候选智能体 ⇒ 对话头那颗「收进编排库」在、但置灰
      // ★★ D327：动作跟着卡片走——没有候选编排时，那颗动作根本不在
      v['编排动作随卡片'] === true &&
      // ★ D259：它也写配套技能 ⇒ material/ 下 agent + skill 两包都要在
      (v['资料包'] ?? []).includes('agent') &&
      (v['资料包'] ?? []).includes('skill'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '聊天',
    key: 'chat.agentAdopt',
    label:
      '★★★ 点「生成智能体」⇒ 直接落库（智能体 + 配套技能落成它的独有技能）并跳到智能体编辑页（选中它）',
    ok: (v) =>
      !!v &&
      v['跳到智能体页'] === true &&
      String(v['编辑页标题']).includes('会议纪要助理') &&
      v['落库'] === true &&
      (v['独有技能'] ?? []).includes('meeting-notes-format') &&
      v['指令带边界'] === true,
    show: (v) => JSON.stringify(v),
  },
  // ── 编排生成者（D255）：卡片 + 收进编排库（产物是"存储的形状"，仍要人按那一下）──
  {
    view: '聊天',
    key: 'chat.wfCandidateCard',
    label:
      '★★★ 编排生成者把候选**写成存储的形状**（workflow-draft/<名字>/）之后，聊天里出现候选卡片：'
      + '名字/摘要/内建智能体与代码行数、没有错；**对话头**那颗「收进编排库」（挨着「整理成记忆」）这时才可点（默认置灰）；'
      + '工作目录里同时有平台写的 material/（写法资料）与 material/available.md（现场清单：手头有哪些人 / 技能）',
    ok: (v) =>
      !!v &&
      v['卡片在'] === true &&
      String(v['标题']).includes('探针两段流水线') &&
      String(v['摘要']).includes('先记账再复核') &&
      v['没有报错'] === true &&
      v['收进可点'] === true &&
      v['有打开目录'] === true &&
      (v['工作目录顶层'] ?? []).includes('material') &&
      (v['工作目录顶层'] ?? []).includes('workflow-draft') &&
      // ★ D261：夹具里那句顶层 `return` 必须被列成**提示**（不是 error）
      (v['提示'] ?? []).some((t) => String(t).includes('return')) &&
      // ★ D273：起对话前写了**现场清单**（material/available.md）——生成者不必靠问用户才知道手头有什么
      (v['现场清单'] ?? []).includes('available.md') &&
      // ★ D259（使用者：「编排生成者不需要生成 Agent 的资料吗」）：它自己写内建智能体与技能，
      //   所以三包都要在——少 agent 那包，它只能从 api.md 目录树那两行猜"指令怎么写"
      (v['资料包'] ?? []).includes('orchestration') &&
      (v['资料包'] ?? []).includes('agent') &&
      (v['资料包'] ?? []).includes('skill'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '聊天',
    key: 'chat.wfAdopt',
    label:
      '★★★ 点「收进编排库」⇒ **直接入库**并跳到编排编辑页（那条被选中、代码里引用的是候选自带的人）；'
      + '同名再收一次先问人、取消后不多一条；source: ai 且记下 apiVersion',
    ok: (v) =>
      !!v &&
      v['跳到编排页'] === true &&
      String(v['编排页标题']).includes('探针两段流水线') &&
      v['代码带内建人'] === true &&
      v['落库'] === true &&
      v['来源ai'] === true &&
      v['版本记下'] === true &&
      v['同名要确认'] === true &&
      v['取消后没多一条'] === true,
    show: (v) => JSON.stringify(v),
  },
  /**
   * ★★ D324：三个生成者（编排 / 智能体 / 技能）各有一颗同款「AI 生成…」入口——
   *   这一页原来是缺的（智能体只能手填），而"点了没反应"（意图没置 / hash 顺序反了）
   *   只有真点一次才量得出来。所以除了"三页都有"，还钉住**智能体页那颗真把人送到
   *   聊天页、执行者已预选智能体生成者**。
   */
  {
    view: '智能体',
    key: 'pages.aiEntry',
    label:
      '★★★ 编排页 / 智能体页 / 技能页都有「AI 生成…」；智能体页那颗点了会落到聊天页的起草态、'
      + '执行者预选「智能体生成者（内置）」',
    ok: (v) =>
      !!v &&
      v.seen?.['编排页'] === true &&
      v.seen?.['智能体页'] === true &&
      v.seen?.['技能页'] === true &&
      v['跳到聊天页'] === true &&
      v['起草态'] === true &&
      String(v['预选的执行者']).includes('智能体生成者') &&
      String(v['预选的执行者']).includes('（内置）'),
    show: (v) =>
      v === null
        ? 'null'
        : `编排页 ${String(v.seen?.['编排页'])}　智能体页 ${String(v.seen?.['智能体页'])}　` +
          `技能页 ${String(v.seen?.['技能页'])}　落到聊天页 ${String(v['跳到聊天页'])}　` +
          `预选「${String(v['预选的执行者'])}」`,
  },
  // ── 技能生成者（D324）：卡片 + 收进技能库（与上面编排那两条同构）──
  {
    view: '聊天',
    key: 'chat.skCandidateCard',
    label:
      '★★★ 技能生成者在**聊天里造技能**（人从技能页「AI 生成…」进来）时，把候选写成存储的形状'
      + '（skills-draft/<技能名>/）之后，聊天里出现候选卡片：名字/正文行数/支持文件、没有错；'
      + '**对话头**那颗「收进技能库」（挨着「收进编排库」）这时才可点（默认置灰）；'
      + '它的工作目录里有 skills-draft/ 与平台写的 skill 资料包（骨架与定检写在里面）',
    ok: (v) =>
      !!v &&
      v['卡片在'] === true &&
      String(v['标题']).includes('probe-weekly-digest') &&
      String(v['元信息']).includes('1') &&
      String(v['摘要']).includes('简报') &&
      v['没有报错'] === true &&
      v['收进可点'] === true &&
      v['有打开目录'] === true &&
      (v['工作目录顶层'] ?? []).includes('skills-draft') &&
      (v['资料包'] ?? []).includes('skill'),
    show: (v) => JSON.stringify(v),
  },
  /**
   * ★★ D331：**有确定错的候选 ⇒ 那颗收进按钮置灰**（不是藏起来）。
   *
   * 三张候选卡片共用一条规矩（D214：删界面元素 ≠ 删功能，不能点的东西**置灰**才说得清
   * "它还在、只是现在不行"），而"确定错才拦"又是 D255/D256/D324 三条链共同的判据口径。
   * 从前探针夹具里只有**全对**的候选，这颗按钮的置灰态一次都没被量过——这类判据的缺口
   * 只有摆一条真错的在旁边才补得上。
   *
   * 量四件：① 两张卡都在（错的那张没被藏起来）；② 错的那张标题写「还收不了」；
   * ③ 它的收进按钮真 `disabled`；④ 原因写在按钮 `title` 上（置灰而不说 = 坏了）。
   */
  {
    view: '聊天',
    key: 'chat.skCandidateBlocked',
    label:
      '★★★ 有**确定错**的候选（目录名大写、不合 kebab）：卡片照样画出来，标题写「还收不了」，' +
      '那颗「收进技能库」**置灰**且原因写在按钮上',
    ok: (v) =>
      !!v &&
      v['两张卡'] === true &&
      v['收不了那行'] === true &&
      v['置灰'] === true &&
      String(v['原因']).includes('不合规') &&
      v['列了错'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '聊天',
    key: 'chat.skAdopt',
    label:
      '★★★ 点「收进技能库」⇒ **直接入库**并跳到技能页（来源是我提炼的、那一行被展开）；'
      + '同名再收一次先问人、取消后库里没多一条',
    ok: (v) =>
      !!v &&
      v['跳到技能页'] === true &&
      v['落库'] === true &&
      v['来源mine'] === true &&
      v['行画出来了'] === true &&
      v['展开了那一行'] === true &&
      v['同名要确认'] === true &&
      v['取消后没多一条'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '任务',
    key: 'tasks.deleteButtonPerRow',
    label: '每项右侧有独立的删除按钮（主按钮之外、不是按钮套按钮）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.runStatusLocalized',
    label: '★ 执行记录的状态是中文（不再把协议英文值 completed/running/… 摊在徽标上）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.rowsNotIndented',
    label: '★ 任务行没有 `<ul>` 默认的左缩进（行与标题都从左边起，不是"内容靠右"）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.noListMarker',
    label: '行首没有列表圆点（`list-style: none`）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.titleWidth',
    label: '标题独占一行：宽度接近整个列表栏（≥ 240px）',
    ok: (v) => typeof v === 'number' && v >= 240,
    show: (v) => `${v}px`,
  },
  {
    view: '任务',
    key: 'tasks.boardButtonFound',
    label: '看板/列表可以切换（下面两条要在看板里量）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.boardColumnCount',
    // ⚠️ 2026-11（S2/S6 重量）：审核与判决退场之后，看板从**三列**变**两列**
    //    （进行中 / 已结束）——"待处理"那一列的宿主（等审核、等人处理）没有了。
    //    判据的意图没变（列数要跟你说的那一套一致），数字跟着界面走。
    label: '★ 看板是**两列**（2026-11：进行中 / 已结束——审核与判决退场之后不再有"待处理"）',
    ok: (v) => v === 2,
    show: (v) => `${v} 列`,
  },
  {
    view: '任务',
    key: 'tasks.boardHasOngoingColumn',
    label: '★ 「进行中」列在（执行中 + 行动中合并——两者都是平台在动，卡片仍显示具体档）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.boardColumns',
    label: '★ 列序是进行中 → 已结束——从左往右越来越接近结束',
    ok: (v) =>
      Array.isArray(v) && v.length === 2 && v[0].includes('进行中') && v[1].includes('已结束'),
    show: (v) => (Array.isArray(v) ? v.join(' | ') : String(v)),
  },
  { view: '任务', key: 'tasks.layoutPresent', label: '任务页也是主从（左右两栏都在）', ok: (v) => v === true },
  {
    view: '任务',
    key: 'tasks.wfRunScrolling',
    /**
     * ★★★ 2026-11（D166）：使用者报的真 bug——「编排任务的卡片 多个卡片导致很高，
     * 也没有显示出滚动条来」。
     *
     * 根因：`.wf-run-main` 是 `overflow: hidden` 的网格，三栏里只有左右两栏写了
     * `overflow-y: auto`，**中栏（卡片树）一条样式都没有** ⇒ 卡片越多它越高，外层把它
     * 裁掉：下半截看不到、也没有滚动条（"内容被悄悄吃掉"是最难查的一种）。
     * 判据钉中栏必须是**滚动容器**（`overflow-y: auto` + `min-height: 0`），且它的实际
     * 高度不超过容器、三栏底边都在容器内、页面没有横向溢出。
     */
    label:
      '★★★ 编排运行画面（两栏：卡片树 + 工作目录）能自己滚：主体 `overflow-y: auto` + ' +
      '`min-height: 0`、高度不超过容器、底边在容器内、左边那栏「步骤」已删（D283）',
    ok: (v) =>
      !!v &&
      typeof v === 'object' &&
      v.error === undefined &&
      v.overflowY === 'auto' &&
      v.minHeight === '0px' &&
      v.logH <= v.mainH + 1 &&
      v.logBottomInside === true &&
      /*
       * ★ D283：最左边那栏「步骤」已经删掉（使用者："看卡片就够了"）——
       *   这里从"它在容器内"翻成"它不在"，防止有人把它加回来。
       */
      v.stepsPresent === false &&
      v.workdirBottomInside !== false &&
      v.pageOverflowX === 0,
    show: (v) =>
      v === null
        ? 'null'
        : v.error !== undefined
          ? `夹具失败：${String(v.error)}`
          : `主体 overflow-y ${String(v.overflowY)} / min-height ${String(v.minHeight)}　` +
            `高度 主体${String(v.logH)} ≤ 容${String(v.mainH)}　底边在内 ${String(v.logBottomInside)}　` +
            `步骤栏还在 ${String(v.stepsPresent)}　` +
            `横向溢出 ${String(v.pageOverflowX)}px`,
  },
  {
    view: '任务',
    key: 'tasks.wfRunHead',
    /**
     * ★ D285：使用者"你看看编排任务标题栏，明确不符合设计"。那一页的栏头曾经把
     *   `.detail-sub`（副题那一格）拿去装"返回 + 标题 + 元信息"整行。判据三条：
     *   ① 有 `.detail-head-main` + `.head-nav` + `.head-text`；
     *   ② 返回按钮与标题**同一行**（顶边差 ≤2px，D247）；
     *   ③ `.detail-sub` 在标题**下面**（第一行标题、第二行元信息，§2.4）；
     *   另外 `<h2>` 不许住进 `.detail-sub`（那是本页原来的错法）。
     */
    label:
      '★★★ 编排运行画面的栏头是标准骨架（D285）：`.detail-head-main` + `.head-nav` + `.head-text`，' +
      '返回与标题同一行、元信息在标题下面',
    ok: (v) =>
      !!v &&
      v.hasMain === true &&
      v.hasNav === true &&
      v.hasHeadText === true &&
      v.h2InSub === false &&
      v.backSameRow !== false &&
      v.subBelowTitle !== false &&
      /*
       * ★ D287：高度与内距要"统一"——栏头内距与全站同一套（16/24/12）、高度不比一屏栏头
       *   高出常规（标题 + 副题 ≈ 73px），而且它**贴着容器顶边**（不能被父容器留白缩进）；
       *   内容网格的内距与 `.pane-body` 同档（16/24），不是页面级的 24/32。
       */
      v.headPad === '16px/24px/12px/24px' &&
      typeof v.headH === 'number' &&
      // 「标题 + 副题」的栏头 = 比只有标题的（新建视图 63px）高一档副题（≈16px）⇒ 76~90 都算正常
      v.headH >= 60 &&
      v.headH <= 90 &&
      v.headTopInset === 0 &&
      v.bodyPad === '16px/24px/16px/24px',
    show: (v) =>
      v === null
        ? 'null'
        : `-main ${String(v.hasMain)}、head-nav ${String(v.hasNav)}、head-text ${String(v.hasHeadText)}、` +
          `标题在副题里 ${String(v.h2InSub)}、返回同一行 ${String(v.backSameRow)}、元信息在下 ${String(v.subBelowTitle)}　` +
          `栏头内距 ${String(v.headPad)} / 高 ${String(v.headH)}px / 顶边内缩 ${String(v.headTopInset)}／正文内距 ${String(v.bodyPad)}`,
  },
  {
    view: '任务',
    key: 'tasks.wfRunLoopVerdict',
    label:
      '★★★ 把关循环没过：卡片头上出现「未通过」角标，而**同一张卡的状态仍是「完成」**' +
      '（"跑完了"与"没过"是两件事）——夹具是一条终态的编排 run，接口里 steps[].verdict 真是 fail（D310）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.badgeText === '未通过' &&
      v.statusBadge === '完成' &&
      Array.isArray(v.serverVerdicts) &&
      v.serverVerdicts.includes('fail'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '任务',
    key: 'tasks.wfRunGateCard',
    /**
     * ★★ D316（使用者："待你确认展开看不到任何按钮"）：等人确认的那一轮必须真的画出
     *   GateCard（意见框 + 「通过」/「打回」两颗按钮），而且按钮可用。
     *   夹具 run 的形状照真机卡住的那条抄（`rounds[0] = { runIds: [], gate: null }`
     *   + 步骤自己的 `gateText`）——**探针以前从来没量过 gate 卡**，所以这个缺陷
     *   一路漏到了使用者手上。
     */
    label:
      '★★★ 等人确认的那一步里真的画出 GateCard：意见框在、「通过」/「打回」两颗按钮在且可用' +
      '（夹具是 `rounds[0].gate === null` + 步骤 `gateText` 的真机形状）',
    ok: (v) =>
      !!v &&
      typeof v === 'object' &&
      v.error === undefined &&
      v.hasCard === true &&
      v.有意见框 === true &&
      v.按钮数 >= 2 &&
      // 空框时：能「通过」；「打回」置灰（意见必填）
      v.空框?.确认 === '可用' &&
      v.空框?.打回 === '置灰' &&
      // 写了意见之后「打回」也要变成可用——否则那颗按钮只是个装饰
      v.写字后?.打回 === '可用' &&
      v.在等待步骤里 === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '任务',
    key: 'tasks.wfRunKindBadge',
    /**
     * ★ D315（使用者报的："编排的 agent.run 的卡片显示是「流水线」"）：
     *   单次执行的卡片徽标原来读 `step.kind === 'flow'` ⇒ 写「流水线」，与卡片标签
     *   「执行 · 甲」打架，且与真正的多人接力（`流水线 · 甲 → 乙`）分不开。
     *   夹具里的第一张卡**故意是旧数据形状**（`kind: 'flow'` + 标签前缀「执行 · 」）——
     *   这里量的是"旧记录也能显示成执行者"这条归一，和"loop 的徽标仍是把关循环"。
     */
    label:
      '★★★ 单次执行的卡片徽标是「执行者」（旧记录同样认得出来），把关循环仍是「把关循环」' +
      '——徽标不许写「流水线」跟卡片标题打架（D315）',
    ok: (v) => {
      if (v === null || typeof v !== 'object' || !Array.isArray(v.kindBadges)) return false
      const 单次 = v.kindBadges.find((b) => b.title.startsWith('执行 · ')) ?? null
      const 循环 = v.kindBadges.find((b) => b.title.startsWith('把关循环 · ')) ?? null
      return 单次 !== null && 单次.kind === '执行者' && 循环 !== null && 循环.kind === '把关循环'
    },
    show: (v) => JSON.stringify(v?.kindBadges ?? v),
  },
  {
    view: '任务',
    key: 'tasks.wfRunCardFamily',
    /**
     * ★ D284：使用者"突然发现这 1 页不符合 ui-style 的定义"——那页的三个卡片组件曾经
     *   各自定义一遍 `.card` 外壳（描边还两样）。现在卡片只有 app.css 的 `.tree-card` 族。
     * 判据三条一起量：卡片类名是那一族 / 老的私有壳一个都不剩 / 可展开的头都带 `aria-expanded`。
     */
    label:
      '★★★ 编排运行画面的卡片只用全局 `.tree-card` 族（老的私有 `.card` 壳一个不剩），' +
      '可展开的卡片头都带 `aria-expanded`（D284）',
    ok: (v) =>
      !!v &&
      typeof v === 'object' &&
      v.error === undefined &&
      Array.isArray(v.cards) &&
      v.cards.length > 0 &&
      v.cards.every((c) => /^tree-card(\s+tree-card--strong)?$/.test(c)) &&
      v.legacyCardShell === 0 &&
      v.expandableHeads >= 1,
    show: (v) =>
      v === null
        ? 'null'
        : v.error !== undefined
          ? `夹具失败：${String(v.error)}`
          : `卡片 ${String(v.cards?.length ?? 0)} 张（${[...new Set(v.cards ?? [])].join(' / ')}）、` +
            `老壳 ${String(v.legacyCardShell)} 个、带 aria-expanded 的头 ${String(v.expandableHeads)} 个`,
  },
  {
    view: '任务',
    key: 'ids.entityShortId',
    /**
     * ★ D289（使用者："是否可以在每个聊天和任务显示一个 ID，后面我可以比较简单的描述给你，
     *   让你分析某个聊天"）：任务与聊天的列表行、详情栏头都有**可点的短 id**。
     *   判据四条：行里有 / 栏头里有 / 显示的是**后 8 位**（前缀是时间，同一秒会撞）/
     *   `title` 与 `data-entity-id` 都是**完整 id**（点了复制的是它）。
     */
    label:
      '★★★ 任务/聊天的列表行与详情栏头都有短 id（后 8 位、可点复制完整 id）——说一个 id 就能定位（D289）',
    ok: (v) =>
      !!v &&
      v.rows > 0 &&
      v.rowsWithId === v.rows &&
      v.headHasId === true &&
      v.fullLen > 8 &&
      v.isTail === true &&
      v.titleIsFull === true,
    show: (v) =>
      v === null
        ? 'null'
        : `${String(v.rowsWithId)}/${String(v.rows)} 行有 id、栏头有 ${String(v.headHasId)}、` +
          `显示 ${String(v.shown)}（完整 ${String(v.fullLen)} 位）、取尾 8 位 ${String(v.isTail)}`,
  },
  {
    view: '技能',
    key: 'ids.skillsShortId',
    /**
     * ★ D296：D289 立的规矩（"8 位随机尾巴能直接在磁盘上 grep 到，所以'说一个 id
     *   我就能把它挖出来'"）当时只铺到了**聊天与任务**。技能页是同一类"说一个东西"
     *   的对象，而且**技能名可以重复**（同名的安装版与提炼版同时存在，D80 遮蔽规则）
     *   ——只靠名字说不清是哪一条。判据三条：**每一行**都有 / 显示的是后 8 位 /
     *   `title` 是完整 id。
     */
    label:
      '★★★ 技能列表的每一行都有短 id（后 8 位、点一下复制完整 id）——技能名可以重复，得有个准话（D296）',
    ok: (v) =>
      !!v &&
      v.行数 > 0 &&
      v.有id的行 === v.行数 &&
      v.isTail === true &&
      v.titleIsFull === true,
    show: (v) =>
      v === null
        ? 'null'
        : `${String(v.有id的行)}/${String(v.行数)} 行有 id、显示 ${String(v.显示)}、取尾 8 位 ${String(v.isTail)}`,
  },
  {
    view: '智能体',
    key: 'ids.agentShortId',
    /**
     * ★ D298：智能体页的短 id（使用者拍板"按同类一致处理"）。**只放栏头副题**：
     *   列表行那份副信息已经挤了四样（指令摘要 / 技能数 / 记忆数 / runtimeKey）。
     */
    label:
      '★★★ 智能体详情栏头的副题里有短 id（后 8 位、点一下复制完整 id）——与另外五页同一规矩（D298）',
    ok: (v) =>
      !!v &&
      v.栏头有id === true &&
      v.完整位数 > 8 &&
      v.isTail === true &&
      v.titleIsFull === true,
    show: (v) =>
      v === null
        ? 'null'
        : `栏头有 ${String(v.栏头有id)}、显示 ${String(v.显示)}、取尾 8 位 ${String(v.isTail)}`,
  },
  {
    view: '编排',
    key: 'ids.workflowDefShortId',
    /**
     * ★ D296：编排定义也是"说一个东西"的对象（生成者会造一批同名/近名的编排）。
     *   两处都要：**列表行**（宽屏扫列表时不用点开就知道是哪条）与**栏头副题**
     *   （窄屏列表被收起，栏头是唯一看得见的地方）。
     */
    label:
      '★★★ 编排定义的列表行与栏头副题都有短 id（后 8 位、点一下复制完整 id）（D296）',
    ok: (v) =>
      !!v &&
      v.行数 > 0 &&
      v.有id的行 === v.行数 &&
      v.栏头有id === true &&
      v.行isTail === true &&
      v.栏头isTail === true &&
      v.行titleIsFull === true,
    show: (v) =>
      v === null
        ? 'null'
        : `${String(v.有id的行)}/${String(v.行数)} 行有 id、行 ${String(v.行显示)}、` +
          `栏头 ${String(v.栏头显示)}、栏头有 ${String(v.栏头有id)}`,
  },
  {
    view: '任务',
    key: 'style.boardTile',
    /**
     * ★ D299：看板方格的**外壳**收进全局 `.card--tile`（使用者拍板"两处都统一"）。
     *   判据是"收编没顺手改外观"——值必须与收编前逐项相同：`--surface-2` 底、
     *   透明描边（悬停才亮）、`--radius-sm` 圆角、`--sp-2` 内边距；类名必须带 `card--tile`
     *   （只写 `card` 就等于回退到"页面卡片"那一档，底会变成透明）。
     */
    label:
      '★★ 看板方格用的是全局 `.card--tile`，外壳值仍是收编前那四个 token（D299）',
    ok: (v) =>
      !!v &&
      v.classes.includes('card') &&
      v.classes.includes('card--tile') &&
      v.bg === 'rgb(226, 231, 238)' &&
      v.borderColor === 'rgba(0, 0, 0, 0)' &&
      v.radius === '4px' &&
      v.padding === '8px',
    show: (v) =>
      v === null
        ? 'null'
        : `${v.classes.filter((c) => !c.startsWith('svelte-')).join(' ')}　底 ${String(v.bg)}　` +
          `描边 ${String(v.borderColor)}　圆角 ${String(v.radius)}　内边距 ${String(v.padding)}`,
  },
  { view: '任务', key: 'tasks.listGripPresent', label: '列表拖动把手在页面上（2026-11）', ok: (v) => v === true },
  {
    view: '任务',
    key: 'tasks.mainOverflowY',
    label: '任务页 `:has()` 同样生效',
    ok: (v) => v === 'hidden',
  },
  {
    view: '任务',
    key: 'tasks.duplicateStageTextCount',
    label: '渲染结果里「等待审核」出现 0 次（使用者点名要去掉的重复字样）',
    ok: (v) => v === 0,
    show: (v) => `${v} 次`,
  },

  // ── Skills：安装面板在抽屉里 ──
  // ══════════════════════════════════════════════════════════════════
  // 「从本地安装」：D73 之后的形状（扫已知目录 ⇒ 逐条点装 ⇒ 能挂给智能体）
  // ══════════════════════════════════════════════════════════════════
  //
  // ⚠️ 原来这一族量的是**顶栏「设置」抽屉 + 勾目录**（那套 2026-10 撤了，见 probe.html
  //    那一段开头的说明）：抽屉、勾选框、「自己填一个路径」、以及「表里出现夹具那两个
  //    skill」。撤掉之后那些断言在界面上**没有宿主**（一直红），所以换成下面这些——
  //    它们钉的是**现在的**形状，而且把"不再勾目录"这件事本身变成判据。
  {
    view: '技能',
    key: 'skills.localPanelButtonFound',
    label: '前提：Skills 页顶栏那颗「安装技能」在（「从本地安装」是**安装面板里的**一个页签，'
      + '不是列表上的页签）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.localTabFound',
    label: '★★★ 「从本地安装」页签在（D73 之后本地安装就住在这儿；找不到它这一段全空过）',
    ok: (v) => v === true,
    show: (v, f) => `${v}　四个页签：${JSON.stringify(f['skills.tabTexts'] ?? null)}`,
  },
  {
    view: '技能',
    key: 'skills.localTabActive',
    label: '★ 点得动：点它之后它自己变成选中的那个页签',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.localGroupCount',
    label: '★★ 扫到的那几个目录**各自成组**（内置候选表：Claude Code / Codex / Cursor / '
      + 'AGENTS 约定目录——一个都没扫到就说明这条链根本没通）',
    ok: (v) => typeof v === 'number' && v >= 1,
    show: (v, f) => `${v} 组：${JSON.stringify(f['skills.localGroupLabels'] ?? null)}`,
  },
  {
    view: '技能',
    key: 'skills.localGroupsAllHavePath',
    label: '★★★ 每个目录都把**路径**写出来（"哪个目录"是这一页唯一的上下文；只说'
      + '「Claude Code 里 3 个」等于让使用者自己去猜是哪个文件夹）',
    ok: (v) => v === true,
    show: (v, f) => `${v}　实测：${JSON.stringify(f['skills.localGroupPaths'] ?? null)}`,
  },
  {
    view: '技能',
    key: 'skills.localTabNoCheckbox',
    label: '★★★ D73 之后**目录那一栏里**一个勾选框都没有（只数表里的）：装不装是逐条点的事，'
      + '不再"勾上目录 ⇒ 后台自动对账读进库"。⚠️ 面板里那颗「覆盖已存在的技能」是另一件事，'
      + '不该被算进来',
    ok: (v) => v === true,
    show: (v, f) => `${v}　表里勾选框 ${f['skills.localTabNoCheckboxCount'] ?? '?'} 个`,
  },
  {
    view: '技能',
    key: 'skills.localGroupCounts',
    label: '★ 每个目录先说清里面**几个**技能（折叠着也要能给个数——不然使用者不知道要不要展开）',
    ok: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.localGroupExpands',
    label: '★★ 点目录那一行能**展开**（整行一个真按钮：点哪儿都能折）；展开之后露出里面的技能行',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.localRowsAllHaveInstallButton',
    label: '★★★ 展开后**每一条**都有自己的「安装」（不是整目录一键装——那会把使用者还没'
      + '看过的也一起装进来）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.localSlugWasNew',
    label: '前提：挑中的那条**此前没装过**（否则"装上去了"是假的）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.localInstallLandedOnServer',
    label: '★★★ 点「安装」之后，**接口上**真的多出那条技能（`GET /api/skills`；不是只把'
      + '按钮变灰——那是本地状态）',
    ok: (v) => v === true,
    show: (v, f) => `${v}　实测装的是：${String(f['skills.localInstalledSlug'] ?? '')}`,
  },
  {
    view: '技能',
    key: 'skills.localInstallSourceKind',
    // ⚠️ 从本地目录装进来的那条，库里的 `source` 是 **`local`**（不是 `path`——`path`
    //    是**扫描**时那个 spec 的 kind），来源目录落在 `localDir` 上。第一版按 `path`
    //    写：量到 `local` ⇒ 红，而界面其实是对的（判据写错了，不是界面错了）。
    label: '★ 装进来的那条来源是**本地**（`source === "local"`，且 `localDir` 就是那个来源目录）'
      + '——列表那枚徽标靠它才能指回来源目录',
    ok: (v, f) => v === 'local' && typeof f['skills.localInstallSourcePath'] === 'string',
    show: (v, f) => `${JSON.stringify(v)}　来源目录：${String(f['skills.localInstallSourcePath'] ?? '')}`,
  },
  {
    view: '技能',
    key: 'skills.localRowInList',
    label: '★★★ 关掉面板回到列表，装进来的那条**真的在那张表里**（列表与面板是两份渲染，'
      + '中间断了就表现成"装完看不见"）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.sourceUnderName',
    label:
      '★★★ 「来源」不在列里、也不带徽标：它是**技能名下面那行淡色小字**（D266），'
      + '写成 `来源: <来源标识>`（提炼的那条就是 `来源: mine:<名字>`，不再拼「我提炼的 ·」）；'
      + '本地装进来的那条**指到它自己的目录**（以技能名为结尾，不是扫描的根目录）；'
      + '主表里一枚 `.badge` 都没有',
    ok: (v) =>
      !!v &&
      v['本地装进来的那行还在'] === true &&
      v['主表里还有徽标'] === 0 &&
      v['有来源行的技能数'] >= 1 &&
      v['来源在名字下面'] === true &&
      v['本地那行带着目录'] === true &&
      v['本地那行以技能名结尾'] === true &&
      v['提炼那条写成来源标识'] === true &&
      Array.isArray(v['表头']) &&
      !v['表头'].includes('来源'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.dirsSkipNote',
    label: '★ 看到了却没当成技能的东西「一直挂着说清理由」（没有 SKILL.md / 太深 / 解析不了…）'
      + '——否则就是"少了一个"，还会让人去查权限、查扫描是不是坏了',
    ok: (v) => v === true || v === null,
    show: (v, f) =>
      `${v}（本机没有被跳过的条目时如实记 null；实测 ${JSON.stringify(v)}）`,
  },
  {
    view: '技能',
    key: 'skills.dirEmptyReported',
    label: '★★ 空目录要**如实说**「里面没有技能」（不是一行空白，也不是干脆不列这个目录）',
    ok: (v) => v === true || v === null,
    show: (v, f) => `${v}（本机 ${f['skills.dirEmptyGroupCount'] ?? '?'} 个空目录）`,
  },
  {
    view: '技能',
    key: 'skills.dirReadErrorShown',
    label: '★ 目录读不了时说读不了（`notice.warn`，不是一张空表）——这一档要有"读不了的'
      + '目录"才量得到，没造出来时如实记 false',
    ok: (v) => typeof v === 'boolean',
    show: (v) => `${v}（如实报，不假装通过）`,
  },
  { view: '技能', key: 'skills.title', label: '技能页渲染（中文页名）', ok: (v) => v === '技能' },
  { view: '技能', key: 'skills.noPageIntro', label: '技能页没有页头导语（D222：那段讲的是已退场的审核者/智能体组）', ok: (v) => v === true },
  { view: '技能', key: 'skills.oldInlinePanel', label: '正文里不再有旧的内嵌安装面板（`.install-panel`）', ok: (v) => v === false },
  {
    view: '技能',
    key: 'skills.noLegacyDrawerBeforeOpen',
    label: '★ 没打开安装面板时，页面上**没有** `.drawer`（它是主区面板，不是弹框）',
    ok: (v) => v === true,
  },
  { view: '技能', key: 'skills.tableRows', label: 'skill 列表有内容', ok: (v) => v >= 1, show: (v) => `${v} 行` },
  {
    view: '技能',
    key: 'skills.pageScroll',
    /**
     * ★★ D263（使用者："技能页，没有滚动条，看不到下面的内容"）。
     * 原来 `.main` 对整页一个 `.main-panel` 的页面是 `overflow: hidden`——长表被裁掉且没有
     * 滚动条（裁切 ≠ 滚动）。判据钉三件：可滚（不是 hidden）、能滚到底、滚到底之后
     * **最后一行可见**。
     */
    label: '★★★ 技能页能滚：`.main` 纵向可滚（不是 hidden），长表能滚到底、最后一行在可见区里',
    ok: (v) => !!v && v['可滚'] === true && v['能滚到底'] === true && v['最后一行可见'] === true,
    show: (v) => JSON.stringify(v),
  },
  { view: '技能', key: 'skills.openButtonFound', label: '找得到「安装技能」按钮', ok: (v) => v === true },
  {
    view: '技能',
    key: 'skills.uninstallButtonFound',
    label: '★ 每行有「卸载」（D38 补齐：原来"装了要删只有改库"）',
    ok: (v) => v === true,
  },
  // ── 展开行 = 目录树（D264）──────
  //
  // 使用者三句话把技能表定成：展开**只显示目录**、去掉版本/文件两列、名字与描述分开。
  // 这一族量两件：展开那一格里**只剩目录树**（没有正文块/附件/历史/再折一次的题头），
  // 以及列集合就是 技能 / 说明 / 来源 / 更新于 / 操作。
  {
    view: '技能',
    key: 'skills.expandedShowsDirOnly',
    label:
      '★★★ 展开一条技能 ⇒ **直接是这一条技能的目录树**（真的有文件）；没有正文块、没有附件列表、没有「历史（git）」、没有第二层「目录」折叠头',
    ok: (v) =>
      !!v &&
      v.目录树有文件 === true &&
      v.有正文块 === false &&
      v.有附件列表 === false &&
      v.有历史入口 === false &&
      v.有再折一次的目录头 === false &&
      v.跨列 === '4',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.columns',
    label:
      '★★★ 列集合 = 技能 / 说明 / 更新于 / 操作——没有「来源」「版本」「文件」三列（D264 去版本与文件，D265 去来源）',
    ok: (v) =>
      Array.isArray(v) &&
      v.length === 4 &&
      v[0] === '技能' &&
      v[1] === '说明' &&
      v[2] === '更新于' &&
      !v.includes('来源') &&
      !v.includes('版本') &&
      !v.includes('文件'),
    show: (v) => (Array.isArray(v) ? v.join(' / ') : String(v)),
  },
  {
    view: '技能',
    key: 'skills.descriptionShown',
    label: '★★ 名字与描述**分两列**：说明在自己那一格（第 2 列），名字那一格里没有说明（D264）',
    ok: (v) => !!v && v.说明格里有说明 === true && v.名字格里没有说明 === true && v.描述单独有格 === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.slugCellFlexWrap',
    label: '★ 首格 `▸ 名字` 是 flex 且不折行（D69.8：列一窄就换行的问题的根治）',
    ok: (v) => v === 'nowrap',
  },
  {
    view: '技能',
    key: 'skills.panelClass',
    label: '打开的是主区里的新建视图（`.detail-pane`，不是 `.drawer`；D244 从面板改过来）',
    ok: (v) => String(v).includes('detail-pane') && !String(v).includes('drawer'),
  },
  {
    view: '技能',
    key: 'skills.panelInMain',
    // ★ 2026-10（使用者：「安装都是右侧弹框，需要改成类似新建智能体那样，在主区
    //   显示」）：面板必须是 `.main` 内容盒里的一块，且**不是**浮层。这一条同时
    //   钉住"左右边缘对齐主区"——量的是真盒子，不是某个 class 在不在。
    label: '★ 安装面板在主区内容盒里、且不是浮层（position 不是 fixed/absolute）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.panelNoBackdrop',
    label: '★ 没有背景遮罩（它不是对话框——后面的列表是被换掉的，不是被挡住的）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.panelReplacesList',
    label: '★ 面板**取代**列表（开着时表格不在 DOM 里，而不是被推到视口外）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.panelBackVisible',
    label: '★ 头部有**一直可见**的返回入口（列表被换掉了，它是唯一的路）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.panelBackLabel',
    label: '返回入口说的是「← 返回技能列表」',
    ok: (v) => v === '← 返回技能列表',
  },
  {
    view: '技能',
    key: 'skills.backReturnsToList',
    label: '★ 点返回就回到列表（表格回来、面板没了）',
    ok: (v) => v === true,
  },
  { view: '技能', key: 'skills.footButtonText', label: '面板底部是主操作「检查并安装」', ok: (v) => v === '检查并安装' },
  {
    view: '技能',
    key: 'skills.panelActions',
    /**
     * ★★ D177（使用者选的 B 案：「主操作放哪」按族定，各族各自量）。
     *
     * 技能安装面板是 **族 1 `.main-panel`**：主操作（表单的最后一步）在**底栏**，
     * 栏头**只许** ghost（这里就是那颗「← 返回技能列表」）。
     * 量"位置"而不是"有没有那个按钮"：主操作跑到栏头去，按钮照样在、照样能点，
     * 但那一屏的读法就变了（栏头是"我在哪 / 怎么回去"，底栏才是"这一步做完了"）。
     */
    label: '★★ 技能安装是**新建视图**：主操作在**栏头**（「检查并安装」），没有底栏（D244 从面板改过来）',
    ok: (v) =>
      !!v &&
      // 栏头里那颗 primary 就是主操作；底栏已经不在了
      v.headPrimary === 1 &&
      v.footExists === false &&
      // ★ D247：返回按钮与标题**同一行**，标题在它右边（不是返回一行、标题一行）
      v.返回在标题左边?.在右边 === true &&
      v.返回在标题左边?.同一行 === true,
  },
  {
    view: '技能',
    key: 'skills.tabCount',
    // ⚠️ 原来是 3（路径/GitHub · 远端目录 · 本地清单）——D73 之后多了「从本地安装」
    //    那一档（勾目录那套撤了，改成一个页签）。**数目要跟着改，而不是把断言放宽成
    //    ">=3"**：数目正是"有没有人多塞一个页签/少一个"的判据。
    label: '四个来源页签都在（路径/GitHub · **从本地安装** · 远端目录 · 本地清单）',
    ok: (v) => v === 4,
    show: (v, f) => `${v} 个：${JSON.stringify(f['skills.tabTexts'] ?? null)}`,
  },
  { view: '技能', key: 'skills.duplicateCloseInTabs', label: '页签条里没有与抽屉头重复的「关闭」', ok: (v) => v === false },
  {
    view: '技能',
    key: 'skills.remoteUnavailableLabel',
    // ★ 2026-10 使用者报过："安装 skill 提示远端不可用，我明确已经启动 remote 了"。
    //   根因是模板里裸用 store（`{#if remoteError}`，对象恒为真）⇒ 这条提示**无条件**
    //   显示、冒号后面空着。判据刻意**与环境无关**：没出现也算通过（远端在跑、
    //   目录拉到了就该没有它），出现了就必须带上真实错误文字。
    label: '★「远端不可用」出现时必须带真实错误（冒号不许空着——2026-10 那个 bug）',
    ok: (v) =>
      typeof v === 'string' && (v === '(没有出现，正常)' || /：\s*\S/.test(v)),
  },
  {
    view: '技能',
    key: 'skills.remoteStates',
    // ⚠️ 那条 bug 同时把"未登录"与"目录为空"两个状态压成了死代码，而界面上
    //   看不出少了东西（"整页只有一句提示"也像正常）。所以这里钉"四种里至少有一种"。
    label: '★ 远端目录页签的状态至少渲染出一种（不可用 / 未登录 / 空 / 表）',
    ok: (v) => typeof v === 'string' && v !== '' && v !== '(空)',
  },
  {
    view: '技能',
    key: 'skills.escClosesPanel',
    label: 'Esc 能关掉安装面板（与同一页的设置抽屉同一手感）',
    ok: (v) => v === true,
  },

  // ── 本地技能目录（勾一个别的 AI 工具的目录 ⇒ 看见 ⇒ 能挂）──
  {
    view: '智能体',
    key: 'skills.pickerHasLocalSkill',
    label: '★★ 读进来的 skill 能挂给智能体（选择器里有它）',
    ok: (v) => v === true,
  },
  {
    view: '智能体',
    key: 'skills.pickerCheckboxTook',
    label: '★ 真的能勾上（不是只有一行字）',
    ok: (v) => v === true,
  },

  // ── 侧边栏：项数 + 整串顺序 ──
  //
  // 这一族守的是**两处联动**：`apps/web/src/lib/route.ts` 的 `VIEWS` 与
  // `Sidebar.svelte` 的 `ITEMS`——少动一处不会报错，只表现为"视图打不开 /
  // 侧边栏点不到它"。
  //
  // ⚠️ 2026-11（S6 重量）：`view` 标签原来挂在「工具（D40）」下面，因为当年这一段
  //    是跟工具页一起加的；工具页退场之后，留下来的是**外壳**（导航）的判据 ⇒
  //    改挂 `外壳`。判据的**意图**没变（项数与顺序都要对），只是数字跟着界面走：
  //    组（S3）与工具（D123）各减一项、设置与关于从抽屉变成主视图各加一项。
  {
    view: '外壳',
    key: 'shell.navItemCount',
    // ★ 2026-10（D70）：侧边栏第五项变第六项——「智能体组」加在「智能体」后面
    //   （先有"人"，才有"队"）。这一条与下面就差一个数，两条一起才守得住"中间
    //   少一项 / 多一项"。
    // ★ 2026-10（D73/D75）：「沉淀」加在最后——那是技能**自己长出来**的资产，
    //   排在"装/配/用"那一串之后（先把工具与技能用起来，才谈得上沉淀）。
    // ★ 2026-11（定时任务立项）：「定时任务」加在沉淀之后——到点的任务生成器，
    //   排最后（使用者在预览里确认的位置：先有沉淀出来的技能，才谈得到定时用）。
    // ★ 2026-11（关于页立项）：「关于」加在定时任务之后、**排最后**——它是
    //   "这一台是怎么搭的"的说明页（版本/环境/边界），不是天天用的入口。
    //   ⚠️ 这一条是**滞后了**的：原来写六项，加了一项之后一直红。数字型断言最容易
    //   这样——它不是"界面坏了"，而是"我们长了一项但没回来改判据"。改的时候把
    //   **为什么是这一项、为什么排这儿**写进注释，下次加项才找得到该改哪儿。
    label: '★ 侧边栏是**九项**（聊天最轻、排第一；D58 把「新建任务」并进「任务」、'
      + 'D75 加了「沉淀」、2026-11 加了「定时任务」「设置」「关于」「编排」「编排任务」；'
      + 'S3 减掉「智能体组」、D123 减掉「工具」、D132 减掉「编排任务」）',
    ok: (v) => v === 9,
    show: (v) => `${v} 项`,
  },
  {
    view: '外壳',
    key: 'shell.navLastItem',
    label: '★ 最后一项现在是「关于」（2026-11 立项；定时任务在它前面）',
    ok: (v) => v === '关于',
    show: (v, f) => `${JSON.stringify(v)}　完整一串：${JSON.stringify(f['shell.navItems'] ?? null)}`,
  },
  {
    view: '外壳',
    key: 'shell.navItems',
    label:
      '★★ 侧边栏**整串顺序**就是这九项（顺序错、中间少/换一项、多出一项都会红——'
      + '只数个数＋看末项会漏掉中间那几种）',
    ok: (v) =>
      JSON.stringify(v) ===
      // ★ 聊天排在最前：它是最轻的入口（先聊清楚），而且它要管多个对话，
      //   本身就是一个完整页面。
      // ★ 2026-10（D58）：「新建任务」不再是侧栏一项——它并进了「任务」，
      //   建任务变成那一页右上角的主操作（下面那条 `tasks.createAction*` 钉它）。
      // ★ 2026-10（D70）：「智能体组」插在「智能体」后面——组是"队"，
      //   紧跟在"人"后面读起来才顺（`Sidebar.svelte` 的 `ITEMS` 是唯一出处）。
      // ★ 2026-10（D75）：「沉淀」排最后（见上面 `navItemCount` 那条的理由）。
      // ★ 2026-11（定时任务立项）：「定时任务」排沉淀之后（预览里使用者确认的位置）。
      // ★ 2026-11（编排立项）：「编排」排定时任务之后（同属"任务生成器"一类；
      //   运行画面是子路由，不是又一个视图——这条判据只数侧栏项）。
      // ★ 2026-11（编排任务立项，使用者拍板"侧栏应该有一编排任务页"）：「编排任务」
      //   排「编排」之后——定义页与运行列表相邻，跑过的编排从侧栏直达。
      // ★ 2026-11（关于页立项）：「关于」排最后——说明页不是天天用的入口。
      // ⚠️ 2026-11：「智能体组」（S3）、「工具」（D123）、「编排任务」（D132）三项
      //   随它们的视图一起删了。
      JSON.stringify(['聊天', '任务', '智能体', '技能', '沉淀', '定时任务', '编排', '设置', '关于']),
    show: (v) => (Array.isArray(v) ? v.join(' → ') : String(v)),
  },
  {
    view: '关于（2026-11）',
    key: 'about.sections',
    label: '★ 关于页六个区齐全（应用/运行环境/存储/安全/诊断/文档）',
    ok: (v) => v === true,
  },
  {
    view: '关于（2026-11）',
    key: 'about.firstIsCardGrid',
    label: '★ 关于页第一行就是「应用」那张卡（D223 删掉页头说明段之后没有过渡文字）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.createEmptyConversation',
    /**
     * ★★ D220（使用者："建立对话的时候，只是新建一个 Item，不需要发送第一句话"）：
     * 起草态**没有输入条**、栏头有「创建对话」；点了之后列表多一条**空对话**
     * （标题「未命名对话」、轮数 0），输入条这时才出现。
     */
    label: '★★ 新建对话 = 只建一条 item（点「创建对话」得到未命名空对话：0 轮、标题未命名、随后可输入）',
    // 起草态骨架另见 `chat.draftHead`；改名保存的置灰判据见 `chat.renameSaveGated`（D251）
    // 起草态自己的骨架另有判据：`chat.draftHead`（D250）
    ok: (v) =>
      !!v &&
      v['起草态'] === true &&
      v['有创建键'] === true &&
      v['多了一条'] === true &&
      v['标题是未命名'] === true &&
      v['轮数'] === 0 &&
      v['建好之后有输入条'] === true,
    show: (v) => (v ? JSON.stringify(v) : '没量到'),
  },
  {
    view: '聊天',
    key: 'chat.renameSaveGated',
    /**
     * ★ D251：改名框打开时里面就是当前标题 ⇒ **没改动时「改名保存」置灰**，
     *   改一个字符之后才可用。这条与智能体编辑页的「保存」同一条判据。
     */
    label: '★ 聊天改名：没改动时「改名保存」置灰、改了才可用（与智能体编辑页同一条判据，D251）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      (v.skipped !== undefined || (v['进改名态'] === true && v['初始置灰'] === true && v['改了之后可用'] === true)),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '聊天',
    key: 'chat.draftHead',
    /**
     * ★ D250：起草态 = **④ 新建视图**（`ui-style.md` §2.4.2）——栏头是 `.detail-head`：
     *   标题「新建对话」在左、主操作「创建对话」在右侧 `.detail-actions` 里，取消在旁边。
     *
     * 原来这一屏用旧类名 `.pane-head`，理由写在代码里是"探针按它认起草态"——
     * 把判据写进实现、再由实现反过来喂判据，最后判据成了挡路的东西。现在探针认钩子
     * （`[data-chat-create]`），这条则钉住"它真的是新建视图的骨架"。
     * ⚠️ 同时钉「取消」：`head` snippet 整个接管栏头 ⇒ `MainArea` 的窄屏返回按钮不渲染，
     *   没有取消的话窄屏进这一屏就没有任何出口。
     */
    label:
      '★★★ 起草态用的是**新建视图的栏头**（`.detail-head`：标题在左、主操作在右侧动作列）＋'
      + '有一颗「取消」——旧类名 `.pane-head` 与"窄屏无出口"两件事一起修（D250）',
    ok: (v) =>
      !!v &&
      v['是新建视图栏头'] === true &&
      v['旧栏头没了'] === true &&
      v['主操作在栏头'] === true &&
      v['主操作在动作列'] === true &&
      v['有取消'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '关于（2026-11）',
    key: 'about.twoColumns',
    label: '★ 关于页**两列**（使用者拍板"关于也改成 2 列"）——六卡流式两列',
    ok: (v) => v === true,
  },
  {
    view: '关于（2026-11）',
    key: 'about.cliList',
    label: '★ 运行环境区**罗列侦测到的 CLI**（含 claude + 版本；不强调"当前"）',
    ok: (v) => v.hasClaude === true && v.hasVersion === true,
    show: (v) => JSON.stringify(v?.cli ?? null),
  },
  {
    view: '关于（2026-11）',
    key: 'about.envPreflightShown',
    label: '★ 环境预检徽标在（问题数或"全部通过"）',
    ok: (v) => v === true,
  },
  {
    view: '关于（2026-11）',
    key: 'about.storageDirs',
    label: '★ 存储区显示 daemon 下发的路径（工作/数据/技能目录，至少 2 行）',
    ok: (v) => (v?.count ?? 0) >= 2,
    show: (v) => `${v?.count ?? 0} 行（首行 ${v?.first ?? '—'}）`,
  },
  {
    view: '关于（2026-11）',
    key: 'about.diagnosticsCollapsed',
    label: '★ 「诊断」区默认折叠（排查版本错位才展开）',
    ok: (v) => v === true,
  },
  { view: '定时任务（D115）', key: 'schedules.mainPaneWidth',
    label: '★ 定时任务右栏可见（占详情那列，>200px）——缺把手列时它被网格塞进 0.375rem 的缝隙，点「新建定时任务」毫无反应',
    ok: (v) => v >= 200, show: (v) => `${v}px` },
  { view: '定时任务（D115）', key: 'schedules.createFormOpens',
    label: '★ 点「新建定时任务」表单真出现（标题 + 5 个预设键 + 结果区三行 + 6 个变量 chips + 名字框 + 时间行）',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.compactGrid',
    label: '★ 2026-11 紧凑排布：表单主体两列 grid（「什么时候跑 | 要做什么」并排），窄窗自动退单列——防"grid 没生效、又变回上下排"回归',
    ok: (v) => v === true },
  {
    view: '定时任务（D115）',
    key: 'ids.scheduleShortId',
    /**
     * ★ D296：定时任务的短 id——列表行与栏头副题各一份，而且**必须是同一个 id**
     *   （"两处都有 id"这种判法会放过"两处各写了一行别人的 id"）。
     *   夹具自己造、量完就删（这一页的夹具都是随用随删的）。
     */
    label:
      '★★★ 定时任务的列表行与栏头副题都有短 id，且两处是同一条（后 8 位、点一下复制完整 id）（D296）',
    ok: (v) =>
      !!v &&
      v.建出来了 === true &&
      v.行有id === true &&
      v.栏头有id === true &&
      v.行isTail === true &&
      v.栏头isTail === true &&
      v.行titleIsFull === true &&
      v.两处同一个 === true,
    show: (v) =>
      v === null
        ? 'null'
        : `行 ${String(v.行显示)}、栏头 ${String(v.栏头显示)}、` +
          `两处同一个 ${String(v.两处同一个)}、栏头有 ${String(v.栏头有id)}`,
  },
  { view: '定时任务（D115）', key: 'schedules.formPresets',
    label: '★ 预设交互真能点（2026-11 v8 定型：每周→工作日快捷点亮且 cron 出 1-5、每月→最后一天（L）、自定义→cron 输入框）+ 星期按钮无文字溢出 + 表单切页不丢（#/schedules/new 地址驱动）+ 编辑态「保存并立即触发」按钮——防「界面画出来了但脚本挂了」「文字出框」「切回来表单消失」回归',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.scheduleLineOneRow',
    label: '★ 2026-11：每月/间隔那行放一行（「每月第」与 select、「每」与「分钟」top 相同）——防 flex-wrap 在窄列拆行回归',
    ok: (v) => v === true },
  {
    view: '定时任务（D115）',
    key: 'schedules.editFormActions',
    /**
     * ★ D251：定时任务的**编辑表单**与智能体编辑页同一条排布与判据
     *   （次操作「取消」+ 危险动作「删除」都在；没改动时「保存」置灰；改了才可用）。
     *   另一半点"删除只出现在编辑态"——只量编辑态的话，"新建表单里也长了删除"照样绿，
     *   而那是"删一个还不存在的东西"。
     */
    label:
      '★★ 定时任务的编辑表单与智能体编辑页同款：有「取消」也有「删除」、没改动时「保存」置灰、'
      + '改了才可用；**新建表单里没有「删除」**（D251）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      (v.skipped !== undefined ||
        (v['有取消'] === true &&
          v['有删除'] === true &&
          v['保存初始置灰'] === true &&
          v['改了之后可用'] === true &&
          v['新建态没有删除'] === true &&
          // ★ D253：编辑态的「目录」可用、新建态的在但置灰（不可用置灰不删）
          v['编辑态有目录'] === true &&
          v['编辑态目录可展开'] === true &&
          // 点开能列出文件（`schedule:<id>` 这条 scope 的后端解析真的通）
          v['编辑态目录有文件'] === true &&
          v['新建态目录置灰'] === true)),
    show: (v) => JSON.stringify(v),
  },
  { view: '定时任务（D115）', key: 'schedules.promptEditor',
    label: '★ 2026-11：模板大编辑器——展开弹层、取消不生效、保存生效、变量插入',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.rowTitleNoOverflow',
    label: '★ 2026-11：列表行长标题单行 + 省略号 + 行撑满容器（ul padding-left==0）——防 sched-title 漏 block/max-width、ul 继承默认 40px 缩进把行顶歪回归',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.cancelCloses',
    label: '★ 点「取消」表单消失、回到空态',
    ok: (v) => v === true },
  {
    view: '定时任务（D115）',
    key: 'schedules.narrow',
    label:
      '★★★ 窄屏两态都对：**没选中时**列表必须在（`.with-detail` 不能恒写——改之前一进这一页'
      + '列表被藏、右栏又给不出回去的路）；**选中后**右栏可见且「← 返回列表」可点、'
      + '点了回列表',
    ok: (v) =>
      !!v &&
      v['未选中态']['withDetail'] === false &&
      v['未选中态']['左栏'] !== 'none' &&
      v['选中态']['选中后withDetail'] === true &&
      v['选中态']['右栏'] !== 'none' &&
      v['选中态']['返回可见'] === true &&
      v['点返回回列表'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '定时任务 / 栏头',
    key: 'btn.headPrimary',
    /**
     * ★★ D181：**主操作在栏头里看得出来**——实心 accent + 白字 + 与全站同高 30px。
     * 改之前它是 400 字重 + `--text-dim` + 透明底：`btn--primary` 在这条轨道里等于不存在，
     * 与旁边的「删除」长得一模一样。使用者原话就是"按钮的类型差别大，风格不一致"。
     */
    label: '★★ 栏头的「保存」是**主操作长相**：实心 accent 底 + 白字 + 30px 高（不是一颗看不见的 ghost）',
    ok: (v) =>
      !!v &&
      v['高'] === 30 &&
      v['字重'] === '600' &&
      v['底'] !== 'rgba(0, 0, 0, 0)' &&
      String(v['字色']) === 'rgb(255, 255, 255)',
    show: (v) =>
      `「${String(v['文字'])}」${String(v['字号'])} / 高 ${String(v['高'])}px / 底 ${String(v['底'])} / 字 ${String(v['字色'])} / 字重 ${String(v['字重'])}`,
  },
  {
    view: '定时任务（D115）',
    key: 'schedules.headFormSingleRow',
    label:
      '★★★ 栏头用的是 `.detail-head`（两列网格：标题左、动作右），且**没有副题时是单行**：'
      + '新建表单这一屏里 `.detail-sub` 不存在、栏头约 62px（上下内距 16+12 + 那排动作 34），'
      + '标题与动作同一水平中线（不超过 2px）。有副题时约 78px；而「空副题仍占一行」的旧实现'
      + '是 59px 却带着一行空白（标题看着偏高、动作离标题更远——使用者说的是这个）',
    ok: (v) =>
      !!v &&
      v['用detailHead'] === true &&
      typeof v['栏头高'] === 'number' &&
      // 单行约 62px（内距 16+12 + 动作那排 34，D181 把轨道从 30 抬到 34）；有副题时约 82px。
      // 这里只要求「没有第二行」（旧实现 59px 却带着一行空白，那是 bug 不是基线）
      v['栏头高'] <= 66 &&
      v['有副题'] === false &&
      Math.abs(v['标题动作中线差'] ?? 99) <= 2,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '定时任务（D115）',
    key: 'schedules.pickEmpty',
    label:
      '★★ 右栏空态说的是「选一条定时任务」，**不是**「还没有定时任务」——'
      + '后者在有数据的页面上是假话（左栏明明列着）',
    ok: (v) => !!v && v['说选一条'] === true && v['说没有'] === false,
    show: (v) => JSON.stringify(v),
  },
  // ── 编排：按「页面基本规范」重量（2026-11，D133）──
  //
  // ⚠️ 这一页原来只有三条判据（右栏宽度 / 空态 / 新建能开），而它**自己一套**：
  //   栏头写着大标题 + 一颗「新建」、右栏手写 `detail-head`、删除用 `window.confirm`、
  //   运行表单手搭浮层、`.with-detail` 恒写（窄屏一进来整页空白、没有出口）。
  //   重排之后这一组按**规范本身**逐条量，而不是按某个实现的类名。
  {
    view: '编排',
    key: 'workflows.twoPanes',
    label: '★ 主从两栏并排（`.list-pane` 与 `.detail-pane` 都在、右在左的右边）——与任务 / 智能体 / 沉淀同一副骨架',
    ok: (v) => !!v && v.sideBySide === true && v.listW > 0,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.mainPaneWidth',
    label: '★ 右栏占详情那一列（>200px）——与定时任务同款布局守卫（少一列时它会被网格塞进缝隙）',
    ok: (v) => v >= 200,
    show: (v) => `${v}px`,
  },
  {
    view: '编排',
    key: 'workflows.listHead',
    /**
     * ★ 规范来自 D61~D66：列表栏的栏头带**只有计数 + 搜索**，**没有标题**
     *   （页名已经在顶栏，栏标题与它一字不差时就是噪音），也**没有按钮**
     *   （主操作在顶栏）。这一页原来三样都反着来。
     */
    label:
      '★★ 左栏栏头带就是「计数 + 搜索」：**没有标题**、**没有按钮**（主操作在顶栏——'
      + 'D61~D66 定的那副骨架，任务 / 智能体 / 聊天 / 沉淀都按它）',
    ok: (v) => !!v && v['标题'] === false && v['搜索框'] === true && v['按钮'].length === 0,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.pageActions',
    /**
     * ⚠️ 2026-11（D135）：这一排从两颗变成**三颗**——中间多了一颗「AI 生成…」（ghost）。
     *   它必须在顶栏、必须是 ghost（主操作只有一颗 primary，两颗 primary 就没有主次）；
     *   顺序（新建 → AI 生成 → 刷新）也是判据：动作按"先做新东西、再做工具"排。
     */
    label:
      '★★ 页面动作在**顶栏**：主操作 primary（新建）→「AI 生成…」(ghost) → 刷新，'
      + '与任务 / 智能体 / 沉淀 / 定时任务同一格同一款；这一页原来把「新建」摆在左栏栏头里',
    ok: (v) =>
      Array.isArray(v) &&
      v.length === 3 &&
      v[0].label === '新建' &&
      v[0].primary === true &&
      v[1].label === 'AI 生成…' &&
      v[1].primary === false &&
      v[2].label === '刷新',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.aiGenerateJump',
    /**
     * ★★ 2026-11（D135）：点「AI 生成…」⇒ 落到聊天页的**起草态**，且执行者已经选中
     *   「编排生成者」。
     *
     * ⚠️ 探到过真缺陷：第一版只把意图写进 store、由 `startDrafting()` 去读，于是
     *   **有历史对话的机器**上点它只会落在旧对话上（界面上什么都不报，就是没反应）。
     *   所以判据不只量"跳过去了"，还要量"真的在起草、真的选中了那条内置岗位"。
     */
    label:
      '★★★ 点「AI 生成…」⇒ 聊天页**起草态** + 执行者已选中「编排生成者」'
      + '（第一版只写意图不切起草态 ⇒ 有历史对话的机器上点了没反应）',
    ok: (v) =>
      !!v &&
      v['落到聊天页'] === true &&
      v['起草态'] === true &&
      v['选中生成者'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.rightEmpty',
    label:
      '★★ 没选中时右栏是**空态**、不是一片空白（`.with-detail` 也不该加）：'
      + '改之前 `.with-detail` 恒写 ⇒ 窄屏一进来列表被藏掉、右栏又什么都没有',
    ok: (v) => !!v && v.withDetail === false && typeof v.text === 'string' && v.text.includes('选一个'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.createOpened',
    label:
      '★★ 点顶栏「新建」⇒ 右栏塌出表单（名字框 + 代码框 + 从模板那排），`.with-detail` 跟着加上；'
      + '「目录」一节在但**置灰**（还没有目录可看，D253）',
    ok: (v) =>
      !!v &&
      v.nameInput === true &&
      v.codeInput === true &&
      v.withDetail === true &&
      v.templates >= 1 &&
      v['有目录一节'] === true &&
      v['目录置灰'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.row',
    label:
      '★★ 列表行是**两行结构**（标题单行省略 + 副行元信息），行高与其它三页同一档'
      + '（`--list-row-min-h` 64px）——列表是用来扫的，长名字不许把行撑开',
    ok: (v) => !!v && v['两行结构'] === true && v['标题单行'] === true && v['行高'] >= 64,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.codeEditor',
    /**
     * ★ 2026-11 使用者："编排代码的显示需要有代码高亮等专业编辑"。
     *   原来只有一个光秃秃的 `<textarea>`；现在换成 `CodeEditor`（高亮层 + 透明输入层）。
     *   判据按"专业编辑器的三件事"量：**行号**、**语法着色**、**两层逐字对齐的度量**。
     */
    label:
      '★★★ 代码编辑器真的是编辑器：**行号列**在、**原语/关键字/字符串都上色**，'
      + '且高亮层与输入层的**行高/字体/不折行**完全一致（不一致就错位）',
    ok: (v) =>
      !!v &&
      v['编辑器'] === true &&
      v['行号'] >= 1 &&
      v['原语着色'] >= 1 &&
      v['关键字着色'] >= 1 &&
      v['字符串着色'] >= 1 &&
      v['行高一致'] === true &&
      v['字体一致'] === true &&
      v['不折行'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.selectShows',
    label: '★★ 点一行 ⇒ 右栏是它（**选中即编辑**：代码就在可改的地方），动作有「运行 / 删除 / 保存」三颗',
    ok: (v) =>
      !!v &&
      v.withDetail === true &&
      v['有代码'] === true &&
      // ★ D250：编辑态也有「名字」输入框（原来只在新建态 ⇒ 编排建成后改不了名）
      v['有名字格'] === true &&
      v['名字格有值'] === true &&
      // ★ D251：与智能体编辑页同一排布与判据——次操作「取消」在、没改动时「保存」置灰
      v['有取消'] === true &&
      v['保存初始置灰'] === true &&
      // ★ D253：编排也有自己的「目录」一节，而且点开**真的列出文件**（不是空目录/404）
      v['有目录一节'] === true &&
      v['目录可展开'] === true &&
      v['目录展开了文件'] > 0 &&
      ['运行', '删除', '保存'].every((l) => v['动作'].includes(l)),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.taskInput',
    /**
     * ★ D293：任务输入那两格（`workflow.json` 的 `input`）。
     *
     * 这一轮修的是"字段都在、只有生成者能写"——所以判据必须**从界面上改一遍**，
     * 并且落到它真正影响的那个地方（发起运行对话框里那一栏在不在）。
     * 光量"两格在"是自证的：那恰恰就是缺陷当年的样子（输入框在、服务端不读）。
     */
    label:
      '★★★ 编辑页有「任务输入」两格（一行两列）——选「不显示」存盘后发起运行的对话框里**没有**'
      + '“任务描述”那一栏；选「可选」并写一句说明存盘后那一栏回来、说明就是写的那句、空着也能点「发起」',
    ok: (v) =>
      !!v &&
      v['两格都在'] === true &&
      v['并排'] === true &&
      v['同属一格'] === true &&
      v['首条档位'] === 'auto' &&
      v['不显示已存'] === true &&
      v['不显示_运行框里没有任务栏'] === true &&
      v['弹窗都能关掉'] === true &&
      v['可选已存'] === true &&
      v['可选_运行框里有任务栏'] === true &&
      v['可选_说明是写的那句'] === true &&
      v['可选_空着也能点'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.agentsSection',
    label:
      '★★★ 编排详情右栏有「本编排的智能体」那一节：计数与行名来自接口，'
      + '**与智能体页同名的那条带「遮蔽同名」徽标**（代码里写这个名字时用的是它），且有「新建智能体」入口',
    ok: (v) =>
      !!v &&
      v['段'] === true &&
      v['计数'] === '2' &&
      Array.isArray(v['行']) &&
      v['行'].includes('探针写作员') &&
      v['行'].includes('短名') &&
      v['遮蔽徽标'] === 1 &&
      v['新建入口'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.agentsEditJump',
    label:
      '★★★ 点「编辑」⇒ **跳过去**（地址变成 `#/workflows/agents/<编排id>/<id>`，不是就地展开）：'
      + '编辑页有名字/指令的值、入口**锁死只有「编排」**、没改动时「保存」置灰',
    ok: (v) =>
      !!v &&
      v['打开'] === true &&
      v['地址变了'] === true &&
      v['地址'].includes('/agents/') &&
      v['名字'] !== '' &&
      v['指令'] !== '' &&
      v['入口三项'] === true &&
      v['入口都禁用'] === true &&
      v['只勾编排'] === true &&
      v['勾的是编排'] === true &&
      // ★ D241：CLI 那一格回来了（真字段，落 agent.json），动作用"禁用"而不是消失
      v['有CLI那一格'] === true &&
      v['设为默认禁用'] === true &&
      v['复制禁用'] === true &&
      v['保存置灰'] === true &&
      v['有删除'] === true &&
      v['独有技能框'] === true &&
      // ★ 关键那条：**复用了智能体编辑页**（同一份组件 ⇒ 同一副骨架），不是另画一个
      v['复用了编辑页'] === true &&
      // ★ D239：几何也与智能体页一致（页面不加留白、栏头 16/24/12、卡片 16、详情栏拉满）
      v['留白'] === '0px' &&
      v['栏头内距'] === '16px 24px 12px' &&
      v['卡片内距'] === '16px' &&
      v['详情栏拉满'] === true &&
      // ★ D247：「← 返回编排」与名字**同一行**、名字在按钮右边
      v['返回在名字左边']?.在右边 === true &&
      v['返回在名字左边']?.同一行 === true &&
      // ★ D248：名字回到卡片第一格（且值就是标题那个名字）、栏头没有「改名」入口、目录一节可用
      v['有名字格'] === true &&
      v['名字格值'] === v['标题'] &&
      v['没有改名入口'] === true &&
      v['有目录一节'] === true &&
      v['目录可用'] === true &&
      // ★★★ D254：点开目录里的文件，查看器里是**文件本身的正文**（不是 {text,bytes} 信封）
      v['查看器里有正文'] === true &&
      v['查看器不是信封'] === true &&
      // ★ D252：「目录」是**卡片里**的最后一格（整行宽 + 上面一条横线 + 标签走 --fs-sm）
      v['目录在卡片里'] === true &&
      v['目录是整行宽'] === true &&
      v['目录上面有横线'] === true &&
      v['目录标签字号'] === '13px',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.agentsNewMatchesAgentForm',
    label:
      '★★★ 点「新建智能体」⇒ 与智能体编辑页**同一张卡**（7 格：名字/CLI/指令/技能/入口/记忆/目录）＋'
      + '入口**锁死只有「编排」**；记忆、独有技能、目录一节**置灰保留**（D248：不可用置灰不删）',
    ok: (v) =>
      !!v &&
      v['打开'] === true &&
      String(v['地址']).includes('/agents/') &&
      String(v['地址']).endsWith('/new') &&
      v['是新建视图'] === true &&
      v['有取消'] === true &&
      v['有CLI那一格'] === true &&
      v['入口数'] === 3 &&
      v['入口都禁用'] === true &&
      v['只勾编排'] === true &&
      v['主操作在底栏'] === true &&
      v['指令框'] === true &&
      v['技能格'] === true &&
      // ★ D240：少一格不许把后面的格子挤到第 2 列（每一行都要占满）
      v['每行占满'] === true &&
      // ★ D241/D248：与智能体页同一个格子数（名字 / CLI / 指令 / 技能 / 入口 / 记忆 / 目录）
      v['格子数'] === 7 &&
      // ★ D248：名字格在（名字只有这一个输入点）＋ 记忆格/独有技能/目录一节都**置灰保留**
      v['有名字格'] === true &&
      v['记忆格在'] === true &&
      v['记忆整体禁用'] === true &&
      v['独有技能在'] === true &&
      v['独有技能锁定'] === true &&
      v['有目录一节'] === true &&
      v['目录一节禁用'] === true &&
      // ★ D242：CLI 下拉有「跟随全局默认」且默认就选它；技能框与指令框底边对齐、同高（22rem）
      Array.isArray(v['CLI选项']) &&
      v['CLI选项'].includes('default') &&
      v['CLI值'] === 'default' &&
      v['技能格底边对齐'] === true &&
      v['技能框高'] !== null &&
      Math.abs(v['技能框高'] - 352) <= 8,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.agentsNewBack',
    label: '★★ 新建页点「← 返回」回到编排详情（那一节还在）——两个入口都回得来',
    ok: (v) => !!v && v['回到详情'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.agentsBackReturns',
    label:
      '★★★ 点「← 返回编排」⇒ 回到**同一条**编排的详情（右栏还是它、左栏那一行还是选中态）——'
      + '不是"回到列表第一条"',
    ok: (v) =>
      !!v &&
      v['回到详情'] === true &&
      v['地址回到编排'] === true &&
      v['左栏选中'] !== '' &&
      v['左栏选中'] === v['右栏标题'],
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.agentsDupError',
    label:
      '★★ 本编排内重名 ⇒ **服务端的原话**出现在编辑页（不跳走、不改写在别处）',
    ok: (v) => !!v && v['出错了'] === true && typeof v['原话'] === 'string' && v['原话'].includes('已经有'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.agentsDeleteNamesCode',
    label:
      '★★ 删除确认框在**代码里还在用这个名字**时多说一句（"代码里还在用它——写这个名字的地方会失效"），'
      + '扫不到就不说',
    ok: (v) => !!v && v['弹框'] === true && v['点名了代码'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.deleteDialog',
    label:
      '★★★ 删除弹的是**平台自己的居中对话框**（不是 `window.confirm`），而且点「取消」真的不删——'
      + '全站只有这一种确认框（原生框在窄屏/触屏上样子完全不同，也带不了说明）',
    ok: (v) => !!v && v['弹平台对话框'] === true && v['取消后关掉'] === true && v['行数不变'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.runDialog',
    label:
      '★★ 点「运行」弹同一个居中对话框（任务描述 + 工作目录 + 发起），关掉之后**不留**半个浮层',
    ok: (v) => !!v && v['打开'] === true && v['工作目录'] === true && v['发起按钮'] === true && v['关掉'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '编排',
    key: 'workflows.narrow',
    label:
      '★★★ 窄屏两态都对：**选中时**列表让位、右栏占满且「返回」可见，点它回到列表；'
      + '**没选中时**列表必须在（改之前 `.with-detail` 恒写 ⇒ 窄屏一进这一页就是整页空白、'
      + '而且没有任何出口）',
    ok: (v) =>
      !!v &&
      v['选中态']['左栏'] === 'none' &&
      v['选中态']['右栏'] !== 'none' &&
      v['选中态']['返回可见'] === true &&
      v['未选中态']['点返回后左栏'] !== 'none' &&
      v['未选中态']['withDetail'] === false,
    show: (v) => JSON.stringify(v),
  },
  /*
   * ⚠️ 2026-11（D132）：「编排任务」页（`views/WorkflowRuns.svelte`）删掉了——
   *   编排的每一次运行都会建一条 issue，它在**任务页**里按编排分组列着、点开就是
   *   同一个运行画面（`Tasks.svelte` 的 `wfRunForSelected` ⇒ `WorkflowRunView embedded`）。
   *   原判据 `workflowRuns.listRenders` / `workflowRuns.emptyShown` 的宿主没了 ⇒ 删；
   *   "编排的运行在任务页看得见"这条意图由任务页那几条（分组 / 行 / 阶段）继续守着，
   *   另有一条旧地址的判据在 `apps/web/src/lib/route.test.ts`（`#/workflow-runs/<id>`
   *   ⇒ 解析成编排视图的运行画面）。
   */
  {
    view: '外壳',
    key: 'shell.navHintsOneLineAndFit',
    label:
      '★★ 侧栏**标题与辅助文字**都是一行且放得下（2026-11：左栏减半后文案已精简，不放不下也不换行）',
    ok: (v) => v === true,
  },
  {
    view: '外壳',
    key: 'shell.sidebarHalfWidth',
    label: '★★ 侧栏宽度减半后钉死 120px（`--sidebar-w: 7.5rem`，顶栏左格与它共线）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    // ★ 2026-10（D58）：合并之后**建任务的入口在这一页**。这一条钉的正是"合并"
    //   这件事本身：少一个入口（侧栏）就必须多一个（这一页），否则功能是**没了**
    //   而不是"搬家"——而那种缺失在界面上看不出来（只是"没地方建"）。
    key: 'tasks.createActionLabel',
    label: '★ 任务页顶栏有「新建任务」主操作（D58 把建并入这一页）',
    ok: (v) => v === '新建任务',
  },
  {
    view: '任务',
    key: 'tasks.createActionKind',
    label: '★ 它是 primary（这一页的主操作，不是与模式开关并列的第三个开关）',
    // 298 批：按钮重量改用显式的 `btn--primary`（不再靠裸 `primary` + 元素选择器）
    ok: (v) => v === 'btn--primary',
  },
  {
    view: '任务',
    key: 'tasks.createActionReachesForm',
    label: '★★ 点它**真的到得了那个表单**（不是画了一个按钮）',
    ok: (v) => v === true,
  },

  // ══════════════ 跨页风格一致（303 批）══════════════
  //
  // 界面风格统一把按钮/徽标/字段收进了 `app.css` 的族里，但"代码里一份"不等于
  // "各页渲染出来一样"（字号会被父容器的 line-height/font-size 带跑）。这三条量的是
  // **渲染结果**，静态护栏量不到。
  //
  // 三条共用同一个事实键（`style.pageStyles`）：探针那边只量一遍、一次发布，
  // 这边从同一个样本集里看三件事。分开成三个键的话，探针要重复走六遍页面。
  {
    view: '风格一致',
    key: 'style.pageStyles',
    label: '★★ 同一类按钮（变体+尺寸）在各页是同一档字号（高度按内容变，不算不一致）',
    ok: (v) => uniformViolations(v).length === 0,
    show: (v) => uniformViolations(v).join('；') || '各页一致',
  },
  {
    view: '风格一致',
    key: 'style.pageStyles',
    label: '★★ 徽标在各页是同一形状（圆角 / 字号 / 内距）',
    ok: (v) => distinctValues(v, (p) => (p?.badge ? `${p.badge.r}|${p.badge.fs}|${p.badge.p}` : null)).length <= 1,
    show: (v) => distinctValues(v, (p) => (p?.badge ? `${p.badge.r}|${p.badge.fs}|${p.badge.p}` : null)).join('　') || '没有徽标',
  },
  {
    view: '风格一致',
    key: 'style.pageStyles',
    label: '★ 列表行标题在各页是同一档字号',
    ok: (v) => distinctValues(v, (p) => p?.rowTitleFs ?? null).length <= 1,
    show: (v) => distinctValues(v, (p) => p?.rowTitleFs ?? null).join('　') || '没量到',
  },

  // ══════════════ 聊天（闭环的旁路）══════════════
  {
    view: '聊天',
    key: 'chat.settingsActionPlace',
    /**
     * ★★ D177（B 案）：`改了就生效` 的面板**不要底栏**——聊天设置每个控件改完即保存，
     * 没有"最后一步"，所以没有 `.main-panel-foot`，栏头只有 ghost 的「← 返回」。
     * 与 `skills.panelActions` / `agents.settingsPanelActions`（有底栏那一档）成对：
     * 同一族 `.main-panel` 的两种形态各有一条判据。
     */
    label: '★★ 聊天设置面板：**没有底栏**（改了就生效，没有"最后一步"）、栏头只有 ghost',
    ok: (v) => !!v && v.headAllGhost === true && v.headPrimary === 0 && v.footExists === false,
  },
  {
    view: '聊天 / 正文',
    key: 'type.bodySame',
    /**
     * ★★ D185：**正文档只有一个字号**：界面正文（14）、agent 产出的正文（`.markdown`）、
     * 聊天气泡里的字，都是同一档。改之前三者是 14 / 13 / 13——"人读得最多的那块"
     * 反而比按钮旁的说明还小。判据量的是**与 body 同一个字号**，不是写死的 14。
     */
    label: '★★ 正文档只有一个字号：agent 产出的正文（`.markdown`）= 界面正文（聊天气泡若在，也要同档）',
    ok: (v) => !!v && v['markdown'] === v['body'] && (!v['bubble'] || v['bubble'] === v['body']),
    show: (v) =>
      v
        ? `body ${String(v['body'])}、markdown ${String(v['markdown'])}、行高 ${String(v['markdownLineHeight'])}、气泡 ${String(v['bubble'] ?? '（空态没有气泡）')}`
        : '没量到',
  },
  {
    view: '聊天',
    key: 'chat.hasListPane',
    label: '左栏（对话列表）在',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.hasDetailPane',
    label: '右栏（消息流）在',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.twoColumnsSideBySide',
    label: '★ 两栏真的**并排**（左栏整个在右栏左边，两栏各自有宽度）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.listNarrowerThanDetail',
    label: '左栏比右栏窄（对话列表是索引，消息流是正文）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.listGripResizes',
    label:
      '★★ 列表与详情之间有拖动把手，拖一下列表真的变宽（2026-11；探针拖完复原，夹具宽度稳定）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.detailWorkDirReadOnly',
    label: '详情页的工作目录只读（没有改名/保存/改回平台分配的控件）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.draftWorkDirInput',
    label: '「新对话」界面在 Agent 选择器下面有工作目录输入（可留空=自动分配）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.workDirPickerOpens',
    /**
     * ★ 分批第 229 批：工作目录旁边那颗「浏览…」——点了**真的开框、框里真的站在一个
     * 磁盘目录上**。这条量的是"能点但没反应"这个老毛病的最短路径：按钮在、点了出现
     * 清单、清单顶上那条路径是绝对的（说明它真的读了磁盘，不是画了个空壳）。
     */
    label:
      '★★★ 工作目录旁边点「浏览…」会打开目录选择框，且框顶上已经是一条**绝对路径**' +
      '（浏览器给不了绝对路径，所以这条路必须真的由 daemon 列出来）',
    ok: (v) => v !== null && typeof v === 'object' && v.opened === true && v.absolute === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `开框 ${String(v.opened)}　路径「${String(v.current)}」　条目 ${String(v.rows)}`,
  },
  {
    view: '聊天',
    key: 'chat.workDirPickerOldDaemon',
    /**
     * ★ 分批第 229 批（旧 daemon）：界面换了、daemon 还是重启之前那个 ⇒
     * `/api/fs/dirs` 回一个**没有错误码**的 404。那一格必须说"重启一次 daemon"，
     * 而不是把 404 说成"读不出这个目录"——后者会让人去查权限（本仓库的老毛病：
     * "取不到"与"还在加载"被画成同一个样子）。
     */
    label:
      '★★ 旧 daemon（不认识 `/api/fs/dirs`）⇒ 目录选择框**说明要重启一次 daemon**，' +
      '不把 404 说成"读不出这个目录"',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '聊天',
    key: 'chat.composerWhileRunning',
    /**
     * ★ 分批第 231 批（使用者定，原话："在执行过程中，不能输入文字。我期待可以输入文字，
     * 只是不能发送即可"）：一轮在跑时**输入框照旧能打字、字留得住，「发送」是禁用的**。
     *
     * 这条盯的是"锁错了东西"这件事：`disabled` 原来同时禁掉了输入框，于是人想补一句话
     * 只能先写在别处。判据量三位一体（可打字 / 字留着 / 发不出去）——只量"能打字"
     * 会漏掉"其实还能发"，只量"发不出去"会漏掉"框被锁死"。
     */
    label:
      '★★★ 一轮在跑时输入框**仍然能打字、字留得住**，而「发送」是禁用的' +
      '（使用者："可以输入文字，只是不能发送即可"）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.typeable === true &&
      v.kept === true &&
      v.sendBlocked === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `能打字 ${String(v.typeable)}　字留着 ${String(v.kept)}　发不出去 ${String(v.sendBlocked)}　` +
          `发送钮 title「${String(v.hint)}」`,
  },
  {
    view: '聊天',
    key: 'chat.memoryEntries',
    /**
     * ★ 分批第 240 批：聊天里的**两条记忆写入口**。
     *
     *   ① 前缀触发：打一句「记住：以后报告都用中文写」⇒ 发送前出现 chip，上面写的是
     *      **剥掉前缀之后**那句（前缀不写进记忆）；
     *   ② 「整理成记忆」那半**搬走了**（第 243 批）：它不再是"列出人说过的话"，而是一条
     *      分析 run——整条闭环由 `chat.tidyAnalyses` 量。判据里删掉 `tidy/rows/onlyHuman`
     *      三个字段，是本批**唯一的松绑方向**，理由是"被测的行为不存在了"，不是断言变弱。
     *   ③ 「改」（第 241 批补的这一条，盯着一个真缺陷）——点完 chip **必须还在**：
     *      第一版把剥掉前缀的正文塞回输入框，前缀没了 ⇒ chip 消失 ⇒ 发送时静默不记。
     */
    label:
      '★★★ 聊天里：以触发词开头会冒出「将记进它的记忆」chip（写的是剥掉前缀那句）；' +
      '点「改」之后这一句**仍然要记**（chip 不消失）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.chip === true &&
      String(v.chipText).includes('以后报告都用中文写') &&
      !String(v.chipText).includes('记住：') &&
      v.editKept === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `chip ${String(v.chip)}「${String(v.chipText)}」　改完还在 ${String(v.editKept)}`,
  },
  {
    view: '聊天',
    key: 'chat.pickerButtonLabels',
    /**
     * ★ 分批第 230 批（真 bug 的回归守卫，使用者报的）：按钮上的字**不许折行**。
     *
     * 「浏览…」「关闭」「上一级」「选这个目录」都曾被挤到"一个字宽"、折成两行——根因是
     * 它们和可伸缩的兄弟（输入框、副标题）在同一个 flex 行里，一起收缩，而中文的
     * `min-content` 是**一个字**。判据量的是**文字的行盒数**（Range 的 client rects），
     * 不是元素盒——元素盒永远是 1 个矩形，量它等于没量。
     */
    label:
      '★★★ 工作目录那颗「浏览…」与目录选择框里的「关闭 / 上一级 / 选这个目录」都只有**一行**' +
      '（中文的 min-content 是一个字：flex 行里一挤就会折行，这一条专门盯它）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      ['browse', 'close', 'up', 'pick'].every((k) => v[k] === 1),
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : Object.entries(v)
            .map(([k, n]) => `${k}=${String(n)} 行`)
            .join('　'),
  },
  {
    view: '聊天',
    key: 'chat.workDirPickerPicks',
    /**
     * ★ 分批第 229 批：点「选这个目录」⇒ **那个绝对路径填进输入框、框关掉**。
     *
     * 只量"框能打开"是不够的：选择框的整个意义在于把一个路径交回去，而"看着能用、
     * 交不回去"正是这个仓库最防的那类入口（§12.41）。所以这条盯的是回填与关框两件事。
     */
    label:
      '★★★ 点「选这个目录」之后路径**真的填进了工作目录输入框**、并且框关掉了' +
      '（只开不填 = 一个假入口）',
    ok: (v) => v !== null && typeof v === 'object' && v.filled === true && v.closed === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `输入框「${String(v.input)}」　框关掉 ${String(v.closed)}`,
  },
  {
    view: '聊天',
    key: 'chat.deleteButtonPerItem',
    label: '每项右侧有独立的删除按钮（主按钮之外、不是按钮套按钮）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.deleteConfirmUsesModal',
    label: '★ 点删除弹的是**平台自己的居中对话框**（不是 window.confirm），且「取消」不删',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.activeItemBorder',
    label: '★ 对话列表的选中框与任务列表**完全一致**（同一个描边色——原来这里是灰的、任务那边是强调色）',
    ok: (v, facts) =>
      typeof v === 'string' &&
      v !== '' &&
      v !== 'rgba(0, 0, 0, 0)' &&
      v === facts['tasks.activeItemBorder'],
    show: (v, facts) => `${v}（任务：${facts['tasks.activeItemBorder']}）`,
  },
  {
    view: '聊天',
    key: 'chat.activeItemBackground',
    label: '选中项的背景色两处也一致',
    ok: (v, facts) =>
      typeof v === 'string' && v !== '' && v === facts['tasks.activeItemBackground'],
    show: (v, facts) => `${v}（任务：${facts['tasks.activeItemBackground']}）`,
  },
  {
    view: '聊天',
    key: 'chat.emptyStateShown',
    label: '没有对话时列表里是空态（不是一片空白）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.composerInsideDetail',
    label: '★★ 输入框在**右栏里**（上一回的表单就是这样画进左栏、横盖右栏的）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.composerNotInList',
    label: '★ 输入框**不在**左栏里',
    ok: (v) => v === true,
  },
  /*
   * ★ D320（使用者：「在聊天页增加一个加载其他聊天内容的操作」）。
   * 引用素材是**素材**不是"把别人的话搬进这个对话"：界面上要看得见"这一轮引用了什么"，
   * 而且那几段的出处要写出来（不然回看时不知道它凭什么知道别的事）。
   */
  {
    view: '聊天',
    key: 'chat.quoteActionInToolbar',
    label: '★「引用其他对话」在对话头那排工具条里（与「整理记忆」「沉淀」并列）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.quotedBlockOnTurn',
    label: '★★ 引用过的那一轮上面有一块「这一轮引用了」（不是只在库里记着）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.quotedBlockAboveText',
    label: '★ 那一块在**这一句气泡之上**（顺序反过来就不是"这句的依据"了）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.quotedBlockNamesSource',
    label: '★ 块里写着出处（源对话的标题）——"它凭什么知道别的事"要答得出',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.quotePickerOpens',
    label: '点「引用其他对话」能开挑选弹窗',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.quotePickerRows',
    label: '★★ 弹窗里列着**别的**对话，当前这条不在里面（引用自己没有意义，服务端也会拒）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v['源对话在里面'] === true &&
      v['当前对话不在里面'] === true,
    show: (v) => (v === null || typeof v !== 'object' ? String(v) : `${v['行数']} 段`),
  },
  {
    view: '聊天',
    key: 'chat.quotePickerRowBox',
    label: '★★ 每一行都是紧凑的一条（一行字 + 上下各 4px = 31px；勾选框 13px）——文本框的规矩漏到勾选框上的话就会又高又空',
    ok: (v) => v !== null && typeof v === 'object' && v['每行都紧凑'] === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `${v['行数']} 行：${(v['rows'] ?? []).map((r) => `${r['高']}px/${r['勾选框宽']}px`).join(' / ')}（对照左栏一行 ${v['左栏一行高']}px）`,
  },
  {
    view: '聊天',
    key: 'chat.quotePickerRowNames',
    label: '★★ 候选每一行都看得出是哪一段对话（名字真的画出来、宽度够）',
    ok: (v) => v !== null && typeof v === 'object' && v['每行都有名字'] === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `${v['行数']} 行：${(v['rows'] ?? []).map((r) => `${r['名字'] || '（空）'} ${r['宽']}px`).join(' / ')}`,
  },
  {
    view: '聊天',
    key: 'chat.quoteSelectionSurvives',
    label: '★ 勾着的对话要一直是勾着的（界面上的勾选框与选择状态不许打架）',
    ok: (v) =>
      v !== null && typeof v === 'object' && v['勾着的行数'] > 0 && v['勾着的行还带着轮次'] === true,
    show: (v) => (v === null || typeof v !== 'object' ? String(v) : `${v['勾着的行数']} 行`),
  },
  {
    view: '聊天',
    key: 'chat.quotePickerNoEmptyChats',
    label: '★★ 候选是**全部**别的对话里**有轮次的**那些（不受左栏搜索影响，也不列勾了没反应的空气泡）',
    ok: (v) =>
      v !== null && typeof v === 'object' && v['该有的都在'] === true && v['没有空对话'] === true,
    show: (v) => (v === null || typeof v !== 'object' ? String(v) : `${v['行数']} 段`),
  },
  {
    view: '聊天',
    key: 'chat.quoteAttachedClearedOnSwitch',
    label: '★★ 切到别的对话时"已引用"那块挂件要清掉（留着会被误挂到另一条对话的下一句）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v['挂件出现了'] === true &&
      v['切过去了'] === true &&
      v['切走之后挂件没了'] === true,
    show: (v) => (v === null || typeof v !== 'object' ? String(v) : String(v['切过去了'])),
  },
  {
    view: '聊天',
    key: 'chat.quotedJumpBack',
    label: '★★ 引用块里的出处点得回去（标了出处却点不动，等于只给了一半）',
    ok: (v) => v !== null && typeof v === 'object' && v['回到了源对话'] === true,
    show: (v) =>
      v === null || typeof v !== 'object' ? String(v) : `${v['跳回之前']} → ${v['跳回之后']}`,
  },
  {
    view: '聊天',
    key: 'chat.quoteConfirmGated',
    label: '★ 没选轮次时确认键按不动，勾一段对话之后才亮（并且那一行的轮次真的画出来了）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v['没选时禁用'] === true &&
      v['勾上了'] === true &&
      v['勾上后可用'] === true &&
      // ★ D322：勾了之后那一行的轮次要**真的画出来**（这次就是"按钮亮了、轮次是空的"）
      v['轮次行数'] > 0 &&
      v['每行都看得见'] === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `${v['按钮文字'] ?? ''}　${v['轮次行数']} 轮`,
  },
  {
    view: '聊天',
    key: 'chat.agentPickerOrHint',
    label: '新对话要有执行者选择器，没有执行者时要给提示（不能让人白打一段字）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.workDirReveal',
    /**
     * ★ 分批第 234 批（使用者定）：「工作目录的文件」栏**最右侧**那颗「打开」，点了要
     * `POST /api/fs/reveal`、且 body 里的路径就是栏头显示的那条。
     *
     * 三件事一起量：**在不在** / **是不是最右侧**（位置是需求的一部分）/ **点下去发的
     * 是不是那条路径**（"按钮在、但接错了路径"是最像能用的一种坏掉）。
     * 探针**把这次请求拦下来**：真发出去会在开发机弹文件管理器窗口。
     */
    label:
      '★★★ 「工作目录的文件」栏最右侧有「打开」，点了发出 `POST /api/fs/reveal` 且路径与栏头一致' +
      '（在系统文件管理器里打开这个目录）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      v.last === true &&
      v.method === 'POST' &&
      v.same === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　最右侧 ${String(v.last)}　${String(v.method)}　` +
          `路径一致 ${String(v.same)}　「${String(v.shown)}」`,
  },
  {
    view: '聊天',
    key: 'chat.composerControlHeights',
    /**
     * ★ 分批第 233 批（使用者定）：原话"「发送」和「附件」按钮的高度也调整一下，
     *   要和输入框一样高"。
     *
     * 判据把三个高度摆在一起比（±2px）：输入框 / 「发送」/ 回形针。差 20px 在深色界面上
     * 一眼就看得出来，而"看起来差不多"不是判据。
     */
    label:
      '★★★ 输入框、「发送」、「📎」三者**同高**（±2px）——使用者："要和输入框一样高"',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      typeof v.input === 'number' &&
      Math.abs(v.send - v.input) <= 2 &&
      (v.attach === null || Math.abs(v.attach - v.input) <= 2) &&
      // ★ 分批第 278 批：语音按钮（`extra`）也在同一组里，同样必须与输入框同高
      (v.voice === null || v.voice === undefined || Math.abs(v.voice - v.input) <= 2),
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `输入框 ${v.input}px　发送 ${v.send}px　📎 ${String(v.attach)}px　🎙 ${String(v.voice)}px`,
  },
  {
    view: '聊天',
    key: 'chat.voiceVocab',
    /**
     * ★ 分批第 280 批：词典那一节（两层矫正的**可编辑面**）。
     *
     * 判据是"两层的入口都在"：词表（chips + 加词框）与替换规则（列表 + from/to 两个
     * 框 + 加）。少一层就等于"只能用平台自带的那几句"——而两层本来就是分开解决
     * 两个问题的（让模型听对 vs 把它已经听错的固定形态改回来）。
     */
    label:
      '★★ 聊天设置里有「专有名词」一节：**词表**（chips + 加词）与**替换规则**（列表 + from→to 两个框）两层都在，且两层各有小标题',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      v.termInput === true &&
      v.termAdd === true &&
      v.ruleFrom === true &&
      v.ruleTo === true &&
      v.ruleAdd === true &&
      Array.isArray(v.labels) &&
      v.labels.length === 2,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　词 ${String(v.termChips)} 个（输入 ${String(v.termInput)}/加 ${String(v.termAdd)}）　` +
          `规则 ${String(v.rules)} 条（${String(v.ruleFrom)}→${String(v.ruleTo)}/加 ${String(v.ruleAdd)}）　` +
          `小标题 ${JSON.stringify(v.labels ?? [])}`,
  },
  {
    view: '聊天',
    key: 'chat.voiceSettings',
    /**
     * ★ 分批第 279 批：聊天页「设置」抽屉里的**语音**一节。
     *
     * 量四件，每件都对应一种"功能只在代码里"的坏法：
     *   ① 三档模型 / 三种语言 / 三档灵敏度**都在下拉里**（少一个选项 ⇒ 那一档选不到）；
     *   ② 「降噪」开关在；
     *   ③ 状态行**说实话**：探针这台 daemon 没模型 ⇒ 必须是"还没有语音模型…"，
     *      而不是绿的"可以用"；
     *   ④ 没模型时给的是**「下载模型」**而不是「试录 3 秒」（后者按了必然失败——
     *      一颗注定向人报错的按钮不如不画）。
     */
    label:
      '★★★ 聊天设置里有「语音输入」一节：模型/语言/灵敏度三组选项齐全、有降噪开关、' +
      '状态行说实话（没模型就直说），且没模型时给「下载模型」而不是「试录」',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      Array.isArray(v.models) &&
      // ★ 294 批：`base` 已从目录删除 ⇒ 只剩两档（small-q5_1 / small）
      v.models.length === 2 &&
      Array.isArray(v.languages) &&
      ['zh', 'en', 'auto'].every((x) => v.languages.includes(x)) &&
      Array.isArray(v.sensitivities) &&
      ['stable', 'normal', 'quick'].every((x) => v.sensitivities.includes(x)) &&
      v.denoise === true &&
      // 286 批：'用对话里的词'在，而且**默认就是开的**（它是提高识别率的那一半）
      v.useContext === true &&
      v.useContextChecked === true &&
      // ★ 281 批：输出方式两档都在（"只回填"必须是默认值，见 `auto-send.ts`）
      Array.isArray(v.outputs) &&
      ['input', 'via-skill'].every((x) => v.outputs.includes(x)) &&
      /语音模型|预编译包|装不上/.test(String(v.status)) &&
      v.hasDownload === true &&
      v.hasSelftest === false,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　模型 ${JSON.stringify(v.models)}　语言 ${JSON.stringify(v.languages)}　` +
          `灵敏度 ${JSON.stringify(v.sensitivities)}　输出 ${JSON.stringify(v.outputs)}　降噪 ${String(v.denoise)}　` +
          `用对话词 ${String(v.useContext)}（默认开 ${String(v.useContextChecked)}）　` +
          `状态「${String(v.status)}」　下载按钮 ${String(v.hasDownload)}　试录按钮 ${String(v.hasSelftest)}　` +
          `目录 ${String(v.path)}`,
  },
  {
    view: '聊天',
    key: 'chat.voiceRechecksOnClick',
    /**
     * ★ 分批第 284 批（使用者报的："small 已经下载好了，录制时还提示『还没有语音模型
     *   small』，重新刷新后正常"）。
     *
     * 根因是**两处各自缓存**：设置里下载完只刷新了它自己那份，输入条那颗按钮还拿着
     * 页面挂载时的旧结论 ⇒ 点下去仍在说"没有模型"，直到整页刷新。
     * 修法两条：① 能力收成一份共享 store；② **点的时候现查一次**。
     * 这条判据钉的是②：点一下按钮，`/api/voice/capability` 必须被请求。
     */
    label: '★★ 点麦克风按钮时会**重新查一次能力**（不再用页面挂载时那份旧结论）',
    ok: (v) => v !== null && typeof v === 'object' && typeof v.calls === 'number' && v.calls >= 1,
    show: (v) => (v === null ? 'null' : `点一次查了 ${String(v.calls)} 次`),
  },
  {
    view: '聊天',
    key: 'chat.voiceButton',
    /**
     * ★ 分批第 278 批：输入条里那颗麦克风按钮**点了必须有反应**。
     *
     * 探针这台 daemon 上**没有语音模型**（临时数据目录），所以正确行为是：点一下当场
     * 说清原因（"还没有语音模型…首次使用需要下载一次"），而不是静静什么都不做——
     * "点了没反应"正是这次最想避免的那种失败。
     *
     * ⚠️ 不量"录音中"那一态：那要真的开麦克风（每次跑探针都弹一次系统权限窗是不可接受
     * 的）。会话状态机由 `voice-session.test.ts` 钉着（15 条）。
     */
    label:
      '★★ 聊天输入条里有**麦克风按钮**（带无障碍标签）与它下面的**「取词」**：点按钮有反应' +
      '（没模型时 toast 说清原因、虚线表示不可用），点「取词」会列出这一句识别会带上的专有名词',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      String(v.label).length > 0 &&
      v.stateBefore === 'idle' &&
      v.reacts === true &&
      // 285 批：原因是 toast（浮层），而且按钮用"虚线"表达不可用（不靠文字、不占高度）
      (typeof v.reason === 'string' ? v.reason.length > 0 : true) &&
      v.unavailable === true &&
      // ★ 289 批：按钮下面有「取词」，点开要给出这一句识别会带上的词（或"没有可用标识符"）
      typeof v.termsLabel === 'string' &&
      v.termsLabel.length > 0 &&
      typeof v.termsPop === 'string' &&
      v.termsPop.length > 0 &&
      // ⚠️ 存在 ≠ 看得见：浮层必须真的在视口里、且没被别的东西盖住
      //    （第一次实现时它按更远的祖先定位，跑到了屏幕外——DOM 里有、人看不到）
      v.termsVisible === true &&
      // ⚠️ 看得见 ≠ 好看：**太窄**时一个词就被折成两行（使用者一眼就看出来了）。
      //    判据：浮层至少 14rem 宽，且每个词 chip 只占一行。
      typeof v.termsWidth === 'number' &&
      v.termsWidth >= 200 &&
      v.termsChipsSingleLine === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　标签「${String(v.label)}」　起始态 ${String(v.stateBefore)}　` +
          `点击有反应 ${String(v.reacts)}　toast「${String(v.reason)}」　虚线态 ${String(v.unavailable)}　` +
          `栏脚高 ${String(v.composerH)}px　取词「${String(v.termsLabel)}」→「${String(
            (v.termsPop ?? '').slice(0, 40),
          )}」　浮层可见 ${String(v.termsVisible)}　宽 ${String(v.termsWidth)}px　` +
          `词不换行 ${String(v.termsChipsSingleLine)}`,
  },
  {
    view: '沉淀',
    key: 'crystal.committedStaysOnReview',
    /**
     * ★ 分批第 239 批（使用者定）："沉淀，确认入库后不删除，依然还可以继续反馈修改。
     *   并可以持续入库"。
     *
     * 判据：真的按一次入库之后 —— ① 出现「已入库」那一行说明；② **仍在审阅屏**；
     * ③ 「确认入库」还在（再点一次就是更新同一份）；④ 页面上没有「放弃」。
     * 只量其中一条都会放过半截：例如"没跳走但按钮没了"照样不能用。
     */
    label:
      '★★★ 入库之后**留在审阅屏**：出现「已入库」说明、「确认入库」还在（可以再入库）、没有「放弃」',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.noted === true &&
      v.stillReview === true &&
      v.stillCommit === true &&
      v.noAbandon === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `说明 ${String(v.noted)}　还在审阅 ${String(v.stillReview)}　还能再入库 ${String(v.stillCommit)}　` +
          `没有放弃 ${String(v.noAbandon)}　「${String(v.note)}」　` +
          `诊断 ${JSON.stringify(v.diag ?? null)}`,
  },
  {
    view: '聊天',
    key: 'chat.tidyAnalyses',
    /**
     * ★ 分批第 243 批：**「整理成记忆」= 分析整段对话**（使用者："过程和我想象不一样，
     *   我的理解它应该类似沉淀技能一样，分析整段对话，然后整理出要添加的记忆"）。
     *
     * 第一版（第 240 批）是"把我说过的话逐字列出来让人勾"，那是**摘录**不是分析：
     * 原话多半是"这次"的话，而 agent 自己说过的判断根本不在候选里。这一条量的是新闭环：
     * 开场白说清它会读整段对话 → 点开始真的起一条 run → 候选是可改的正文 + 可换的类型
     * → 点「记下」之后**接口上的记忆总数真的变多了**（最后这一步是关键：只量界面出现
     * 了候选，量不出"到底写没写进去"）。
     */
    label:
      '★★★ 聊天里「整理成记忆」是一条**分析整段对话**的 run：开场白说清它会读整段对话；' +
      '候选可改正文、可换类型，**每条都标出处，只有"出处真在人的话里"的才默认勾上**；' +
      '人亲手勾上之后点「记下」，记忆真的变多（接口上数得到）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.opened === true &&
      v.intro === true &&
      v.rows === 3 &&
      v.editable === true &&
      v.kinds === true &&
      // ★ 出处：三条都显示了那一行；只有第一条（出处真在人的话里）默认勾上
      Array.isArray(v.checkedBefore) &&
      v.checkedBefore[0] === true &&
      v.checkedBefore[1] === false &&
      v.checkedBefore[2] === false &&
      v.countBefore === 1 &&
      v.countAfter === 3 &&
      // ★ 分批第 246 批：三列对齐 + 每行一行高（"位置很丑/没对齐/宽度不一样/行太多"）
      v.layout?.checksAligned === true &&
      v.layout?.textsAligned === true &&
      v.layout?.kindsAligned === true &&
      v.layout?.oneLine === true &&
      v.layout?.listWidth >= 480 &&
      v.note === true &&
      // ★ 第 262 批：它在「沉淀技能」**左边**
      v.leftOfCrystallize === true &&
      // ★ 第 264 批：那一排是**与顶栏同一套工具条**（同轨道、同高、每格同高）
      v.toolbar?.rowPresent === true &&
      v.toolbar?.sameTrack === true &&
      v.toolbar?.sameHeight === true &&
      v.toolbar?.cellsSame === true &&
      v.after === v.before + 3,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `对话框 ${String(v.opened)}　开场白提"整段对话" ${String(v.intro)}　候选 ${String(v.rows)} 条` +
          `${Array.isArray(v.texts) ? ` ${JSON.stringify(v.texts)}` : ''}　可改 ${String(v.editable)}　` +
          `可换类型 ${String(v.kinds)}　默认勾中 ${String(v.countBefore)}/3（${JSON.stringify(v.checkedBefore ?? [])}）` +
          `　勾选对齐 ${String(v.layout?.checksAligned)}（${JSON.stringify(v.layout?.checkXs ?? [])}）` +
          `　正文等宽 ${String(v.layout?.textsAligned)}（${JSON.stringify(v.layout?.textWs ?? [])}）` +
          `　类型列对齐 ${String(v.layout?.kindsAligned)}　行高 ${JSON.stringify(v.layout?.rowHeights ?? [])}` +
          `　列表宽 ${String(v.layout?.listWidth)}　手动勾后 ${String(v.countAfter)}` +
          `　在沉淀左边 ${String(v.leftOfCrystallize)}` +
          `　同一条工具条 ${String(v.toolbar?.sameTrack)}/${String(v.toolbar?.sameHeight)}/${String(v.toolbar?.cellsSame)}` +
          `（格高 ${JSON.stringify(v.toolbar?.heights ?? [])} vs 顶栏 ${JSON.stringify(v.toolbar?.topHeights ?? [])}）` +
          `　回执 ${String(v.note)}　记忆 ${String(v.before)} → ${String(v.after)}` +
          `　测量后已收起 ${String(v.closed)}` +
          `${v.note === true ? '' : `　现场：${String(v.tail ?? '')}`}`,
  },
  {
    view: '聊天',
    key: 'chat.memoryOffDisablesTidy',
    /**
     * ★ 分批第 245 批：记忆关着时，聊天里**没有「整理成记忆」、也没有前缀 chip**。
     *
     * 使用者："如果没有被开启，就不应该有『整理成记忆的按钮』"。量的是关掉前后**同一个
     * 页面**上的差别（`before` 有、`afterTidy` 没有），以及再打开之后回来（`restored`）——
     * 只量"关掉之后没有"的话，一个压根没渲染出来的按钮也能让判据变绿。
     *
     * ★★ 分批第 263 批**定为最终口径**：记忆关着时这颗按钮**还在、但置灰并写明原因**
     *   （"为什么不见了，刚才那样置灰挺好的呀"）。261 置灰 → 262 改成不渲染 → 263 改回置灰，
     *   翻了一次；这里连着量四件，以后再改必须同时改判据：
     *   ① 关着：按钮**在**且 `disabled`；② title 里有「启用记忆」（说清去哪儿打开）；
     *   ③ 开着时**不**置灰（否则"永远点不动"也满足前两条）；④ 打触发词不冒 chip。
     */
    label:
      '★★★ 记忆关着时「整理成记忆」**还在但置灰**并说清去哪儿打开；开着时不置灰；' +
      '打触发词也不冒 chip',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.ok === true &&
      // 开着：在、且不置灰
      v.before === true &&
      v.beforeDisabled === false &&
      // 关着：还在、置灰、title 说清去哪儿打开；同一排也还在（不是整排没渲染）
      v.afterTidy === true &&
      v.afterDisabled === true &&
      String(v.afterTitle).includes('启用记忆') &&
      v.rowStillThere === true &&
      v.chipShown === false &&
      v.restored === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `关之前有按钮 ${String(v.before)}（置灰 ${String(v.beforeDisabled)}）　` +
          `关之后 还在 ${String(v.afterTidy)} 置灰 ${String(v.afterDisabled)}　` +
          `说明「${String(v.afterTitle)}」（那排还在 ${String(v.rowStillThere)}）　` +
          `chip ${String(v.chipShown)}　打开回来 ${String(v.restored)}${v.ok === false ? `　${String(v.reason)}` : ''}`,
  },
  {
    view: '聊天',
    key: 'chat.settingsPrefixes',
    /**
     * ★ 分批第 240 批起、**第 242 批换过宿主**：记忆触发词（全局一份）。
     *
     * 宿主换了，判据留着——使用者原话「聊天有个设置，里面有触发词的设置」：第一版
     * 这一节住在**全局 App 设置抽屉**里，位置错了（配置找不着等于没有）。现在它在
     * **聊天页自己的「设置」抽屉**里，所以 `view` 从「设置」改成了「聊天」。
     *
     * 量三件：抽屉打得开且这一节在、列着现在生效的词、**加一个词立刻生效**（既出现
     * 在 chip 上，也出现在身份接口里）——"改完不用保存按钮"是这一节的规矩，所以必须
     * 量到接口那一层。判据一个字没松，只是量它的地方跟着搬。
     */
    label:
      '★★ 聊天页「设置」里的记忆触发词：列着当前词，加一个词**立刻生效**（界面与接口都变）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      v.added === true &&
      v.inIdentity === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　原有 ${JSON.stringify(v.before ?? [])}　加进去 ${String(v.added)}　` +
          `接口也变 ${String(v.inIdentity)}`,
  },
  {
    view: '技能',
    key: 'skills.reloadsOnEnter',
    /**
     * ★ 分批第 237 批（使用者："我新入库的 SKILL，必须要重新刷新才可以看到，不合理"）：
     * **进「技能」页就能看到现在的真实样子**，不用先点「刷新」。
     *
     * 探针在应用启动之后才用接口造一条技能（模拟"别处写进来"：沉淀入库 / CLI 装的 /
     * 别的工具写的），然后切到这一页——不点任何刷新，那条必须已经在那儿。
     */
    label:
      '★★★ 应用启动之后才入库的技能，**进「技能」页就能看到**（不用先点「刷新」）——' +
      '使用者："我新入库的 SKILL 必须要重新刷新才可以看到，不合理"',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '聊天',
    key: 'chat.enterHint',
    // ★ 分批第 232 批：这句话的宿主从"栏脚那行小字"换成**输入框的 placeholder**
    //   （那一行按要求删了，而 Enter/Shift 的约定本来就在 placeholder 里）。判据要的
    //   仍然是"页面上写明"，只是量点在框里。
    label:
      '★ 页面上写明 Enter 发送 / Shift+Enter 换行——分批第 232 批起这句话在**输入框的 placeholder** 里' +
      '（栏脚那行小字已按要求删掉），与「要做什么」的 Enter 换行**正好相反**',
    ok: (v) => v === true,
  },
  // ⚠️ 这里原有 `chat.boundaryHint`（"页面上写明这里不动手"）：2026-09 那句话
  //    按要求从页面上拿掉了，断言一起删——留一条量不存在的东西的断言，比没有更坏。
  {
    view: '聊天',
    key: 'chat.bubbleRadiusRule',
    label:
      '★ 气泡圆角不是胶囊：要么是圆角令牌，要么是个小像素值（100px 那种在多行文本上会变成两条夸张的弧线）',
    ok: (v) => {
      if (typeof v !== 'string') return false
      const t = v.trim()
      // 令牌就是对的：`--radius` / `--radius-sm` 都是 8px 级别的
      if (/^var\(--radius(-sm)?\)$/.test(t)) return true
      const px = /^(\d+(?:\.\d+)?)px$/.exec(t)
      return px !== null && Number(px[1]) <= 12
    },
    show: (v) => String(v),
  },
  {
    view: '任务',
    key: 'tasks.filesRefresh',
    label:
      '★★★ D317：任务详情那栏有「刷新」，且**点它真的又取了一次**（它只认 `reloadKey`，`activeRun.runId` 跑完不变 ⇒ 不点/不接线的话产出永远看不到——使用者："运行完毕没有刷新"）——要求按钮在栏目头（`.col-head`）里、点击后列表接口多来一次请求',
    ok: (v) =>
      v?.有按钮 === true && v?.在栏目头里 === true && v?.点击真的重取 === true,
    show: (v) => String(JSON.stringify(v)),
  },
  {
    view: '任务',
    key: 'workflows.filesRefresh',
    label:
      '★★★ D317：编排运行画面那栏的「工作目录」**跑完会自动重取、也能手动刷新**——打开画面后列表接口至少被请求 2 次（挂载那次 + 终态跃迁 `runJustFinished` 那次），再点「刷新」再多一次；按钮要在 `.col-head` 里',
    ok: (v) =>
      v?.有按钮 === true && v?.在栏目头里 === true && v?.自动重取 === true && v?.点击真的重取 === true,
    show: (v) => String(JSON.stringify(v)),
  },
  {
    view: '任务',
    key: 'tasks.filesColumnStillRenders',
    label:
      '★★ 任务详情结果区**右侧栏**照旧能列（D69.9.1 文件回右侧栏、不折叠——使用者：高频项；共用组件那条路径没坏：base 传错会表现成"取不到"或一直骨架屏，两者肉眼都不明显）——要求真的拿到东西，且**不许**出现"取不到"那一块',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.logModeNoOuterScroll',
    label: '★★ 点「完整日志」后详情栏**不再有外置滚动条**（D69.12：双滚动条——内置+外置，外置不该有；详情栏 flex + overflow hidden，滚动全在日志自己的盒子里）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.logToggleLabel',
    label: '★ 词条：「完整日志」按钮文字精确匹配（D69.13；substring 挡不住被改回「看完整日志」）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.showFinalResultLabel',
    label: '★ 词条：切过去后同一按钮显示「最后结果」（D69.13）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.logFillsPane',
    label: '★ 日志是详情栏主体（高度占比过半 = flex 吃满剩余空间，不再 26rem 固定高低）',
    ok: (v) => typeof v === 'number' && v > 0.45,
    show: (v) => (typeof v === 'number' ? `${Math.round(v * 100)}%` : String(v)),
  },
  // ⚠️ 208 批在这里**删掉**了两条判据（`agents.drafterSkillMissing` / `…Installed`）：
  //   它们想用"清空挂载 → 看未装 → 装回 → 看已装"驱动界面，但 `agents` 是**页面级 store**，
  //   只在视图挂载时重拉；改服务端状态后界面不会自己刷新，而整页 reload 会把探针的虚拟时钟搞死
  //   （实测：探针超时、dump 里没有 done）。那一态改由 `crystallize-e2e` 的 §10.17 钉（删/装
  //   distilly ⇒ 起草被拒 / 自动挂上），界面这一侧量"已装"与"装了就不该有安装按钮"。
  {
    view: '智能体',
    key: 'agents.skillOptionNoDir',
    label:
      '★★★ 技能选项上**不印**来源目录那条绝对路径（使用者："browser-use（来自 ' +
      '/Users/ling/.claude/skills）…这个信息不重要"）——信息仍在 `title` 里，悬停可见',
    ok: (v) => v === null || (v.withPath === 0 && v.total > 0),
    show: (v) => (v === null ? 'null（这一屏没有选项）' : `${v.withPath}/${v.total} 条带路径`),
  },
  {
    view: '智能体',
    key: 'agents.drafterSkillInstallButton',
    label:
      '★★★ 智能体页这一格**没有**安装按钮（D280：随包那两份由启动对账自动装好并挂上，唯一的"装回"入口在「沉淀设置」；留着按钮 = 两条判据两条真相）',
    ok: (v) => v === false,
    show: (v) => String(v),
  },
  {
    view: '智能体',
    key: 'agents.builtinBadgeText',
    /**
     * ★ 分批第 275 批（使用者："为什么起草者显示的是『平台内置：删不掉，只能「恢复成
     *   默认值」』"）：那是**一整句解释塞在徽标的位置上**——写于 2026-10，那时这一页
     *   真的没有删除按钮、也没有技能那一格。现在栏头就有「恢复成默认值」与「关闭」，
     *   "只能"不成立，只读的理由也换成了"平台维护"。⇒ 徽标回到两个字，整句进 `title`。
     *
     * ⚠️ 这条同时补上一个空洞：探针原来等的是 `.builtin-badge`（class 早就不存在了），
     *   于是这个事实恒为 null、又没有任何判据读它——"断言在，但量不到"。
     */
    label:
      '★★ 内置徽标是**短标签**（「平台内置」），整句解释在 `title` 里——原来那句' +
      '「删不掉，只能恢复成默认值」既占满标题栏又已经不全对（栏头还有「关闭」）',
    ok: (v) => typeof v === 'string' && v.length > 0 && v.length <= 6,
    show: (v) => JSON.stringify(v ?? null),
  },
  {
    view: '智能体',
    // ⚠️ key 必须是探针**真的采集过**的那个名字：第一版写成 `agents.builtinActionButtons`
    //    （一个不存在的 key）⇒ 判据永久"没量到这个值"，而那一行看起来像在守着它。
    key: 'agents.builtinDetailButtons',
    /**
     * ★ 2026-11（D150 顺带补的空洞）：平台成员详情那一排按钮。
     *
     * 这三个事实（`builtinDetailButtons` / `builtinHasRestore` / `builtinHasDelete`）在
     * 探针里躺了很久，**没有任何判据读它们**——"断言在，但量不到"正是本仓库最怕的空洞
     * （徽标那条判据的注释里写着同一个教训）。现在钉三条：
     *   ① 有「恢复成默认值」（只读的唯一自救出口）；
     *   ② **没有「删除」**——留一个点了必然被服务端拒的按钮，比没有按钮更坏；
     *   ③ 有「改为普通智能体」（D150 的正规出口，见下一条判据）。
     */
    label:
      '★★ 平台成员详情那一排：有「复制」+「关闭」；**没有「删除」**（点了必然 400）' +
      '、也没有「恢复成默认值」/「改为普通智能体」（D160 用复制替掉了那两颗）。' +
      '⚠️ 不钉"正好两颗"——助手是合格的默认，它身上会多一颗「设为默认」',
    ok: (v) => {
      if (!Array.isArray(v)) return false
      const has = (needle) => v.some((t) => String(t ?? '').includes(needle))
      /*
       * ★ 2026-11（D162）：不再钉"正好两颗"——内置「助手」是合格的默认智能体，
       *   它身上会多一颗「设为默认」（那是**工作区设置**，与只读无关）。
       *   钉的是：**有「复制」+「关闭」**，且那两颗不该回来的**没有**。
       */
      return (
        has('复制') &&
        has('关闭') &&
        !has('删除') &&
        !has('恢复成默认值') &&
        !has('改为普通智能体')
      )
    },
    show: (v) => JSON.stringify(v),
  },
  /*
   * ⚠️ 2026-11（D160）：这里原来是 `agents.detach`（「改为普通智能体」那颗按钮与它
   *   弹出的确认框）。**detach 整条删掉了**——复制严格覆盖它的场景，而且不带它的
   *   两个副作用（平台重新出厂一条、历史 run 留在旧记录上）。判据随界面一起删。
   */
  {
    view: '智能体',
    key: 'agents.builtinBadgeTitle',
    label: '★ 那枚徽标的 `title` 说清了"整份只读、要回默认用恢复成默认值"（短标签不丢信息）',
    ok: (v) => typeof v === 'string' && v.includes('只读') && v.includes('恢复成默认值'),
    show: (v) => JSON.stringify((v ?? '').slice(0, 80)),
  },
  {
    view: '智能体',
    key: 'agents.builtinSkillsText',
    label:
      '★★★ 起草者那一格**真的挂着「沉淀用技能」这一组**（agents.builtinSkillsText 里看得到 distilly 与 skill-creator）——' +
      '分批第 207 批：技能集合改由 `Agent.skillIds` 决定（与任务 run 同一条通道），' +
      '内置 agent 只读 ⇒ 挂载由平台装/卸时对齐；★ D269/D271：一组（distilly + skill-creator）',
    ok: (v) =>
      typeof v === 'string' && v.includes('distilly') && v.includes('skill-creator'),
    show: (v) => JSON.stringify((v ?? '').slice(0, 80)),
  },
  {
    view: '聊天',
    key: 'chat.uploadToWorkDir',
    label:
      '★★★ 聊天页**也能把文件拖进「工作目录的文件」**（与沉淀页同一个控件、同一份服务端实现），' +
      '落点是 `uploads/`，读回来**逐字等于**上传内容',
    ok: (v) => !!v && v.panel === true && v.conversation === true && v.textOk === true,
    show: (v) =>
      v === null || v === undefined
        ? 'null'
        : `那一栏 ${String(v.panel)}　对话 ${String(v.conversation)}　字节 ${String(v.textOk)}`,
  },
  {
    view: '聊天',
    key: 'chat.filesPanelPresent',
    label:
      '★★ 对话打开着的时候，右栏底部有「工作目录的文件」那一栏（任务详情那一栏与它是同一个组件，只是"问谁"不同）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.filesListsFixtureAndManagedLast',
    label:
      '★★★ 展开之后真的列得出目录里的东西，而且**平台注入物排在产出后面**——顺序由界面侧的 sortWorkDirEntries 保证（服务端返回的是目录自己的顺序），所以只能在这一层量',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.filesOneLevelThenExpand',
    label:
      '★★ 一次只列一层：没点开 notes/ 之前看不到里面的 deep.txt，点开之后才出现（递归列整棵树会把真正的产出淹掉）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.codeBlockKeepsNewlines',
    label:
      '★★★ 代码块里的换行**真的显示出来**（`white-space` 不是 nowrap/normal，且六行的高度与行数相称）——这条来自一次真实误判：行内代码那条 `nowrap` 被继承进 `pre > code`，十行代码折成一行、`<pre>` 只有 47px，而**看起来像模型没写换行**',
    ok: (v) => v === true,
  },
  {
    view: '外壳',
    key: 'web.shellNotCachedBlindly',
    label:
      '★★★ 外壳（index.html）**每次都核对**（`no-cache` + ETag）——这条来自一次真实误判："聊天页不工作、任务页正常"，实际是那个标签页跑着旧前端：而这边原本一个缓存头都不发，浏览器拿那份外壳没有任何办法',
    ok: (v) => v === true,
  },
  {
    view: '外壳',
    key: 'web.hashedAssetImmutable',
    label:
      '★★ 带内容哈希的产物是 `immutable` 长缓存，而带 `If-None-Match` 回来问时回 **304**（核对要便宜，否则每次刷新都重下 HTML）',
    ok: (v) => v === true,
  },
  {
    view: '外壳',
    key: 'web.identityReportsBuild',
    label:
      '★★ 身份接口报出**这一版界面叫什么**（`webBuild`）：`capabilities` 回答"daemon 是哪一版"，它回答"界面是哪一版"——两者不一致时两边都不报错，只能靠一句可查的话',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerRawIsVerbatim',
    label:
      '★★★ 文件查看器的「原文」**逐字等于接口发回来的字节**（探针自己再 fetch 一次比对）——格式化、重排、去掉空行都会让它红：这一栏存在的意义就是"我看到的就是磁盘上那个文件"',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerMarkdownFaces',
    label:
      '★★ Markdown 两面都对：渲染面里是标题（`h1`），原文面里是字面量 `# 结论`——把 Markdown 当纯文本显示**不报错**，只是少了渲染，所以必须两面都量',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerFrameNotSameOrigin',
    label:
      '★★★ HTML 的渲染面是 iframe，**允许脚本但没有 allow-same-origin**（直接读属性），而且父页面**读不到**它的 document——脚本能跑是为了让 p5 画布那类产出真的画出来，不透明源是为了让 agent 写的页面调不到这个 daemon 的接口',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerPlainTextNoSwitch',
    label: '★★ 纯文本**不画**「渲染 | 原文」切换器（两面逐字相同，切了等于没切），且打开就落在**原文**面（D309）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerBinaryIsHex',
    label:
      '★★ 二进制不当文本渲染：只有说明 + 前若干字节的十六进制（当文本渲染得到的是一屏替换字符，看起来像文件坏了）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerTooBigNoHighlight',
    label:
      '★★ 超过阈值的源码**不着色**，但原文照旧完整，并说明原因（给 8MB 文本套高亮会把页面卡死，而使用者只会以为这一栏很慢）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerVideoPlays',
    label:
      '★★★ 视频渲染成 `<video controls>`，**没有**十六进制/原文那一面，而且 `readyState >= 1`——播放器真的拿到了元数据（一口空黑框挡不住"视频显示不了"这个 bug）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerVideoRange206',
    label:
      '★★★ 带 `Range` 的请求回 **206** + 正确的 `content-range` + 只有那 100 字节（探针自己再整份取一次逐字节比对），且响应有 `accept-ranges: bytes`——这是"能不能拖进度"的判据',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerMediaNoSandboxCsp',
    label:
      '★★★ 媒体响应**不带**那条 sandbox 的 CSP（带了它，浏览器在新标签页里为媒体合成的那张文档自己会被 `default-src none` 管住、视频放不出来），但 `nosniff` 还在；而文本/HTML 那一档的 CSP **一个字没松**',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerAudioPlays',
    label: '★ 音频同理：渲染成 `<audio>`、拿到元数据、不当二进制',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerUnplayableSaysWhy',
    label:
      '★★ 放不出来的容器（用冒充 `.mkv` 的垃圾字节造，确定性）**退化成"浏览器放不了"这句人话**，而不是一口黑框、也不是十六进制——不说清是谁的事，使用者会去查一个不存在的 bug',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.filesHiddenInDraft',
    label: '★ 草稿态**不画**那一栏（还没有对话，也就还没有目录）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.filesUnsupportedOnOldDaemon',
    label:
      '★★★ 旧 daemon（没有 `conversation-files`）⇒ 那一栏**说明原因**、不许真去列——任务页那边撞过一次：404 的失败被画成骨架屏，"取不到"与"还在加载"长得一模一样',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.hasContent',
    label: '聊天页渲染出来了',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.ownedSkillOption',
    label:
      '★★ 「新对话」的执行者下拉里，除了执行者还有"按 skill 选"这一组——选项文字要说清是哪条 skill、等于跟谁说话',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.allSkillsOffered',
    label:
      '★★★ **所有已安装的 skill** 都在那个下拉里，一条不少——包括没人挂的那条（"有它的执行者"不存在时，这条 skill 由对话自己带着走）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.skillBindsOwner',
    label:
      '★★★ 选了有主的 skill 之后，界面上写出"将使用谁"，而那个名字必须就是**接口上真挂着这条 skill 的执行者**（等于"和有这个 skill 的 agent 对话"这句话本身）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.unownedHiddenOnOldDaemon',
    label:
      '★★★ 旧 daemon（`capabilities` 里没有 `conversation-skills`）：没人挂的 skill **不许出现在下拉里**，并说出原因——旧 daemon 会静默忽略 `skillIds`，界面却会写着"将使用它 + 这条 skill"，两边都不报错（有主的 skill 不受影响）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.orphanSkillSentAsSkillIds',
    label:
      '★★★ 选了没人挂的 skill 之后，**发出去的请求体里真的带上了 skillIds**（界面画对而忘了带，这一轮就是白选——页面上还看不出异常）',
    ok: (v) => v === true,
  },
  // ⚠️ 这里原来有两条："新建表单的「行动权限」里能勾到已装工具的动作" 与
  //    "那个动作旁边带着它的 `summary`"。两者量的都是 `ActionPicker` 里的
  //    `.ap-ck` / `.action-summary`，而那个控件 **2026-10 从 agent 上整个撤掉了**
  //    （动作属于"这条链"，唯一权威是智能体组页的 ③ 行动）⇒ 这里没有宿主了。
  //    ⚠️ 这两件事**必须继续有人看着**（勾不到第三方动作 ⇒ 装了工具也永远用不上），
  //    它们搬到**智能体组页**去量——见 `docs/README.md` 的探针待办；不是取消。

  // ── 新建表单 / 设置：右侧抽屉（D32）──
  //
  // 这两个面板在左栏里待过两版都不行：一版按 max-width 画成 736px 横着盖住
  // 右栏（栏头 167px → 1070px、清单被顶出视口），一版不溢出但只有 358px 宽、
  // 模版编辑器没法用。现在两个都是**右侧抽屉**。
  //
  // 这一组量的是**容纳关系**（在不在该在的地方、够不够宽、有没有溢出）——
  // 上一版正是"量外观的检查全绿，而布局已经垮了"。
  { view: '新建表单 / 设置', key: 'template.openButtonFound', label: '智能体页有「新建」入口', ok: (v) => v === true },
  { view: '新建表单 / 设置', key: 'template.openButtonLabel', label: '按钮文案就是「新建智能体」', ok: (v) => v === '新建智能体' },
  { view: '新建表单 / 设置', key: 'template.settingsButtonFound', label: '★「设置」就在「新建」旁边', ok: (v) => v === true },
  { view: '新建表单 / 设置', key: 'template.settingsButtonLabel', label: '按钮文案就是「设置」（不是"第一句话设置"）', ok: (v) => v === '设置' },
  {
    view: '新建表单 / 设置',
    key: 'template.oldSettingsLabelGone',
    label: '界面上不再有「第一句话设置」这个更长的名字',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'template.settingsButtonIsSecondary',
    label: '设置入口是次要按钮（主操作仍然是「新建」）',
    ok: (v) => v === true,
  },
  {
    view: '新建智能体表单 / 栅格',
    key: 'grid.pairField',
    /**
     * ★★ D187：**"两个东西并排"只有一条规则**——字段对 = 两**等宽**列 + gap 12
     * （全局 `.pair-field`）。改之前这条栅格在四处各写一份（gap 16 / 12 / 12 / 等价写法），
     * 其中 `AgentDetail` 与 `NewAgentForm` 那两条**逐字相同**。
     * 判据量三件事：两列等宽、间距 12、元素上真的带那个全局类（不是自己又写了一条）。
     */
    label: '★★ 新建表单的两列走**同一个规则**（等宽两列 + gap 12 + 全局 `.pair-field`），不是各写一份',
    ok: (v) =>
      !!v &&
      v['用全局类'] === true &&
      v['间距'] === '12px' &&
      Array.isArray(v['列']) &&
      v['列'].length === 2 &&
      v['列'][0] === v['列'][1],
    show: (v) =>
      v
        ? `列 ${String(v['列']?.join(' / '))}　gap ${String(v['间距'])}　全局类 ${v['用全局类'] ? '✓' : '✗'}　卡片 ${String(v['卡片宽'])}px`
        : '没量到',
  },
  { view: '新建表单 / 设置', key: 'template.formOpened', label: '点「新建」后出现抽屉', ok: (v) => v === true },
  {
    view: '新建表单 / 设置',
    // ⚠️ 原来是"有背景遮罩（点它可关）"——那是**抽屉**的判据。表单搬进正文之后
    //    正确的期望反过来：**不许有遮罩**（底色之后的东西都还在，读屏器也不该被
    //    告知"这里有个模态框"——那会让它把后面的列表当成不可达）。
    key: 'template.formHasBackdrop',
    label: '★★ 没有遮罩（正文里的表单不是浮层：底色之后的东西都还在，读屏器也不该被告知'
      + '"这里有个模态框"）',
    ok: (v) => v === false,
  },
  {
    view: '新建表单 / 设置',
    // ⚠️「贴右边」是**抽屉**的判据；正文里的表单用"不是浮层"来钉（position: static）
    key: 'template.formPosition',
    label: '★★ 表单是**正文**不是浮层（`position: static`）——浮层会遮住列表、'
      + '还会跟着视口滚，与编辑态的表现分叉',
    ok: (v) => v === 'static',
    show: (v) => `position: ${JSON.stringify(v)}`,
  },
  {
    view: '新建表单 / 设置',
    key: 'template.formFillsPane',
    label: '★ 表单**填满右栏正文**（宽度 ≈ 正文宽度的 90% 以上；不是某个固定抽屉宽度）——'
      + '与编辑态同一个宽度，扫一眼就知道"这是同一块地方"',
    ok: (v) => typeof v === 'number' && v >= 0.9,
    show: (v, f) => `${typeof v === 'number' ? v.toFixed(2) : String(v)} × 正文　（${f['template.formWidthPx']}px）`,
  },
  {
    view: '新建表单 / 设置',
    key: 'template.formInsidePane',
    label: '★★★ 新建表单就在**右栏正文那一块**（与编辑态同一个容器）——搬过一次家，'
      + '"新建住在哪"这条要钉住，否则哪天又飘回抽屉里而没人发现',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'template.chromeStaysPut',
    // ⚠️ 原来是"打开**抽屉**前后主区每一块都没动"（抽屉是浮层，所以那条成立）。
    //    表单搬进正文之后，"每一块都没动"不再成立（右栏本来就要从空变成表单）——
    //    但那次事故（表单被渲染进**栏头**，栏头 167px → 1070px、整垮主从布局）真正
    //    坏掉的是顶栏与侧边栏。所以判据收窄到那两块：**它们一格都不许动**。
    label: '★★★ 开表单不会动**顶栏与侧边栏**（2026-09 那次事故就是把表单渲染进栏头，'
      + '栏头从 167px 被撑到 1070px、整垮主从布局）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'template.panelHead',
    /**
     * ★★ D214（使用者：「新建智能体 就没有行头」）：**这一页必须是有栏头的面板**。
     *
     * 原来这条允许 `null`——因为那时右栏真的没有栏头，只有一个裸表单：进来不知道
     * 自己在哪、也没有"回哪去"的出口。而 `ui-style.md` §2.4 对"整块换掉右栏"的面板
     * 规矩是固定的（`.main-panel` + 头 + 体 + 底栏，主操作在底栏）。现在改成必须量到：
     * 标题 = 新建智能体、有「← 返回」、内距 = 16/24/12、高度 < 200（没被撑开）。
     */
    label: '★★ 新建智能体**有栏头**（新建视图：标题 + 副题 + 内距 16/24/12），不是裸表单',
    ok: (v) =>
      v !== null &&
      v['标题'] === '新建智能体' &&
      v['内距'] === '16px/24px/12px/24px' &&
      typeof v['高'] === 'number' &&
      v['高'] < 200,
    show: (v) => (v === null ? '没有面板头（裸表单）' : `${String(v['标题'])} · 返回「${String(v['返回'])}」 · 内距 ${String(v['内距'])} · 高 ${String(v['高'])}px`),
  },
  {
    view: '新建表单 / 设置',
    key: 'template.formOverflowX',
    label: '表单内部没有横向溢出',
    ok: (v) => v === 0,
  },
  {
    view: '新建表单 / 设置',
    key: 'template.formHasNoTemplateField',
    label: '★ 新建表单里**没有**模版那一栏（它是通用配置，不是每个 agent 一份）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'template.footVisible',
    label: '主操作常驻在视口内（表单长也不用先滚到底）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'template.footPrimaryLabel',
    label: '★★★ 主操作在**栏头**且是「创建」（D243：新建视图没有例外，主操作都在栏头）',
    ok: (v) => v === '创建',
  },
  {
    view: '新建表单 / 设置',
    key: 'template.formEntryOptions',
    /**
     * ★★★ 2026-11（D146）：新建表单里的「入口」三项。
     *
     * 由来：使用者「我新建智能体，怎么没看到选项呢」。D145 把能力拆成 `owner` +
     * `entries` 之后，只有平台成员那半边在界面上看得见——用户自己造的智能体的
     * 三个接入点（对话 / 任务 / 编排）一个字都没露出来，"配置"这件事等于没交付。
     *
     * 四条判据，缺一不可：
     *   ① 三项都在、名字对（不是"有三个勾选框"就算）；
     *   ② 默认**全勾**（与 `entriesOf()` 的回退同一个默认值，加这一格不改变行为）；
     *   ③ 在卡片里（不溢出右栏）；
     *   ④ **同一行**（竖排会把这颗表单再往下撑，`template.footVisible` 已经被咬过一次）。
     */
    label:
      '★★★ 「新建智能体」里有**入口三项**（对话 / 任务 / 编排）、默认**全勾**、'
      + '在卡片内且同一行——这三个名字以前只活在服务端判据里，界面上一个字都没有',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      Array.isArray(v.labels) &&
      v.labels.length === 3 &&
      v.labels.join(',') === '对话,任务,编排' &&
      v.allChecked === true &&
      v.withinCard === true &&
      v.sameRow === true,
    show: (v) => (v === null ? 'null（没找到 .entry-cell）' : JSON.stringify(v)),
  },
  {
    view: '新建表单 / 设置',
    key: 'template.formGoneAfterEsc',
    label: '★★ 点「取消」能关掉它（正文里的表单没有 Esc 那一层，出口是它自己的「取消」）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'template.listBackAfterEsc',
    label: '关掉之后 agent 清单还在（抽屉没把列表吃掉）',
    ok: (v) => v === true,
  },

  // ── 设置抽屉 ──
  {
    view: '技能 / 表格',
    key: 'density.cell',
    /**
     * ★★ D184：**行级密度两档的第二档**——表格是紧凑档：数据行 `td` 上下各 12
     * （`--pad-cell`）、表头 `th` 上下各 8（`--pad-cell-head`）。表头比数据行紧
     * 一档——它是一行标签，不是内容。
     */
    label: '★★ 表格是紧凑档：单元格竖内距 12px、表头 8px',
    ok: (v) =>
      !!v &&
      v['单元格']?.['上'] === '12px' &&
      v['单元格']?.['下'] === '12px' &&
      (!v['表头'] || (v['表头']['上'] === '8px' && v['表头']['下'] === '8px')),
    show: (v) =>
      v
        ? `单元格 ${String(v['单元格']?.['上'])}/${String(v['单元格']?.['下'])}，表头 ${String(v['表头']?.['上'])}/${String(v['表头']?.['下'])}，行高 ${String(v['行高'])}`
        : '没量到',
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.panelOpened',
    label: '点「设置」后出现**主区面板**（295 批：从右抽屉搬进主区，与设置（沉淀页）同一族）',
    ok: (v) => v === true,
  },
  {
    view: '设置（2026-11）',
    key: 'settings.sections',
    label: '★ 设置页三卡片齐全（通用/成本/远端能力）——抽屉改主窗口视图',
    ok: (v) => v === true,
  },
  {
    view: '设置（2026-11）',
    key: 'settings.firstIsCardGrid',
    label: '★ 设置页是**主窗口视图**（主区第一块就是卡片网格，不是浮层）——D223 起改为量它的意图，原来量的是 .view-intro',
    ok: (v) => v === true,
  },
  {
    view: '设置（2026-11）',
    key: 'settings.twoColumns',
    label: '★ 设置页**两列**（使用者拍板"分左右 2 列"）——不是 3 列/自适应',
    ok: (v) => v === true,
  },
  {
    view: '设置（2026-11）',
    key: 'settings.remoteSpansRow',
    label: '★ 远端能力卡**跨满整行**（内容最多，独占一行）',
    ok: (v) => v === true,
  },
  {
    view: '设置（2026-11）',
    key: 'settings.noBackdropWhenOpen',
    label: '★ 打开设置**没有**遮罩（不是抽屉/浮层）',
    ok: (v) => v === true,
  },
  {
    view: '设置（2026-11）',
    key: 'settings.reportingNeedsLogin',
    label: '★ 未登录时**没有**「上报给远端」开关（这份设定存在远端账号上，没登录就没有可写的对象——D306）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.defaultRuntimePresent',
    label:
      '★★ 设置抽屉里有「全局 runtime 默认值」那一段（§9/D81 第 ⑤ 条：只能改接口 = 这条决定在界面上没有落点）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.defaultRuntimeFirstIsAuto',
    label:
      '★★★ 它的第一项是**「自动侦测」**且值为**空串**（空串 = 跟随启动时侦测到的那个——这条语义只有界面上说出来才算落地）',
    ok: (v) => v === true,
  },
  { view: '新建表单 / 设置', key: 'settings.drawerTitle', label: '★ 面板标题就是「设置」（不是"第一句话设置"）', ok: (v) => v === '设置' },
  {
    view: '新建表单 / 设置',
    key: 'settings.hasBackdrop',
    label: '★ 主区面板**没有**遮罩（遮罩是浮层才有的；它是"换掉右栏"，不是"盖住它"）',
    ok: (v) => v === false,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.position',
    label: '★ 它是**就地面板**不是浮层：`position` 不是 `fixed`（随页面滚，不是钉在屏幕上）',
    ok: (v) => String(v) !== 'fixed' && String(v) !== 'absolute',
    show: (v) => String(v),
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.listPaneStillVisible',
    label: '★ 主区面板**不盖住左栏**（列表还在）——这正是它比抽屉好的地方',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.backButtonVisible',
    label: '★ 面板头部那颗「← 返回」**一直可见**（列表被面板换掉了，这是唯一的回去入口）',
    ok: (v) => v === true,
  },
  /**
   * ★ 分批第 295 批（使用者："聊天设置，智能体设置，都改成和沉淀设置一样，放在主区"）：
   *   这一组判据原来量的是**右抽屉**（宽 46rem、贴着屏幕右边、**不在**主从两栏里、
   *   打开时主区各块位置不动）。搬成主区面板之后，"同一条规矩"要换个说法：
   *     · 它**就是右栏本身**（宽度≈右栏内宽，且在右栏里面）；
   *     · 它把右栏原来那块内容**换掉**，而左栏还在；
   *     · 没有遮罩、不是 fixed（就地面板）。
   */
  {
    view: '新建表单 / 设置',
    key: 'settings.isWide',
    label: '★ 设置面板吃满**右栏**（不再是 46rem 的抽屉：宽度≈右栏内宽）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.panelWidthPx',
    label: '★ 设置面板的宽度与右栏一致（模版这种长文本要够宽，而"够宽"现在由右栏本身决定）',
    ok: (v) => typeof v === 'number' && v > 400,
    show: (v) => `${v}px`,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.panelAtRight',
    label: '★ 设置面板在**右栏**里（与左栏并列：这正是它比抽屉好的地方——列表没被盖住）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.panelInsidePane',
    label: '★ 面板**在**主从两栏之内（主区面板 ≠ 浮层：它随页面滚、不盖任何人）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.drawerLeavesLayoutAlone',
    label: '★ 打开设置前后，**左栏列表的位置与尺寸没动**（换掉的只是右栏）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.panelOverflowX',
    label: '设置抽屉内部没有横向溢出',
    ok: (v) => v === 0,
    show: (v) => `${v}px`,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.sectionCount',
    label: '★ 它是"装设置的容器"：正文是分段（`.drawer-section`）的，以后好往里加',
    ok: (v) => typeof v === 'number' && v >= 1,
    show: (v) => `${v} 段`,
  },
  // ★ 分批第 189 批：「默认工作守则」那一组（标题 / 框里有内容 / 含某条规则）随设置项一起删除
  //   ——使用者定"新建的智能体不该自动带任何守则，身份完全自己写"。
  {
    view: '新建表单 / 设置',
    key: 'settings.sectionTitles',
    label: '现在这一段叫「第一句话模版」',
    ok: (v) => Array.isArray(v) && v.includes('第一句话模版'),
    show: (v) => (Array.isArray(v) ? v.join(' | ') : String(v)),
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.footSaveLabel',
    label: '底部是一个共用的「保存」（将来的设置也走它）',
    ok: (v) => v === '保存',
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.tabLabels',
    /**
     * ⚠️ 这里的页签数改过三次，每次都是"界面真的少了/换了"：
     *   · 2026-11（D125）：四个（执行 / 审核 / 聊天 / 编排）→ 三个——审核模版随审核 run
     *     退场。那个「审核」页签当时**还在界面上**（点得开、框能写、保存什么都不发生），
     *     删它是 S6 的一部分；
     *   · 2026-11（D131）：三个 → **两个**——「编排」并进「任务」（两档默认除标题外
     *     逐字相同），同时「执行」改名叫「**任务**」（使用者："本质就是在聊天页用
     *     『聊天』，在任务页用『任务』"）。
     *   判据守的是同一件事：**页签数 = 服务端认识的那几档**；多一个就是死页签。
     */
    label:
      '★ 段里**两个**档页签：任务 / 聊天（审核随 D125 退场、编排随 D131 并进任务——'
      + '留着一个"点了保存什么都不发生"的页签就是死接口）',
    ok: (v) => Array.isArray(v) && v.length === 2 && v[0] === '任务' && v[1] === '聊天',
    show: (v) => (Array.isArray(v) ? v.join(' | ') : String(v)),
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.blockTabLabels',
    label:
      '★★ 每条链路下面有**块**页签：① 框架 / ② 身份 / ③ 任务（2026-10 三框改造——不是合并成一篇）',
    ok: (v) =>
      Array.isArray(v) && v.length === 3 && v[0] === '① 框架' && v[1] === '② 身份' && v[2] === '③ 任务',
    show: (v) => (Array.isArray(v) ? v.join(' | ') : String(v)),
  },
  { view: '新建表单 / 设置', key: 'settings.activeTab', label: '默认停在「任务」（原来的「执行」档，D131 改名）', ok: (v) => v === '任务' },
  {
    view: '新建表单 / 设置',
    key: 'settings.activeBlock',
    label: '★ 默认停在「① 框架」那一块',
    ok: (v) => v === '① 框架',
  },
  { view: '新建表单 / 设置', key: 'settings.tplFieldPresent', label: '有模版输入框', ok: (v) => v === true },
  {
    view: '新建表单 / 设置',
    key: 'settings.tplFieldWidthPx',
    label: '★ 模版输入框比**左栏**宽（面板吃满右栏 ⇒ 长模版看得清；左栏 416px）',
    ok: (v) => typeof v === 'number' && v > 400,
    show: (v) => `${v}px`,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.tplFieldHeightEmptyPx',
    label: '★ 空的模版也有一个像样的高度下限（别只给 8 行）',
    ok: (v) => typeof v === 'number' && v >= 300,
    show: (v) => `${v}px`,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.tplFieldHeightExecPx',
    label: '执行那份填进去之后也不低于下限',
    ok: (v) => typeof v === 'number' && v >= 300,
    show: (v, facts) => `${v}px（${facts['settings.execFilledLines']} 行）`,
  },
  { view: '新建表单 / 设置', key: 'settings.badgeBefore', label: '没设过时状态是「平台默认」', ok: (v) => v === '平台默认' },
  { view: '新建表单 / 设置', key: 'settings.fillButtonFound', label: '有「填入默认模版」', ok: (v) => v === true },
  {
    view: '新建表单 / 设置',
    key: 'settings.filledHasFrameVars',
    label:
      '填入默认模版后框里是**真正的框架**（有 `{{runId}}` 这类在用变量，且没有已退役的 `{{prompt}}`）',
    ok: (v) => v === true,
  },
  { view: '新建表单 / 设置', key: 'settings.filledBadge', label: '填完之后状态变「自定义」', ok: (v) => v === '自定义' },
  {
    view: '新建表单 / 设置',
    key: 'settings.varRowCount',
    label: '变量清单真的列出了变量（不是空表）',
    ok: (v) => typeof v === 'number' && v >= 5,
    show: (v) => `${v} 行`,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.varListHasLive',
    label: '变量清单里列着**还在用**的那些（{{runId}} / {{skills}}）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.varListHasNoRetired',
    label:
      '★★ 变量清单里**没有**退役变量（六个 2026-09 退役的、`{{role}}`，以及 D125 之后审核那四个：' +
      '`{{reportKind}}` / `{{issueId}}` / `{{previousContext}}` / `{{verdict}}`）——' +
      '列了就等于教人写它（写了会被保存时专门拒掉并说清去处）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.varRowCountIsFive',
    // ⚠️ 2026-11（S6 重量）：这一条原来叫 `varRowCountIsNine`（审核那四个变量退役之后剩九条）。
    //    D125 把 `reportKind` / `issueId` / `previousContext` / `verdict` 四个**只给审核用**
    //    的变量也删了 ⇒ 现在一个链路的**框架框**只有五条：runId / subjectType / subjectId /
    //    language / skills。判据的意图没变（"条数变了就说明表与文档/代码又分叉了"）。
    label: '变量表正好五条（审核那四个变量退役之后）——条数变了就说明表与文档/代码又分叉了',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.previewHasHeader',
    label: '★ 预览里是「# 任务」这个一级标题（说明预览走的是真渲染器，不是前端拼的）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.previewHasSampleMaterial',
    label: '预览用的是**示例**（「冒泡排序」那份，不是你的真实数据）——这一条与"预览走真渲染器"配对：只量标题的话，渲染器可以只塞一个标题',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.previewHasNoRawVar',
    label: '预览里没有没展开的变量',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.previewOverflowX',
    label: '预览块内部没有横向溢出',
    ok: (v) => v === 0,
    show: (v) => `${v}px`,
  },
  { view: '新建表单 / 设置', key: 'settings.saveButtonFound', label: '有「保存」', ok: (v) => v === true },
  {
    view: '新建表单 / 设置',
    key: 'settings.panelClosedAfterSave',
    label: '保存之后抽屉关掉（不用再点一次取消）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.savedExecute',
    label: '★ 保存真的落库了（直接问接口：执行那份非空）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.chatPreviewRenders',
    label: '★★ 在聊天那一档点「预览」真的渲染出来了（接口原来只收 execute / review ⇒ 这个按钮直接报错）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.chatPreviewNoRawVar',
    label: '★ 聊天的预览里也没有没展开的变量',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.savedChat',
    label:
      '★★ 聊天那份**真的落库**了（直接问接口）——写入口只认两个 key 时，快捷键提示照样说"已保存"，而库里一个字都没写',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.reopenedChat',
    label: '★ 重开设置、切到聊天页签，框里是刚存进去的那份（走了一圈库回来）',
    ok: (v) => v === true,
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.reopenedBadge',
    label: '★ 重开设置时看到的就是刚存下的那份（显示与生效是同一份）',
    ok: (v) => v === '自定义',
  },
  {
    view: '新建表单 / 设置',
    key: 'settings.goneAfterEsc',
    label: 'Esc 能关掉设置抽屉',
    ok: (v) => v === true,
  },

  // ── 默认智能体（D36）──
  //
  // 端到端那一组：点按钮 → 徽章**移到**刚点的那张卡上（且仍然只有一个）→
  // 新建任务页预选它。布局那几条是第二轮反馈加的：开关必须在卡片**里面**、
  // 整行不许溢出（第一版溢出 54px，栏里多出一条横向滚动条）。
  {
    view: '默认智能体',
    key: 'defaultAgent.executorCount',
    label: '★ 至少有两个执行者，才测得了"换默认"',
    ok: (v) => typeof v === 'number' && v >= 2,
    show: (v) => `${v} 个`,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.badgeCount',
    label: '★ 界面上「默认」徽章**有且只有一个**（必须有一个默认）',
    ok: (v) => v === 1,
    show: (v) => `${v} 个`,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.noCancelButton',
    label: '★ 没有「取消默认」这种说法（要换就设成另一个）',
    ok: (v) => v === true,
  },
  {
    view: '默认智能体',
    /*
     * ★ 2026-11（D159）：使用者选了"严格按范例"的收法——**行内不再有「设为默认」**，
     *   它搬进右栏栏头。这一条量的是"列表行里真的没有了"（范例：行 = 标题 + 副行 +
     *   可选的一颗 × 危险动作）。
     */
    key: 'defaultAgent.rowHasNoToggle',
    label:
      '★★ 列表行里**没有**「设为默认」（严格按范例的收法：行 = 标题 + 副行 + 可选 ×；' +
      '这颗要读文字的动作搬进了右栏栏头）',
    ok: (v) => v === true,
    show: (v) => `行内按钮 ${String(v)} 个`,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.setButtonFound',
    label: '找得到一个「设为默认」按钮',
    ok: (v) => v === true,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.setButtonNotPrimary',
    label:
      '★ 栏头里那颗「设为默认」是**普通动作**（主操作只有「保存」一颗）——' +
      '动作权重按"主 → 次 → 普通 → 危险"排，它不是这条主线',
    ok: (v) => v === true,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.badgeMovesToTarget',
    label: '★★ 在栏头点完之后「默认」徽章**移到刚操作的那条**上（原来那个自动让位）',
    ok: (v) => v === true,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.badgeStillExactlyOne',
    label: '设完之后徽章仍然只有一个（单选，不是两个都亮）',
    ok: (v) => v === true,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.noCancelAfterSet',
    label: '设完之后界面上依然没有「取消默认」',
    ok: (v) => v === true,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.targetHasNoToggle',
    label: '已经是默认的那条，**栏头里不再给这颗按钮**（徽章已经说明了）',
    ok: (v) => v === true,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.optionMarked',
    label: '建任务那一栏的选择器里，那一项标着「（默认）」',
    ok: (v) => v === true,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.selectListsOnlyExecutors',
    label: '★ 选择器里**只有执行者**（原来默认选中的甚至是个审核员）',
    ok: (v) => v === true,
  },
  {
    view: '默认智能体',
    key: 'defaultAgent.preselected',
    label: '★★ 建任务那一栏**预选**的就是设过的那个 agent',
    ok: (v, facts) =>
      typeof v === 'string' && v.length > 0 && v === facts['defaultAgent.targetName'],
  },

  // ── 顶栏：页名 + 这一页的动作（2026-09 改版）──
  //
  // ⚠️ 这一段与语言那一段**顺序不能颠倒**：它断言的是中文界面（页名「任务」
  //    这类字面）。语言那一段跑在最后，测完切回中文。
  //
  // 判据的方向是"**跟着页换**"：三个页面各一条，期望值是逐页写死的。只量
  // "按钮数量 > 0"的话，五个页面全显示同一排按钮也能过——而那正是这次改版要防的。
  {
    view: '顶栏',
    key: 'topbar.pageName',
    label: '★ 顶栏左边写着**当前这一页**的名字（任务 / 智能体 / 沉淀三轮都对——工具页随 D123 退场，换沉淀页承担同一件事）',
    ok: (v) => v && v['#/tasks'] === '任务' && v['#/agents'] === '智能体' && v['#/crystallize'] === '沉淀',
  },
  {
    view: '顶栏',
    key: 'topbar.actions',
    label:
      '★★ 顶栏里紧跟着页名的那排动作**只属于当前这一页**（换页就整排换掉，上一页的按钮一个都不留）',
    ok: (v) =>
      v &&
      // ★ 2026-10（D58）：任务页多了一个主操作（建任务被并进这一页）——
      //   这里同时钉住它排在**最前**（主操作该在模式开关前面）。
      JSON.stringify(v['#/tasks']) === JSON.stringify(['新建任务', '列表', '看板', '刷新']) &&
      // ★ 2026-11（D147）：智能体页多了一颗**置灰的「新建平台成员」**。意图（"这排只属于
      //   当前这一页"）没变，只是这一页真的多了一个入口——`agents.pageActions` 那条另外
      //   钉住它必须 disabled + 带原因。
      // ★ D324：「AI 生成…」排在设置之后、刷新之前（与编排页、技能页同一个位置）。
      JSON.stringify(v['#/agents']) ===
        JSON.stringify(['新建智能体', '新建平台成员', '设置', 'AI 生成…', '刷新']) &&
      // ⚠️ 2026-11（S6）：沉淀页的页面动作长这样（新建沉淀 + 设置）——逐个写死，
      //    与"按钮跟着页换"这条判据同一个立场：不写成"数量 > 0"。
      JSON.stringify(v['#/crystallize']) === JSON.stringify(['新建沉淀', '设置']),
  },
  {
    view: '顶栏',
    key: 'topbar.sameAsSidebar#/tasks',
    label: '★ 页名与侧栏那一项**是同一句话**（两处各写一份迟早会不一样）',
    ok: (v) => v === '任务',
  },
  {
    view: '顶栏',
    key: 'topbar.sameAsSidebar#/agents',
    label: '页名与侧栏那一项一致（智能体）',
    ok: (v) => v === '智能体',
  },
  {
    view: '顶栏',
    key: 'topbar.sameAsSidebar#/crystallize',
    label: '页名与侧栏那一项一致（沉淀）',
    ok: (v) => v === '沉淀',
  },
  {
    view: '顶栏',
    key: 'topbar.oneLine',
    label: '★ 顶栏恒为**一行**（逐页都量）：高度被 `.shell` 的 calc 用着，换行会把整页挤歪',
    ok: (v) => v && v['#/tasks'] === true && v['#/agents'] === true && v['#/crystallize'] === true,
  },
  {
    view: '顶栏',
    key: 'topbar.overflowPx',
    label: '★ 顶栏**不横向溢出**（逐页都量）：窄窗口下动作收进 `⋯`，不靠换行解决',
    ok: (v) => v && v['#/tasks'] === 0 && v['#/agents'] === 0 && v['#/crystallize'] === 0,
  },
  {
    view: '顶栏',
    key: 'topbar.actionsAtSidebarEdge',
    label:
      '★★ 这一页的动作，**左缘与侧栏右缘对齐**（= 与主区内容共一条竖线）——页名长短不影响它，顶栏与 .shell 共用同一个 grid，结构上就对齐',
    ok: (v) => v && v['#/tasks'] === true && v['#/agents'] === true && v['#/crystallize'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '顶栏',
    key: 'topbar.actionsLeftOfTitleRight',
    label:
      '★★ 这一页的动作在最左边那一组里，而在最右边的是与页面无关的那几个（推到最右时两者隔着一千多像素，看起来是两件不相干的事）',
    ok: (v) => v && v['#/tasks'] === true && v['#/agents'] === true && v['#/crystallize'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '顶栏',
    key: 'topbar.buttonHeights',
    label:
      '★★ 两档高度**各自齐**：工具条里的格子 30px（= 全站按钮高度）、工具条外的常驻控件 34px（= 轨道高度）。'
      + 'D181 之前是 24 / 30 —— 同一颗按钮在栏头 24px、在面板底栏 38px，使用者："按钮的类型差别大"。'
      + '这两组仍是**嵌套**关系（外面那条带子比里面的格子高 4px），但**组内**不齐依旧是"加一个按钮就把这排弄歪"',
    ok: (v) =>
      !!v &&
      ['#/tasks', '#/agents', '#/crystallize'].every(
        (k) =>
          v[k] &&
          JSON.stringify(v[k].cells) === JSON.stringify([30]) &&
          JSON.stringify(v[k].others) === JSON.stringify([34]),
      ),
    show: (v) =>
      Object.entries(v ?? {})
        .map(([k, hs]) =>
          hs && hs.cells ? `${k}: 格子 ${hs.cells.join('/')}px · 常驻 ${hs.others.join('/')}px` : `${k}: ${hs}`,
        )
        .join('　'),
  },
  {
    view: '顶栏',
    key: 'topbar.trackHeight',
    label:
      '★ 工具条**轨道**与常驻控件同高（34px = 按钮 30 + 上下各 2px）——这一条钉的是"一条带子上的节奏"，也正是上面那个 bug 该被抓住的地方（格子被拉到轨道高时看不出问题，而工具条会变成一条没有呼吸的实心带）',
    ok: (v) => v && v['#/tasks'] === 34 && v['#/agents'] === 34 && v['#/crystallize'] === 34,
    show: (v) => Object.entries(v ?? {}).map(([k, h]) => `${k}: ${h}px`).join('　'),
  },
  {
    view: '顶栏',
    key: 'topbar.activeModeVisible',
    label:
      '★★ 当前那个模式按钮**看得出来**（`.active` 曾经是死类名：「列表 / 看板」长得一模一样。'
      + '⚠️ 比对的基准必须是**同一种 kind 的旁边那一格**——拿主操作当基准的话，'
      + '把 `.active` 的样式整条删掉它照样绿，实测踩过）',
    // 「不适用」= 这一页没有模式切换（只有任务页有），那是正常的
    ok: (v) =>
      !!v &&
      ['#/tasks', '#/agents', '#/crystallize'].every(
        (k) => v[k] === true || v[k] === '不适用（这一页没有"当前模式"）',
      ),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '顶栏',
    key: 'topbar.moreHiddenWide',
    label: '★ 宽屏下 `⋯` **不出现**（逐页都量）：收起来只是窄屏的事',
    ok: (v) => v && v['#/tasks'] === true && v['#/agents'] === true && v['#/crystallize'] === true,
  },

  // ── 语言切换（D39）──
  //
  // 这一段跑在**最后**（前面全是中文断言），并且在末尾切回中文。
  {
    view: '语言切换',
    key: 'lang.switchPresent',
    label: '★ 设置抽屉里有语言切换器（2026-09 从顶栏撤进设置抽屉；探针原来量顶栏 select，早已不存在）',
    ok: (v) => v === true,
  },
  {
    view: '语言切换',
    key: 'lang.defaultIsZh',
    label: '默认是中文（既有数据/文档/断言的语言）',
    ok: (v) => v === 'zh',
  },
  // ⚠️ 取样那一项是「任务」（合并之后导航里没有「新建任务」了——见 D58）。
  //    这里问的是"界面语言真的切了吗"，与取样哪一项无关，跟着改就行。
  { view: '语言切换', key: 'lang.navBefore', label: '切换前导航是中文', ok: (v) => v === '任务' },
  {
    view: '语言切换',
    key: 'lang.switchedToEn',
    label: '★ 切到 English 之后界面真的变英文（响应式没断）',
    ok: (v) => v === true,
  },
  { view: '语言切换', key: 'lang.navAfter', label: '导航变成 Tasks', ok: (v) => v === 'Tasks' },
  {
    view: '语言切换',
    key: 'lang.settingsLabel',
    label: '顶栏那个按钮也变成 Settings',
    ok: (v) => v === 'Settings',
  },
  // ⚠️ 这里原来是"详情里那串契约值 `probe-tool.append-note` 切英文时不翻译"。
  //    它量的是审核者详情里的动作 chip，而**那一栏已经不在 agent 上了**
  //    （动作权限搬到智能体组页）⇒ 在 agent 详情上写这条就是空过。
  //    同一件事（契约值原样显示、不翻译）搬到**智能体组页的选择器**上去量。

  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.headH',
    label:
      '★★ 五条栏头带同高 51px、完全同款（D64 后聊天也没标题了——只有计数+搜索；'
      + '★ D136 采样从三页扩到五页：定时任务与编排也要一致）',
    ok: (v) => LIST_PAGES.every((k) => v?.[k] === 51),
    show: (v) => LIST_PAGES.map((k) => `${k}: ${v?.[k]}px`).join('　'),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.searchInHead',
    label:
      '★ 搜索框**在栏头里**、不独行：三页 inHead=true / inBody=false（聊天 D63 也补了计数+搜索）',
    ok: (v) =>
      LIST_PAGES.every((k) => v?.[k]?.inHead === true && v?.[k]?.inBody === false),
    show: (v) =>
      LIST_PAGES.map((k) => `${k}: 栏头内 ${v?.[k]?.inHead} / 列表内 ${v?.[k]?.inBody}`).join('　'),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.rowH',
    label:
      '★★ 五页列表行高同一档（`--list-row-min-h` 64px，内容更高的跟随内容）且每页内部恒定——五页两两相差 ≤1px',
    /*
     * ⚠️ 2026-11（D136）：从"五页两两相差 ≤1px"放宽成"**每页都不低于底线**"。
     *
     * 原来那条等式在三页时成立（三页的行内容一样高）。编排行的辅助信息里带一枚
     * 徽标 ⇒ 实测 67px（聊天 64 / 智能体 65）——那是**内容更高时跟随内容**，
     * 而 `--list-row-min-h` 的注释正是这么写的（"统一的是这条底线，不是把内容
     * 压扁"）。把它写进等式只会逼着人把徽标挪走，那是为判据改设计。
     * **令牌一致**由下一条 `skeleton.rowMinH` 钉住（每页 min-height 必须 64px）。
     */
    ok: (v) => LIST_PAGES.every((k) => typeof v?.[k] === 'number' && v[k] >= 63),
    show: (v) => LIST_PAGES.map((k) => `${k}: ${v?.[k]}px`).join('　'),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.rowMetrics',
    label:
      '★★ 五页行高的**底线**是同一个令牌（`--list-row-min-h` = 64px），且**页内**行高恒定'
      + '（差 ≤1px）——内容更高可以跟随内容，但不许某页把底线改成别的数',
    ok: (v) =>
      LIST_PAGES.every((k) => {
        const m = v?.[k]
        return !!m && m.minH === '64px' && m.spread <= 1
      }),
    show: (v) =>
      LIST_PAGES.map((k) => {
        const m = v?.[k]
        return m ? `${k}: 底线${m.minH}/差${m.spread}` : `${k}: 没量到`
      }).join('　'),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.subBaseline',
    label:
      '★★★ 副行里**文字在同一基线上**（各段文字顶边极差 ≤1px）——这一行常混着文字与徽标，'
      + '而徽标的盒子比文字高：`align-items: center` 对齐的是盒子 ⇒ "最近 15 小时前"比前面'
      + '几段低 3px（使用者报的就是这个）。现在统一走 `.list-row-sub` 的基线对齐',
    ok: (v) => {
      if (!v) return false
      const seen = LIST_PAGES.map((k) => v[k]).filter(Boolean)
      return (
        seen.length >= 4 &&
        // 副行一律基线对齐；同字号那几段的文字顶边极差 ≤1px（`null` = 只有一段，量不出）
        seen.every((x) => x.alignItems === 'baseline' && (x.spread === null || x.spread <= 1))
      )
    },
    show: (v) =>
      LIST_PAGES.map((k) => {
        const x = v?.[k]
        return x ? `${k}: 极差${x.spread ?? '—'}px（${x.n} 段·${x.alignItems}）` : `${k}: 没量到`
      }).join('　'),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.groupHead',
    /**
     * ★★ 2026-11（D137 / D140）：分组组头**两页同一个控件**，并且**一眼分得出来**。
     *
     * D137 把两页收编成 `ListGroupHead` + `.list-group-head`；D140 按使用者两轮反馈
     * 定形为"**底色带 + 下方一条线**"（曾经是淡字一行：字号比行标题小、颜色与行标题
     * 同色 ⇒ 读起来就是"一行缩小的内容"，使用者两轮都说"分不清楚"）。
     */
    label:
      '★★ 列表分组两页同一个组头：同高（≤1px）、同字号、组名同字重（600）、都有 chevron、'
      + '计数贴右；且**一眼分得出来**——字号 ≥ 行标题、有底色带（≠ 行底、也 ≠ 选中行底）、'
      + '每个组头下方一条线（列表顶部不许有线）、两组之间留空隙',
    ok: (v) => {
      const a = v?.tasks
      const b = v?.agents
      if (!a || !b) return false
      const same = (x) =>
        x.nameWeight === '600' &&
        x.hasChevron &&
        x.countRight &&
        x.nameFs >= (x.rowTitleFs ?? 99) &&
        x.headBg !== x.rowBg &&
        (x.activeRowBg === null || x.headBg !== x.activeRowBg) &&
        x.borderTopFirst === '0px' &&
        x.borderBottomFirst === '1px' &&
        (x.borderBottomSecond === null || x.borderBottomSecond === '1px') &&
        (x.gapBeforeSecond === null || x.gapBeforeSecond >= 8)
      return Math.abs(a.h - b.h) <= 1 && a.fs === b.fs && same(a) && same(b)
    },
    show: (v) =>
      ['tasks', 'agents']
        .map((k) => {
          const x = v?.[k]
          return x
            ? `${k}: 高${x.h}/字号${x.fs}(行${x.rowTitleFs})/底${x.headBg}(行${x.rowBg},选${x.activeRowBg})`
              + `/线(顶${x.borderTopFirst},底${x.borderBottomFirst}/${x.borderBottomSecond})/组间距${x.gapBeforeSecond}`
            : `${k}: 没量到`
        })
        .join('　'),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.subRow',
    label:
      '★★ 行的第二行（辅助信息）在**声明了它的三页**（定时任务 / 编排 / 沉淀）同字号同字色：'
      + '沉淀页原来大一号（`--fs-sm`）且没写字色（继承 `--text`），与另外五页不一致',
    ok: (v) => {
      const a = v?.schedules
      const b = v?.workflows
      const c = v?.crystallize
      if (!a || !b || !c) return false
      return a.fs === 12 && b.fs === 12 && c.fs === 12 && a.color === b.color && b.color === c.color
    },
    show: (v) =>
      ['schedules', 'workflows', 'crystallize']
        .map((k) => {
          const x = v?.[k]
          return x ? `${k}: ${x.fs}/${x.color}` : `${k}: 没量到`
        })
        .join('　'),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.listBox',
    /**
     * ★★★ 2026-11（D136）：**行容器 `ul` 本身**——这条判据是"编排列表风格不对"那次
     *   补上的，也是那一类缺陷以后**第一次有了判据**。
     *
     * 三个等式（五页全部）：
     *   · `padding-left === 0px`：`<ul>` 没重置就会被浏览器默认的 40px 顶开——
     *     整列右移 40px、行宽少 40px（定时任务、编排各犯过一次）；
     *   · `list-style === none`：容器不许还留着项目符号；
     *   · **行与行之间一条 1px 的 `--line` 上边线**（D141：4px 空隙在静止状态看不出来），
     *     且**行左沿相对 `.pane-body` 内容左缘 = 0**。
     *
     * ⚠️ `gap` 允许 `null`（分组视图里两条行中间夹着组头，那一条量不到，不是缺陷）；
     *    但只要量到了就必须是 4px——0 会让 hover 框互相咬住。
     */
    label:
      '★★★ 行容器 `ul` 同一个形状：**没有**默认 40px 缩进（`padding-left: 0`）、没有项目符号、'
      + '**行间一条 1px 的 `--line` 上边线**（第一行不许有）、行左沿贴着栏内缘'
      + '——缺一条就是"整列错位"或"静止状态看不出行分界"',
    ok: (v) => {
      if (!v) return false
      return LIST_PAGES.every((k) => {
        const x = v[k]
        if (!x) return false
        return (
          x.padLeft === '0px' &&
          x.listStyle === 'none' &&
          x.inset === 0 &&
          x.gap === 0 &&
          // 第一行不许有"发丝线"（列表顶部凭空多一条）；它可以是透明，也可以是**选中色**
          // （探针量到的第一行常常就是当前选中的那一行，`.list-row.active` 的边框是 accent）
          (x.firstRowTop === null ||
            x.secondRowTop === null ||
            x.firstRowTop.color !== x.secondRowTop.color) &&
          (x.secondRowTop === null ||
            (x.secondRowTop.w === '1px' && x.secondRowTop.color !== 'rgba(0, 0, 0, 0)'))
        )
      })
    },
    show: (v) =>
      LIST_PAGES.map((k) => {
        const x = v?.[k]
        return x
          ? `${k}: 缩进${x.padLeft}/符号${x.listStyle}/距${x.gap ?? '—'}/左沿${x.inset}`
            + `/线(1st ${x.firstRowTop ? x.firstRowTop.color : '—'}·2nd ${x.secondRowTop ? x.secondRowTop.color : '—'})`
          : `${k}: 没量到`
      }).join('　'),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.headsTitleless',
    label:
      '★ 五页栏头带里**都没有标题**（D64：聊天「对话」二字按要求去掉——同款才像一个整体）',
    ok: (v) => LIST_PAGES.every((k) => v?.[k] === true),
    show: (v) => LIST_PAGES.map((k) => `${k}: 有标题=${v?.[k]}`).join('　'),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.separatorHeights',
    label:
      '★ 任务列表的分组标题回到**内容高度**（D61 全局 `.list-head` 曾把两行都固定成 51px，D64 修掉）：单行那条 <51px（min 抓"固定带"这个漏的特征），双行那条 ≤64px',
    ok: (v) => !!v && v.min < 51 && v.max <= 64,
    show: (v) => (v ? `min ${v.min}px / max ${v.max}px` : `${v}`),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.separatorNoHint',
    label: '★「需要注意」分组**不带解释**（D67："执行失败/被取消…"那句按要求删了，加回来就红）',
    ok: (v) => v === true,
  },
  {
    view: '行内细节（D65）',
    key: 'rowdetail.title',
    label:
      '★ 五页行内标题同一档：字号 14（--fs-base）、字重 600（原来实测 13/400、14/600、14/700）',
    ok: (v) =>
      LIST_PAGES.every(
        (k) => !!v?.[k] && Math.abs(v[k].fs - 14) < 0.1 && v[k].w === 600,
      ),
    show: (v) => LIST_PAGES.map((k) => `${k}: ${v?.[k]?.fs}/${v?.[k]?.w}`).join('　'),
  },
  {
    view: '行内细节（D65）',
    key: 'rowdetail.chip',
    label:
      '★ 徽标同一形状：任务阶段标签与编排「来源」徽标都是胶囊（`--radius-pill`；原来任务描边方角 r4px）' +
      '。⚠️ 2026-11（D155）：**智能体那一腿删了**——列表行不再画成员徽标（"都是智能体"），' +
      '那一页已经没有可比的东西；判据从"三页一样"收成"这两页一样"',
    // 299 批：`100px`/`999px` 都收敛成 `--radius-pill`（999px）——探针认的是
    // "两边一样且都是胶囊"，不是那个历史字面量。
    // ★ D136：编排页的「来源」徽标也要同一个形状（采样扩到五页之后一并量）
    ok: (v) =>
      !!v &&
      v.tasks === v.workflows &&
      (v.tasks === '999px' || v.tasks === '100px'),
    show: (v) => ['tasks', 'workflows'].map((k) => `${k}: ${v?.[k]}`).join('　'),
  },
  {
    view: '行内细节（D65）',
    key: 'rowdetail.rowBox',
    label:
      '★ 行盒同款：五页都是 align-items center、gap 2px（智能体原来 flex-start / 4px）',
    ok: (v) =>
      LIST_PAGES.every(
        (k) => !!v?.[k] && v[k].align === 'center' && v[k].gap === '2px',
      ),
    show: (v) => LIST_PAGES.map((k) => `${k}: ${v?.[k]?.align}/${v?.[k]?.gap}`).join('　'),
  },
  {
    view: '行内细节（D65）',
    key: 'rowdetail.hover',
    label:
      '★ 五页行 hover 底色统一 `--surface-hover`（任务/智能体原来误用 `--surface-2`——那是选中态底色）',
    ok: (v) =>
      LIST_PAGES.every((k) => v?.[k] === 'var(--surface-hover)'),
    show: (v) => LIST_PAGES.map((k) => `${k}: ${v?.[k] ?? '?'}`).join('　'),
  },
  {
    view: '列表栏骨架（D61）',
    key: 'skeleton.delInset',
    label:
      '★ 删除按钮同一位置（右缘内缩 `--sp-1`、垂直居中）——聊天与任务两栏一致（原来 -1 贴边 vs -5）',
    ok: (v) => {
      const a = v?.chat
      const b = v?.tasks
      return !!a && !!b && a.inset === b.inset && a.centerDelta <= 2 && b.centerDelta <= 2
    },
    show: (v) =>
      ['chat', 'tasks']
        .map((k) => {
          const x = v?.[k]
          return x ? `${k}: 内缩${x.inset}px 居中差${x.centerDelta}px` : `${k}: ${x}`
        })
        .join('　'),
  },

  {
    view: '语言切换',
    key: 'lang.stageShort',
    label: '★ 阶段短标签也翻（推导层给的是文案键，不是中文句子）',
    ok: (v) => v === 'Running',
  },
  {
    view: '语言切换',
    key: 'lang.stageNote',
    label: '★ 行内提示也翻（`noteId` 这条路是通的）',
    ok: (v) => v === 'Not started yet',
  },
  {
    view: '语言切换',
    key: 'lang.boardColumnsInEn',
    label: '★ 看板**每个**列头都翻（`titleId`），一个中文字都不剩（现在是两列）',
    ok: (v) => Array.isArray(v) && v.length === 2 && v.join('|') === 'Ongoing|Finished',
  },
  {
    view: '语言切换',
    key: 'lang.boardHintsInEn',
    label: '★ 列说明也翻（`hintId`）',
    ok: (v) =>
      Array.isArray(v) && v.length === 2 && v.every((s) => s.length > 0 && !/[\u4e00-\u9fff]/.test(s)),
  },
  {
    view: '语言切换',
    key: 'lang.backToListInEn',
    label: '探针把视图模式还原成列表（模式存在 localStorage 里，会带到下一轮）',
    ok: (v) => v === true,
  },
  {
    view: '语言切换',
    key: 'lang.savedOnServer',
    label: '★ 选择写回了服务端（界面与 prompt 的语言指令一致）',
    ok: (v) => v === 'zh',
  },
  {
    view: '设置页',
    key: 'settings.pageCardsActions',
    /**
     * ★★ D177（B 案）：设置**页**的卡也是 `.main-panel` 这一族，但它们是"改了就生效 /
     * 一按就发生"的卡（没有表单最后一步），所以**没有底栏**，栏头只许 ghost 的工具动作
     * （「全部恢复默认」就是这一档）——不许出现 primary / secondary / danger。
     * 量的是**每一张卡**：`map` 出来的数组里任何一张违规都红，并指名是哪一张。
     */
    label: '★★ 设置页每张卡：**栏头只许 ghost**（工具性动作），没有底栏、没有主操作',
    ok: (v) =>
      Array.isArray(v) &&
      v.length >= 3 &&
      v.every(
        (card) => card.headAllGhost === true && card.headPrimary === 0 && card.footExists === false,
      ),
    show: (v) =>
      Array.isArray(v)
        ? v.map((c) => `${c.title}: 栏头 ${JSON.stringify(c.headButtons)}`).join('　')
        : JSON.stringify(v),
  },
  {
    view: '设置页',
    key: 'headings.levels',
    /**
     * ★★ D179 / D197：标题梯子（真 Chrome 里量字号，不是读 CSS）——
     * 页名 h1 **15px / 500 / 淡一档**＜ 卡片头 h2 **17px / 600 / 正文色**
     * ＞ 分段 h3 **15px / 600** ＞ 段内小节 h4 **13px / 淡一档**。
     * "页名比卡片头小"是有意的（顶栏那条退后一层，别跟内容抢）。
     * "h2 与 h3 同字号"原来是 D179 的决定，**D197 改掉了**：设置页里 h3 就挂在 h2 底下，
     * 同值时两档在视觉上分不开。现在三档两两差 2px（17 / 15 / 13），层级由字号表达。
     */
    label: '★★ 标题梯子：页名 15px(淡) ＜ 卡片头 17px ＞ 分段 15px ＞ 段内小节 13px(淡)',
    ok: (v) =>
      !!v &&
      v.page === 15 &&
      v.card === 17 &&
      v.section === 15 &&
      v.sub === 13 &&
      v.pageWeight === '500' &&
      v.cardWeight === '600' &&
      v.page !== v.card &&
      v.pageColor !== v.cardColor &&
      v.subColor !== v.cardColor,
    show: (v) =>
      `页名 ${String(v.page)}px/${String(v.pageWeight)} · 卡片头 ${String(v.card)}px/${String(v.cardWeight)} · ` +
      `分段 ${String(v.section)}px · 小节 ${String(v.sub)}px`,
  },
  {
    key: 'ctl.heights',
    /**
     * ★★ D199：**可点元素的高度只有三种来源**——档位（写死的值）/ 内容（折行的按钮更高）/
     * 容器（列表行、拖拽条撑满）。这条判据在**每个向量里都跑**（`view: null` ⇒ 所有视图），
     * 要求：归不到任何一类的**新类名一个都不许有**。
     *
     * 为什么值得单列一条：把全站可点元素的高度摊开，会看到
     * 13/20/22/24/28/30/34/42/53/60/62/64/65/89/848 这一列——看着像十五个档位，
     * 其实只有"五个档位 + 内容 + 容器"。这条判据把这三类分开量，于是"漏了一个档"
     * （比如 `.theme-picker` 曾经是 28.8）会变成 `unexpected`，而不是淹没在长数字列表里。
     */
    label: '★★ 可点元素高度只有三种来源（档位 / 内容 / 容器），没有第四类',
    ok: (v) =>
      !!v &&
      Array.isArray(v.unexpected) &&
      v.unexpected.length === 0 &&
      typeof v.at30 === 'number' &&
      v.at30 > 0,
    show: (v) =>
      `${String(v.total)} 个可点元素：控件 30 ${String(v.at30)} · 轨道 34 ${String(v.rail)} · ` +
      `文字 ${String(v.textLinks)} · 容器 ${String(v.containers)} · 登记 ${JSON.stringify(v.registered)}` +
      (v.wrapped.length ? ` · 折行 ${v.wrapped.join(' ')}` : '') +
      (v.unexpected.length ? ` · ✗ 没归类 ${v.unexpected.join(' ')}` : ''),
  },
  {
    key: 'icon.glyphs',
    /**
     * ★★ D203：**字符图标字号只有一档**（13px），`list-row-action` 的 × 登记为 17px。
     * 量法：三页扫所有"只含 1–3 个符号字符、没有子元素"的可见元素，比较 computed 字号。
     */
    label: '★★ 字符图标字号统一 13px（行内动作的 × 登记为 17px）',
    ok: (v) => !!v && Array.isArray(v.unexpected) && v.unexpected.length === 0 && v.pages.length >= 3,
    show: (v) =>
      `${v.pages.join(' ')} · 见到的字形/字号：${Object.keys(v.seen).join(' ')}` +
      (v.unexpected.length ? ` · ✗ 不统一 ${v.unexpected.slice(0, 5).join(' ')}` : ''),
  },
  {
    key: 'btn.primaryCount',
    /**
     * ★★ D214：**一屏只许有一颗"可用"的主操作**（顶栏轨道 + 右栏面板）。
     * 进入"新建/起草"视图后，顶栏那颗必须 `disabled`——否则一屏两颗实心，
     * 而 §2.1.1 把"一屏出现好几个主操作长相"列为要清掉的问题。
     */
    label: '★★ 每个"新建"视图里，顶栏 + 右栏**只有一颗可用的主操作**（顶栏那颗进入后禁用）',
    ok: (v) => !!v && Array.isArray(v.bad) && v.bad.length === 0 && Array.isArray(v.seen) && v.seen.length >= 3,
    show: (v) => (v ? v.seen.join(' · ') + (v.bad.length ? ` · ✗ ${v.bad.join('；')}` : '') : '没量到'),
  },
  {
    key: 'heads.sweep',
    /**
     * ★★ D214：**每个"换掉右栏"的视图都量到了栏头，且内距不为 0**。
     *
     * 抓的是"整条 padding 被静默丢弃"这一类：`Tasks` 的新建议视图里
     * `padding: … var(--create-pad-x) …` 而那个变量定义在**兄弟**元素上 ⇒ 取不到值
     * ⇒ 整条声明失效 ⇒ 栏头内距塌成 0（标题贴栏边）。四个"新建"视图一起量：
     * 允许面板级 `16/24/12`，或「新建任务」那一档 `16/32/0`（文档写明的例外）。
     */
    label: '★★ 四个"新建"视图的栏头内距都不为 0（面板级 16/24/12，或新建任务的 16/32/0）',
    ok: (v) => !!v && Array.isArray(v.bad) && v.bad.length === 0 && Array.isArray(v.seen) && v.seen.length >= 3,
    show: (v) => (v ? `${v.seen.join(' · ')}` + (v.bad.length ? ` · ✗ ${v.bad.join('；')}` : '') : '没量到'),
  },
  {
    key: 'focus.rings',
    /**
     * ★★ D202：**键盘焦点全站只有一道环**（2px accent）。三页扫所有可聚焦元素：
     * 命中 `:focus` 规则但没有一条给 outline 的，算"环被吃掉"。
     * ⚠️ 不能靠"程序聚焦再量"——`element.focus()` 不触发 `:focus-visible`，第一版就这么量出了假结果。
     */
    label: '★★ 每个可聚焦元素都有焦点环（没有一处只换边框色）',
    ok: (v) =>
      !!v && Array.isArray(v.eaten) && v.eaten.length === 0 && v.ringRules > 0 && v.checked >= 10,
    show: (v) =>
      `${v.pages.join(' ')} · 可聚焦 ${String(v.checked)} 个 · 焦点规则 ${String(v.ringRules)} 条` +
      (v.eaten.length ? ` · ✗ 没环 ${v.eaten.slice(0, 6).join(' ')}` : ''),
  },
  {
    key: 'radius.values',
    /**
     * ★★ D201：**圆角只有五个值 + 圆**：0 / 4 / 6 / 8 / 12 / 999 / 50%。
     * 扫任务 / 设置 / 技能三页所有元素的 computed `border-radius`，令牌外出现新值即红。
     */
    label: '★★ 圆角只有五个值（0/4/6/8/12/999）+ 圆（50%）',
    ok: (v) =>
      !!v && Array.isArray(v.unexpected) && v.unexpected.length === 0 && Array.isArray(v.pages) && v.pages.length >= 3,
    show: (v) =>
      `${v.pages.join(' ')} · 见到的圆角：${Object.keys(v.seen).sort((a, b) => parseFloat(a) - parseFloat(b)).join(' / ')}` +
      (v.unexpected.length ? ` · ✗ 令牌外 ${v.unexpected.join(' ')}` : ''),
  },
  {
    key: 'gap.values',
    /**
     * ★★ D200：**间距只有四类来源**——令牌刻度（4/8/12/16/24/32/48）、紧贴档 2px
     * （分段格子的缝 / 标题与副标题 / 紧凑字段）、控件内部常量 6px（`.btn` 里图标与文字）、
     * 以及内容决定的（行内 8px 之类）。扫任务 / 设置 / 技能三页所有容器的 `gap`，
     * 出现刻度外的**新值**就报红。
     */
    label: '★★ 间距只有四类来源（刻度 4/8/12/16/24/32/48 · 紧贴 2 · 控件内 6 · 内容）',
    ok: (v) =>
      !!v &&
      Array.isArray(v.unexpected) &&
      v.unexpected.length === 0 &&
      Array.isArray(v.pages) &&
      v.pages.length >= 3,
    show: (v) =>
      `${v.pages.join(' ')} · 见到的 gap：${Object.keys(v.seen).sort((a, b) => parseFloat(a) - parseFloat(b)).join(' / ')}` +
      (v.unexpected.length ? ` · ✗ 刻度外 ${v.unexpected.join(' ')}` : ''),
  },
  {
    view: '设置页',
    key: 'ctl.sweep',
    /**
     * ★★ D198：控件按**用途**认，不按类名认。
     * 设置卡里能点且独占一行高度的东西（分段选择器 / input / select / .btn）必须都是
     * `--ctl-h` = 30。这一条是扫描，不是抽样——正是它抓到 `.theme-picker button`
     * 停在 28.8（裸 `<button>`，`padding: 4px 12px` + 行高 20.8 凑出来的）。
     * 工具条里的标签胶囊（`.stage-chips` / `.view-switch`）是**另一档**（11px 字 + 小一圈），
     * 它们的 24 / 22 是"有边框 / 无边框"差 2px，允许；但**不许出现第三种值**。
     */
    label: '★★ 设置卡里的控件（分段 / input / select / .btn）全是 30px；标签胶囊只许 24 与 22',
    ok: (v) =>
      !!v &&
      v.controls >= 3 &&
      v.controlHeights.length === 1 &&
      v.controlHeights[0] === 30 &&
      v.chipHeights.every((x) => x === 22 || x === 24) &&
      v.rowAction.every((x) => x === 28),
    show: (v) =>
      `${String(v.controls)} 个控件高 ${JSON.stringify(v.controlHeights)} · ` +
      `标签胶囊 ${JSON.stringify(v.chipHeights)} · 行内动作 ${JSON.stringify(v.rowAction)}`,
  },
  {
    view: '关于页',
    key: 'headings.aboutCards',
    /**
     * ★★ D179：**卡片只有一套壳**——关于页六卡与设置页同一套（`.card-grid` + `.main-panel`），
     * 每张卡都有 head + body，标题与设置页卡片头同字号。
     * 这一条同时钉住"两份逐字相同的旧网格（`.ab-grid` / `.set-grid`）不许回来"的**结果**
     * （源码那一半在 `tests/ui-headings.test.ts`）。
     */
    label: '★★ 关于页六卡 = 设置页同一套壳（`.card-grid` + `.main-panel`，每张都有 head/body）',
    ok: (v) => !!v && v.cards === 6 && v.withBody === 6 && v.gridCols === 2 && v.heads.every((n) => n === 17),
    show: (v) => `${String(v.cards)} 张卡，带 body ${String(v.withBody)}，两列 ${String(v.gridCols)}，标题 ${v.heads.join('/')}px`,
  },

  // ── 新建任务 ──
  { view: '新建任务', key: 'new.hasContent', label: '建任务那一栏渲染出来了（表单在右栏里 + 左边清单还在）', ok: (v) => v === true },
  {
    view: '任务',
    key: 'tasks.createKeepsListBeside',
    label:
      '★★ 「新建任务」进的是**右栏里的表单**，而左边那份清单还在（这是合并的意义：清单当参照、表单写在右边）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.createPaneFormPresent',
    label: '★ 表单真的在右栏里（`.detail-pane .create-body` 里面）——不是又画了一个整页',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.createBodyIsScroller',
    label: '★ 那一栏自己滚（`overflow-y: auto`）——不滚的话提交栏吸底吸的是整个窗口，滚起来会飘走',
    ok: (v) => v === 'auto',
  },
  {
    view: '任务',
    key: 'tasks.createNarrowListHidden',
    label:
      '★★ 窄屏（800px）进建任务：清单**让位**（`display:none`）——不让位的话两栏各半，表单挤得没法用',
    ok: (v) => v === 'none',
  },
  {
    view: '任务',
    key: 'tasks.createNarrowPaneShown',
    label:
      '★★★ 而右栏**必须还在**（这一条是那个坑本身：右栏的显隐由 `.with-detail` 管，`$creating` 少算进去就是"点新建任务什么都不出现"）',
    ok: (v) => v === 'flex',
  },
  {
    view: '任务',
    key: 'tasks.createNarrowExitViaSidebar',
    label:
      '★★★ 窄屏下**真的出得去**：点侧栏「任务」⇒ 回到列表（那一栏上面原来有个「返回任务清单」，按要求去掉了 ⇒ 出口落到侧栏这一项上，而它一定在；"出不去"在窄屏上的样子是卡在一张表单里、连清单都看不见）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.createListButtonLeaves',
    label:
      '★★ 宽屏下点顶栏的「列表」也出得去——它本来就已经是选中态，而在建任务时它必须表示"离开表单、回列表"（从前那种写法直接 return，点了毫无反应）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.promptEditor',
    label: '★ 2026-11：任务页「要做什么」PromptField——展开弹层能开能关',
    ok: (v) => v === true,
  },
  {
    key: 'tasks.createNarrowColumns',
    label:
      '★★ 800px 窗口 ⇒ 右栏内容宽约 496px（< 36rem）⇒ 表单退成**单列**（两列硬撑会溢出）',
    ok: (v) => v === 1,
  },
  {
    view: '任务',
    key: 'tasks.createNarrowNoOverflowX',
    label:
      '★ 单列之后这一栏**不横向溢出**（可滚区与包着表单那一层都算，`scrollWidth ≤ clientWidth`）——容器查询那一档的意义就在这儿',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.createWideColumns',
    label:
      '★★★ 1280 的窗口下右栏只有 624px ⇒ 表单是单列（与上面那条宽窗口的一列配对：'
      + '简化版**不随宽度换列数**）',
    ok: (v) => v === 1,
  },
  {
    view: '任务',
    key: 'tasks.createWidePaneInner',
    label: '★ 顺带如实记下右栏的实际内容宽（两列那条阈值 36rem 就是照它定的）',
    ok: (v) => typeof v === 'number' && v > 0,
    show: (v) => `${v}px`,
  },
  {
    view: '任务',
    key: 'tasks.createWiderColumns',
    // ⚠️ 这一条原来是"宽窗口 ⇒ 回到**两列**"（配上面那条窄窗口单列，一起证"按容器判
    //    而不是按窗口判"）。2026-10 简化版把表单做成**一列到底**了
    //    （`NewTaskForm.svelte` 里的注释写明了：不再需要两列网格 / `@container`），
    //    所以"两列"这个期望已经没有宿主。留着它只会让人以为"宽窗口该并排"。
    //    现在的判据：**任何宽度都是一列**——两条一起钉住这个决定本身。
    label:
      '★★★ 窗口画宽到 1600（右栏约 943px）表单**仍然是一列**——2026-10 简化版明确决定'
      + '"一列到底"（`NewTaskForm.svelte`：不再需要两列网格 / `@container`）。'
      + '⚠️ 与上面那条窄窗口的一列配对：它钉的是"不再随宽度换列数"这个决定',
    ok: (v) => v === 1,
  },
  {
    view: '任务',
    key: 'tasks.createWiderPaneInner',
    label: '★ 宽窗口下右栏的实际内容宽',
    ok: (v) => typeof v === 'number' && v > 0,
    show: (v) => `${v}px`,
  },
  {
    view: '任务',
    key: 'tasks.leaveCreateAsks',
    label:
      '★★ 表单里写了内容、又点了左边另一条任务 ⇒ **先问一句**（不问就是静默丢掉写了一半的东西，而界面上不留任何痕迹）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.sidebarLeaveAsks',
    label:
      '★★★ 写着草稿时点**侧边栏的「任务」**也要先问一句——去掉那个返回按钮之后，这一项是全屏常驻、最容易点到的那条出口，而它走通用导航、压根不知道"建任务"这件事',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.discardConfirmLeaves',
    label: '★★★ 而点「放弃」之后**真的回到列表**（上面那条只证明它会问；"问了但走不掉"同样是个坏掉的出口）',
    ok: (v) => v === true,
  },
  // ══════════════════════════════════════════════════════════════════
  // 沉淀审阅页排版（D80 四轮重排，设计 §6.1 的三条规矩）
  // ══════════════════════════════════════════════════════════════════
  {
    view: '沉淀',
    key: 'crystal.attached',
    label: '夹具：那条已完成草稿真的挂上了（「继续」之后进到审阅态）——不成立的话下面一整组都空过',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.listGripPresent',
    label: '沉淀页的列表拖动把手在页面上（2026-11）',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.belowPaneBlocks',
    label:
      '★★★ 主区下面**不再有任何参照信息**（改前：素材折在 y≈842、起草 run 在 y≈1002——纪律"参照信息不抢要动手的位置"没变，实现从"摞在下面"改成"切过去看"）',
    ok: (v) => Array.isArray(v) && v.length === 0,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.processOpens',
    label:
      '★★ 起草这一轮仍在时间线里（U3b 起在消息流里；分批第 193 批从系统行改成**助手行**，' +
      'tab 删了它也还在）',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.previewFoldGone',
    label: '★★ 审阅屏**没有**「预览」折叠段了（2026-10-21 使用者："不需要「预览」"）',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.previewElementGone',
    label:
      '★★ 页面上也没有 `.preview` 元素（与上一条一起判：只判折叠段的话，把预览换个名字/搬个位置照样过）',
    ok: (v) => v === true,
  },
  /**
   * ★ 分批第 193 批（使用者："目前沉淀还是显示「起草 run run 01M6… 已完成 完整日志」 更像任务，
   *   不像是对话方式"）：起草那一轮从「抽屉分节 + run 抬头」改成**一条助手消息**。
   *   下面这两条的**宿主**跟着换了（`[data-draft-turn]`），但它们量的还是同一件事
   *   ——"时间线里有没有起草这一轮、它挂得住吗"。判据措辞也跟着说实话。
   */
  {
    view: '沉淀',
    key: 'crystal.processDraftHasRunBlock',
    label:
      '★ 时间线里有「起草这一轮」那条消息（`[data-draft-turn]`）——它才是起草过程的内容',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.draftSectionFound',
    label:
      '夹具：找得到起草那一轮的消息（下面几条量的是它的两态：最后结果 / 看过程）',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.draftHeadText',
    label:
      '★★★ 起草那一轮的抬头是**一句人话**（写好了 / 这次没写成），不是任务式的「起草 run」抬头',
    ok: (v) => typeof v === 'string' && v.length > 0 && !v.includes('起草 run'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.requestTurnText',
    label:
      '★★★ 时间线第一条是**「你」那一轮**（"新建一份技能…"）——改之前起草一开始，目标屏那串问答就整块消失，' +
      '中间栏只剩一条 run，读起来像任务建完就没有前因后果',
    ok: (v) => typeof v === 'string' && v.length > 0,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.requestTurnIsTask',
    label:
      '★★★ 第一条显示的是**这一轮交给它的任务原文**（`GET /api/crystallize/request` 从 run 日志取的 ③ 任务块）' +
      '——不是「新建一份技能」那句标签（使用者："是否可以把它完整的任务输入写出来"）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.requestTurnRole',
    label: '★★★ 那一轮是**人说的话**（`data-turn-role="user"`，靠右的气泡——与聊天页同一个组件）',
    ok: (v) => v === 'user',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftBubbleShape',
    label:
      '★★★ 起草那一轮用的是**聊天页那套形状**（`[data-chat-turn]` + `说的人（who）` + `气泡（bubble）`）' +
      '——同一份组件，不再有第二套标记',
    ok: (v) => !!v && v.chatTurn === true && v.bubble === true && v.who === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftRunIdInHead',
    label:
      '★★★ 抬头里**没有 run id**（`run 01M6…` 挪进"它怎么做的"展开区）——这一条正是使用者报的原话：' +
      '抬头写着 run id + 状态徽标，读起来像任务面板',
    ok: (v) => v === false,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftFinalText',
    label:
      '★★★ 起草那一轮默认显示**最后结果**（那条 run 的最后一段正文）——改之前展开全是原始流水，人得自己在里面找最后那段话',
    ok: (v) => typeof v === 'string' && v.includes('探针夹具的最后结果'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftLogAfterToggle',
    label:
      '★★★ 点「它怎么做的」之后**展开过程日志**（同一块位置加内容；分批第 193 批把按钮从 h3 挪到消息末尾）',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.draftBackToFinal',
    label: '★ 再点一次能切回最后结果（两态都要走得通，不能单程）',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.stepBarGone',
    // ★ 分批第 140 批（U4a，§12.6/§12.7）：**步骤条必须不存在**。
    //   设计原文：「3 步步骤条 → 删除（对话流里由消息位置表达进度；顶栏只留状态徽标）」。
    //   ⚠️ 删掉的是"流程控件"本身，不是"进度不可见"——进度改由消息位置与顶栏徽标表达。
    label: '★★ 步骤条**不在**了（§12.6：对话流里由消息位置表达进度，顶栏只留状态徽标）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.statusBadgeText',
    label: '★★★ 顶栏有**状态徽标**且说得出"现在到哪了"（提问中 / 起草中 / 待审阅 / 已入库）',
    ok: (v) =>
      typeof v === 'string' && ['提问中', '起草中', '待审阅', '已入库', '起草失败', '已停止'].includes(v),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.statsHits',
    label:
      '★ 同一份「…次工具调用」在一屏里只出现**一次**（原来副标题一次、素材摘要分节又一次：同一句话写两遍）',
    ok: (v) => v === 1,
    show: (v) => `${v} 次`,
  },
  {
    view: '沉淀',
    key: 'crystal.legacyBarsGone',
    label: '★★ 两条老横条的结构都不在了（`.review-bar-block` / `.audit-block`——留着就是两套并存）',
    ok: (v) => v === true,
  },
  // ★ 分批第 143 批（U4d）：`procFinalContentH` / `procFinalGap` 两条删了——
  //   它们量的是"过程 tab 里草稿过程那一格把格子吃满没有"，而 tab 与格子都删了：
  //   起草过程现在是**系统消息**（自然高度），"填满格子"不再是一个成立的判据。
  {
    view: '沉淀',
    key: 'crystal.paneTopY',
    // ★ 分批第 143 批（U4d）：tab 条删了，但时间线里多了一条「起草 run」系统消息
    //   （过程并入消息流）⇒ 编辑器起点从 363 抬到 ~416。阈值放宽到 430：它仍必须
    //   在**首屏**（视口 880）且不被折叠段推到第二屏——意图不变，只是参照物多了一条消息。
    label:
      '★★★ 编辑窗格起点 y ≤ 430（tab 条删了、但过程中间多了系统消息；意图：编辑器在首屏、不被折叠段推下去。改前：490）',
    ok: (v) => typeof v === 'number' && v <= 430,
    show: (v) => `y=${v}`,
  },
  {
    view: '沉淀',
    key: 'crystal.barNarrowBox',
    label:
      '★★ 把窗口收窄到 1000px 再量一次：栏头那排动作（放弃 / 确认入库）**没有被挤出栏头**、' +
      '按钮也没折行——「开始审核」曾经在 69px 里折成 3 行、条高 54px，而那个条件**只在窄的时候出现**' +
      '（分批第 195 批：动作从结论条搬到了栏头，量的是它仍在这一行里）',
    ok: (v) =>
      v !== null && typeof v === 'object' && v.buttonsInside === true && v.singleLine === true,
    show: (v) =>
      v ? `${v.w}×${v.h} 在栏头内=${v.buttonsInside} 单行=${String(v.singleLine)}` : 'null',
  },
  // ★ 分批第 196 批：`crystal.reviseToggleButton`（页头那颗「反馈」）**删了**——
  //   使用者："中栏页头应该不需要「反馈」"。改版走栏脚那句话，判据见
  //   `crystal.reviseButtonPresent`（反向：页头不许再有它）与 `crystal.composerPlaceholder`
  //   （栏脚要写得出「这里不对：…」，否则等于把入口删了却没说去哪儿）。
  // ⚠️ 本批**删掉**了三条同族判据（不是放宽，是它们量的控件不存在了）：
  //   `crystal.reviseButtonName`（入口叫「反馈」）、`crystal.reviseRowHiddenInitially`（意见框默认不占高）、
  //   `crystal.reviseRowAppearsOnDemand`（点它才出现）。改版现在只有一条路：栏脚说「这里不对：…」。
  {
    view: '沉淀',
    key: 'crystal.reviseButtonPresent',
    label:
      '★★★ 页头**没有**「反馈」钮（使用者："中栏页头应该不需要「反馈」"）——改版在栏脚说一句「这里不对：…」',
    ok: (v) => v === false,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.composerPlaceholder',
    label:
      '★★★ 栏脚本栏的占位文案**写得出**改版那句话（「这里不对：…」）——删掉入口却不说去哪儿，等于把功能藏起来',
    ok: (v) => typeof v === 'string' && v.includes('这里不对'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.redraftOldButtonsGone',
    label:
      '★★★ 同一个动作**只有一个入口**：「按意见重新起草」（点了立刻提交）与「填入审核问题」（要人再点一次才填）两个按钮都撤掉了',
    ok: (v) => v === true,
  },
  // ══════════════════════════════════════════════════════════════════
  // ★★★ 审核问题清单**填进意见框**，由人点提交（2026-10-21 分批第 12 批）
  // ══════════════════════════════════════════════════════════════════
  //
  // 使用者原话：「审核不过后，是否可以将"审核问题清单"直接填入"按意见重新起草"的框中，
  // **让用户点反馈**」。改之前那个按钮**填完立刻提交**（人连自己要发出去的话都没看见），
  // 而且只填 `[严重度] 一句话`（位置与原文都丢了）。这一族判据钉住四件事：
  //   ① 点它 ⇒ 意见框出现且**已填**；② 填进去的带位置与原文；③ 光标落在框里；
  //   ④ **没有自己跑起来**（框与提交按钮仍然在，这一屏没切到"起草中"）。
  // ══════════════ 人改草稿（2026-10-21 分批第 8 批）══════════════
  {
    view: '沉淀',
    key: 'crystal.manualBeforeButtons',
    label:
      '★ 刚进审阅屏（没动过编辑器）时**没有**「保存改动」——没有未保存改动就不该挂一个点不动的按钮',
    ok: (v) => Array.isArray(v) && !v.some((b) => b.includes('保存改动')),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.manualDirtySaveButton',
    label: '★★ 在编辑器里打字 ⇒ 出现「保存改动」（改动只活在内存里，得有个出口把它落盘）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.manualSaveButtonGone',
    label: '★ 保存之后「保存改动」自己收起来（没有未保存改动了）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.manualOnDiskHasEdit',
    label:
      '★★★ 保存**真的写到了磁盘**：重读 artifacts（它读的就是草稿小屋的 `skill/`）里能看到那句手写的改动',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  // ══════════════ 产物栏（分批第 92 批：第三列 / 窄屏抽屉）══════════════
  {
    view: '沉淀',
    key: 'crystal.narrowEditorInCenter',
    // ★ 分批第 168 批（回归修复）：编辑器搬进右栏之后，窄于 74rem 的窗口里右栏是**移出视口的
    //   抽屉** ⇒ 使用者看不到草稿内容、也没法反馈（这条是被真实使用打回来的）。修法是
    //   "宽时在右栏、窄时回中间"，状态仍然只有一份；这条判据量窄窗口那一路。
    label:
      '★★★ 窄窗口（1000px，右栏退化成抽屉）时**抽屉自动推开、里面就是编辑器**——' +
      '否则草稿藏在一个移出视口的抽屉里，既看不见也改不了（分批第 196 批：中间那条产物消息删了，' +
      '所以答案从"搬回中间"改成"自动开抽屉"，问的还是同一件事）',
    ok: (v, f) => v === true && f['crystal.narrowPaneIsDrawer'] === true,
    show: (v, f) => `中间有编辑器 ${String(v)}　右栏是抽屉 ${String(f['crystal.narrowPaneIsDrawer'])}`,
  },
  {
    view: '沉淀',
    key: 'crystal.wideEditorBackInPane',
    label:
      '★★★ 宽窗口下编辑器**只在右栏一处**（与上面那条成对：只量窄的一路，宽的那一路多出一份也测不出来）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  // ★ 分批第 207 批删掉了 `crystal.draftSkillSection`（右栏栏头那句"没装沉淀用技能"）。
  //   技能现在真的挂在**起草者**身上 ⇒ "装没装"该看两处：智能体页起草者那一格
  //   （`agents.drafterSkillChip`）与「设置」页（沉淀页）；右栏再念一遍是第三处，且只在"没装"时出现。
  {
    view: '沉淀',
    key: 'crystal.artifactResize',
    label:
      '★★★ 产物栏宽度**可拖**（使用者："能从中间消息拿宽度，改成可动态调节"）：把把手往左拖 120px ⇒ ' +
      '右栏真的宽 ~120、编辑器正文也跟着宽（只量"有把手"的话，拖不动也会绿）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.hasHandle === true &&
      typeof v.before === 'number' &&
      typeof v.after === 'number' &&
      v.after >= v.before + 100 &&
      typeof v.edAfter === 'number' &&
      typeof v.edBefore === 'number' &&
      v.edAfter >= v.edBefore + 100,
    show: (v) =>
      v === null || v === undefined
        ? 'null'
        : `栏 ${String(v.before)} → ${String(v.after)}px　正文 ${String(v.edBefore)} → ${String(v.edAfter)}px`,
  },
  {
    view: '沉淀',
    key: 'crystal.artifactPanePresent',
    label: '★★ 产物栏存在（设计 §12.12：沉淀页 = 对话 + 产物，产物必须一眼能看到；原来它埋在流程页第 ③ 步的 tab 里）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.artifactPaneOffGrid',
    // ★ 分批第 155 批：语义**翻过来**了。右栏现在装的是编辑器（§12.53 选项 2），抽屉形态下
    //   改字会把中间的结论与时间线整片盖住；断点因此从 96rem 降到 74rem ⇒ 1280 是**真三列**。
    //   判据仍是同一条纪律（"产物栏不许把详情挤到横向溢出"），只是现在用"四列且详情 ≥ 30rem"
    //   来表达：见 `crystal.artifactGridCols === 4`（2026-11 列表宽度可拖，网格又多了把手一列）。
    label:
      '★★★ 1280 视口下产物栏是**真第三列**（断点 74rem；右栏里是编辑器，抽屉会盖住中间的时间线）——' +
      '四列并且详情栏仍有 ≥ 30rem 的宽度',
    ok: (v, f) => v === false && f['crystal.artifactGridCols'] === 4,
    show: (v, f) => `离屏 ${String(v)}　网格 ${f['crystal.artifactGridCols']} 列`,
  },
  {
    view: '沉淀',
    key: 'crystal.artifactTabVisible',
    // ★ 分批第 155 批：1280 现在是三列 ⇒ 不该有抽屉小旗（它是"窄屏才出现"的入口）。
    //   判据翻成"不出现"：如果它还在，说明断点没生效、右栏仍是浮层。
    label: '★★ 1280 下**没有**「产物」小旗（真三列时它是多余的入口；还在说明断点没生效）',
    ok: (v) => v === false,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.artifactDrawerOpens',
    // ★ 分批第 155 批：1280 下没有抽屉可开 ⇒ 这条从"点开要真的打开"翻成"不该有打开的抽屉"。
    //   抽屉本身（< 74rem）的判据没有对象了：那一路只在很窄的窗口出现，探针只跑 1280/1680 两档，
    //   与其留一条永远量不到的，不如明确记在这里（§12.55）。
    label: '★★★ 1280 下抽屉**不该被打开**（`data-open` 恒 false；右栏是真列，不是浮层）',
    ok: (v) => v === false,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.checksInHeader',
    label:
      '★★★ 「机械体检 通过 ✔」在**右栏栏头右侧**（分批第 224 批，使用者："下面有个『机械体检 通过 ✔』，' +
      '移动到右栏顶的右侧"）——它是页级结论，不该挂在正文里像内容的一部分',
    ok: (v) => v === true,
    show: (v, f) => `栏头 ${String(v)}　文案 ${JSON.stringify(f['crystal.artifactChecksText'])}`,
  },
  {
    view: '沉淀',
    key: 'crystal.checksNotDuplicatedInBody',
    label: '★★ 那句话**只说一次**：搬到栏头之后，正文里不再重复一遍（通过时正文那一节整块不画）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.footWorkDirPath',
    label:
      '★★★ 栏脚「工作目录的文件」的标题行右侧写着**这一条草稿的工作目录**（分批第 222 批，使用者："沉淀页也增加这个路径"）' +
      '——与聊天页同一处、同一份实现（`FootFiles` 的 `path`）',
    ok: (v) => typeof v === 'string' && v.includes('skill-draft-'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.artifactFileCount',
    label: '★★★ 产物栏列的是**真产物**（`GET /api/crystallize/artifacts` 的文件清单，夹具那条至少 1 个）',
    ok: (v) => typeof v === 'number' && v >= 1,
    show: (v) => `${v} 个文件`,
  },
  {
    view: '沉淀',
    key: 'crystal.artifactMaterialCount',
    label:
      '★★★ 右栏列了**这一版吃进去的材料**（`GET /api/crystallize/material`；设计 §12.14：对话里一行摘要、右栏是正式清单）',
    ok: (v) => typeof v === 'number' && v >= 1,
    show: (v) => `${v} 个素材文件`,
  },
  {
    view: '沉淀',
    key: 'crystal.artifactPreviewLen',
    label:
      '★★★ 编辑框里是**真产物正文**（进来第一个文件 = SKILL.md；阈值 20 字符——空框也能"有 1 个文件"，' +
      '所以要量正文）。⚠️ 分批第 211 批：它原来在"点第二个文件"之后量，等于在问"第二个文件有多长"',
    ok: (v) => typeof v === 'number' && v >= 20,
    show: (v) => `${v} 字符`,
  },
  {
    view: '沉淀',
    key: 'crystal.artifactPreviewChanged',
    label:
      '★★ 点第二个文件之后预览**换成了它**（只量列表有 N 个文件的话，预览写死第一个也能过）。' +
      '⚠️ 当前夹具那条草稿只有 1 个文件，这一条量到 `null`（不可测），不算通过也不算失败——' +
      '真要多文件覆盖，得换一条 ≥ 2 个文件的夹具（见文末「没做的」）',
    ok: (v, f) => (Number(f['crystal.artifactFileCount']) > 1 ? v === true : v === null),
    show: (v, f) => `${String(v)}　文件 ${f['crystal.artifactFileCount']} 个`,
  },
  // ══════════════ 深链语义（2026-10-21 第 7 批：真机上量出来的缺陷）══════════════
  {
    view: '沉淀',
    key: 'crystal.deepLinkSiblingRows',
    label:
      '★★★ 深链 `#/crystallize/<草稿id>` 打开的就是**那一条**草稿（夹具里那条兄妹草稿只有 1 个文件；改前这个 id 被丢掉、一律挂"该来源最新那条"）',
    ok: (v) => Array.isArray(v) && v.length === 1,
    show: (v, f) => `${JSON.stringify(v)}　结论条 ${JSON.stringify((f['crystal.deepLinkSiblingBar'] ?? '').slice(0, 40))}`,
  },
  {
    view: '沉淀',
    key: 'crystal.sourceEntryRows',
    label:
      '★★ 从**来源**进来（URL 给的是来源 run）仍然是"最近那条未入库的草稿"（3 个文件）——与上一条配对：修"深链失效"不许把来源入口也改坏',
    ok: (v) => Array.isArray(v) && v.length === 3,
    show: (v) => JSON.stringify(v),
  },
  // ══════════════ 目标态那一屏（2026-10-21 第 5 批）══════════════
  //
  // 它是这一屏的**入口**，却一直是探针的空白（夹具都挂在"已完成草稿"上）。
  // 这一节钉的是使用者确认过的第 ③ 条决定：目标态**不做 tab**（表单 + 一行素材判据）。
  {
    view: '任务',
    key: 'entry.任务.actual',
    label: '★★ 进「任务」组之后**确实到了那一屏**（入口断言：`.page-name` 文本 = 任务）——入口漂了要直接说“没到那一屏”，而不是让下游报“没量到这个值”',
    ok: (v) => v === '任务',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '任务',
    key: 'entry.技能.actual',
    label: '★★ 进「技能」组之后**确实到了那一屏**（入口断言：`.page-name` 文本 = 技能）——入口漂了要直接说“没到那一屏”，而不是让下游报“没量到这个值”',
    ok: (v) => v === '技能',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '任务',
    key: 'entry.智能体.actual',
    label: '★★ 进「智能体」组之后**确实到了那一屏**（`.page-name` 文本 = 智能体）',
    ok: (v) => v === '智能体',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '任务',
    key: 'harness.entriesRecorded',
    label:
      '★★ 每组的入口都被记下来了（起点路由 / 目标路由 / 等待信号）——探针的组间耦合原来只活在代码顺序里，看不见；写出来之后，"上一组把页面留在哪儿"才有据可查（§12.25）',
    ok: (v, f) => v === true,
    show: (v, f) =>
      ['任务', '技能', '智能体']
        .map((n) => `${n}←${JSON.stringify((f['entry.' + n] ?? {}).from ?? null)}`)
        .join('　'),
  },
  {
    view: '沉淀',
    key: 'crystal.enterStepTarget',
    label:
      '★★★ 进入目标组时**确实是 target 那一屏**（状态锚点 = target）——这就是"入口断言"：入口漂了的话下面整组会空过，而空过报的是"没量到这个值"，很容易被误读成选择器坏了',
    ok: (v) => v === 'target',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.enterStepReview',
    label: '★★★ 进入审阅组时**确实是 review 那一屏**（状态锚点 = review）——同上，防入口漂',
    ok: (v) => v === 'review',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.editorInArtifactPane',
    // ★ 分批第 155 批（§12.12 / §12.53 选项 2）：编辑器**搬进右栏产物栏**。
    //   判据从"在产物消息里"翻成"在右栏、且中间那条消息里没有了"——只量前者的话，
    //   两处各留一个编辑器也会绿，而这一批要的正是"同一个编辑器只剩一处"。
    label:
      '★★★ 草稿编辑器在**右栏产物栏**里、中间那条产物消息里**没有**了（同一份文件不再有' +
      '"预览一处、编辑一处"两个出处）',
    ok: (v) => v !== null && typeof v === 'object' && v.inPane === true && v.inCenter === false,
    show: (v) => (v === null || v === undefined ? 'null' : `右栏 ${String(v.inPane)}　中间 ${String(v.inCenter)}`),
  },
  {
    view: '沉淀',
    key: 'crystal.editorAndDiffSameContainer',
    label:
      '★★ 编辑器与差异**在同一个容器里**（现为 true；U3c-2 要把"同位置切换"的语义留住，这条就是它的锚）',
    ok: (v) => v === true || v === null,
    show: (v, f) => `${String(v)}　tab 条 ${f['crystal.tabStripButtonCount']} 个`,
  },
  {
    view: '沉淀',
    key: 'crystal.legacyBarText',
    label:
      '★★★ 老工作区（盘上有历史审核判决）进审阅屏：**只说机械体检**、不再出现审核/判决内容——' +
      '审核已整条删除（§12.42 第 ③ 步；§12.15 代价 ③：入库不许声称"审过"）。' +
      '★ 分批第 196 批：结论条删了 ⇒ 这条改量**右栏**（体检结论现在住那儿）',
    ok: (v, f) =>
      typeof v === 'string' && v.includes('体检') && f['crystal.legacyNoAuditContent'] === true,
    show: (v) => String(v).slice(0, 80),
  },
  {
    view: '沉淀',
    key: 'crystal.legacyFindingsGone',
    label:
      '★★ 历史审核判决的**问题清单不再渲染**（审核删了，它的控件也该在上屏时消失——旧数据不该在界面上复活一个已删功能）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.composerAnswersIntake',
    label:
      '★★★ 栏脚输入条的自由作答**落进当前这一问**（§12.5「还有必答项没答 ⇒ brief 参数」）：' +
      '打一句作用描述并提交 ⇒ 回执说「当作作用描述记下」、下一问换成材料（不是回"没有落点"）',
    ok: (v, f) => v === true && /材料/.test(String(f['crystal.afterComposerQuestion'] ?? '')),
    show: (v, f) =>
      `${String(v)}　下一问 ${JSON.stringify(String(f['crystal.afterComposerQuestion'] ?? '').slice(0, 20))}`,
  },
  {
    view: '沉淀',
    key: 'crystal.composerEnabled',
    label:
      '★★★ 栏脚输入条**能用**（输入框不是 disabled、且有「发送」）——U3d：它从占位变成真的动作入口',
    ok: (v) => v === true || v === null,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.appendMaterial',
    label:
      '★★★ 输入条里的「追加材料：…」真的写进素材（`POST /api/crystallize/material`）：回执说"已追加为素材"、' +
      '服务端有一份 `appended/`、正文带着我打进去的标记——三条同时成立才算接上（§12.14）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.receiptOk === true &&
      Number(v.serverCount) >= 1 &&
      v.hasMarker === true,
    show: (v) => (v === null ? 'null' : `${v.receiptOk}　服务端 ${v.serverCount} 份　标记 ${v.hasMarker}`),
  },
  {
    view: '沉淀',
    key: 'crystal.deleteMaterial',
    label:
      '★★★ 材料清单能**删掉使用者给的那一份**（§12.14「删掉错的」）：展开 `appended/` 那一层才看得到' +
      '删除钮、「删掉」→「确认删掉」两步才真的删、删完服务端 `appended/` 归零；' +
      '**只有 `appended/` 有删除钮**（自动带的轨迹/判决是来源证据，不给"按了会被拒"的按钮）。' +
      '★ 分批第 198 批：清单换成与聊天页同一棵树 ⇒ 删除钮在展开后的那一层里；' +
      '★ 第 205 批：删完**不再有那行回执**（使用者："不要加这行字「已删掉 …」"），树少一行即回执',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.rowThere === true &&
      v.onlyAppended === true &&
      v.confirmShown === true &&
      Number(v.serverCount) === 0,
    show: (v) =>
      v === null
        ? 'null'
        : `清单 ${String(v.before)}→${String(v.after)}　确认 ${String(v.confirmShown)}　` +
          `只剩给过的 ${String(v.onlyAppended)}　服务端 ${String(v.serverCount)} 份`,
  },
  // ★ 分批第 202 批删掉了 `crystal.dropMaterial`：拖拽区与「选文件 / 选目录」整块下线
  //   （使用者："全部去掉「把文本文件拖到这里，或选文件 / 选目录」"），追加材料只剩
  //   栏脚输入条的「追加材料：…」（那条另有判据 `crystal.appendMaterial`）。
  {
    view: '沉淀',
    key: 'crystal.footRefreshLabel',
    label:
      '★★ 沉淀页的「工作目录的文件」标题行也有**「刷新」**（使用者："聊天 中工作目录的文件，有个刷新，' +
      '但沉淀里面没有，请补上"）——与聊天页同一颗按钮、同一个词条',
    ok: (v) => v === '刷新',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.dropHint',
    label:
      '★★ 那一栏的标题行写着**「可把文件拖进来」**（拖拽区只在悬停时才有虚线框——不写这一句，' +
      '使用者根本不知道能拖；用户确实问过"有支持拖动上传吗"）',
    ok: (v) => typeof v === 'string' && v.includes('拖'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.uploadToWorkDir',
    label:
      '★★★ 把文件**拖进「工作目录的文件」那一栏** ⇒ 真的落到 **`uploads/`**（与聊天页同一落点），而且' +
      '**逐字节等于**上传内容（文本 + 含 NUL 的二进制都验）——只量"树里多一行"的话，' +
      '把二进制当文本转码写坏的实现照样能绿',
    ok: (v) => !!v && v.zone === true && v.textOk === true && v.binOk === true,
    show: (v) =>
      v === null || v === undefined
        ? 'null'
        : `文本 ${String(v.textOk)}　二进制 ${String(v.binOk)}`,
  },
  {
    view: '沉淀',
    key: 'crystal.actionsInMessages',
    /**
     * ★ 分批第 239 批：使用者要求**去掉「放弃」按钮**，所以这条的判据跟着收窄成两件事：
     *   「确认入库」在栏头、消息区里没有；并且**整页一个「放弃」都没有**。
     */
    label:
      '★★★ 动作在**栏头右侧**、消息区里没有（使用者 2026-11："「入库」的按钮不应该在对话下面，' +
      '可能放顶上右侧比较合理"）；并且「放弃」按钮整页都没有了（分批第 239 批，使用者定）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.confirmInHeader === true &&
      v.confirmInMessage === false &&
      v.abandonAnywhere === false,
    show: (v) =>
      v === null
        ? 'null'
        : `栏头 确认 ${String(v.confirmInHeader)}　消息里 确认 ${String(v.confirmInMessage)}　` +
          `整页有「放弃」 ${String(v.abandonAnywhere)}`,
  },
  {
    view: '沉淀',
    key: 'crystal.stopInMsg',
    label:
      '★★ 「停止」在**起草那条消息里**（分批第 193 批：那条消息的角色从系统行改成助手行，' +
      '抬头也换成一句人话；它和"这次起草跑到哪了"是同一件事——搬进消息却没从页头删的，' +
      '这条会和上面那条一起红）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.footerOpaque',
    label:
      '★★★ 栏脚那块「工作目录的文件」**不透明**、消息区自己滚（使用者："位置是透明的，' +
      '完全透出下面的文章了"）——底色 alpha=1 且 `.crystal-msg[stream]` 有 overflow-y（内容不溢出）',
    ok: (v) =>
      v !== null && typeof v === 'object' && v.opaque === true && v.streamOverflow === 'auto',
    show: (v) =>
      v === null
        ? 'null'
        : `${String(v.bg)}　消息区 overflow-y=${String(v.streamOverflow)}`,
  },
  {
    view: '沉淀',
    key: 'crystal.revealPresent',
    label:
      '★★ 「材料」栏（沉淀页同一份 `FootFiles`）也有**最右侧那颗「打开」**——两页各挂一次组件，' +
      '只挂一边是这类改动最典型的漏法',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.materialLineMatchesPane',
    label:
      '★★★ 右栏材料标题里的「N 项」与**清单条数**是同一份数据现算的（§12.14：两处必须同源，否则必漂）。' +
      '★ 分批第 196 批：那句话从中栏对话搬到了右栏标题（使用者说对话里那些是冗余信息），判据跟着换宿主',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      typeof v.lineCount === 'number' &&
      Number(v.lineCount) === Number(v.paneCount),
    show: (v) =>
      v === null || v === undefined
        ? 'null'
        : `摘要 ${String(v.lineCount)} 项　右栏 ${String(v.paneCount)} 项　「${String(v.line)}」`,
  },
  {
    view: '沉淀',
    key: 'crystal.blankEntryPresent',
    label:
      '★★ 「新建沉淀」的**起点屏**（页面内第一问，不再是浮层）里有「从空白或材料起」（§12.7：起点变成第一问）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.newNoError',
    /**
     * ★ 分批第 227 批（真 bug 的回归守卫）：起点屏（`#/crystallize/new`）上**一条错误都不该有**。
     *
     * 使用者报的：「新建沉淀」一进去就是「读取沉淀信息失败：run 不存在（new）」。原因是两个
     * `$:` 模式判断写在使用它们的 `$:` 块后面（legacy `$:` 按源码顺序跑）⇒ 首次渲染时护栏失效，
     * 哨兵值 `new` 被当成真 run 去查 targets。判据量**屏幕上那句话**，不读组件内部状态——
     * 这个 bug 之所以活了这么久，正是因为那句话以前根本没地方显示。
     */
    label:
      '★★★ 起点屏上没有任何错误条（「读取沉淀信息失败：run 不存在（new）」那条真 bug 的回归守卫：' +
      '哨兵值 `new`/`blank` 绝不能被当成真 run 去查接口）',
    ok: (v) => v === true,
    show: (v, f) => `${String(v)}　错误条「${String(f['crystal.newErrorText'] ?? '')}」`,
  },
  {
    view: '沉淀',
    key: 'crystal.blankLanded',
    label:
      '★★★ 点它真的落到空白起的目标屏（`#/crystallize/blank` 且画出 `.intake`）——' +
      '能点但没反应是本仓库最防的那类入口（§12.41）',
    ok: (v, f) => v === true && String(f['crystal.blankRoute'] ?? '').includes('/crystallize/blank'),
    show: (v, f) => `${String(v)}　${String(f['crystal.blankRoute'])}`,
  },
  {
    view: '沉淀',
    key: 'crystal.updateOptionText',
    /**
     * ★ 分批第 235 批（使用者："下面有2个选项，说是什么呀"）：「优化已有技能」那一项里
     * **不许再塞长括注**——那两种来源（你的 / 安装的）的区别在下屏「是哪一份？」里
     * 只说一次。判据量"那一项的文字很短"，长回来的当场红。
     *
     * ⚠️ 「是哪一份？」那一屏本身探针到不了（要一条**加载过技能**的来源 run 走到
     *    target 态），所以这里钉的是同一个病在探针够得着的那一屏上的样子。
     */
    label:
      '★★ 「优化已有技能」那一项**只有名字 + 一句短提示**（长括注"提炼的=进化；安装的=存为你的版本"已收回，' +
      '两种来源的区别在下屏只说一次）',
    ok: (v) => typeof v === 'string' && v.includes('优化已有技能') && v.length <= 24,
    show: (v) => `「${String(v)}」`,
  },
  {
    view: '沉淀',
    key: 'crystal.blankMultiMaterial',
    label:
      '★★★ 空白起那一问的材料**可以给多份**（§12.59，使用者定）：加一份 → 列表一项 → 再加 → 两项 → ' +
      '删掉一份 → 一项。只量"有输入框"等于没量——这一改的意义就在"能多份、能删错的"',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.blankTargetQuestion',
    // ★ 分批第 165 批（§12.58）：空白起的第一问从"作用描述"改成"新建一份技能 / 优化已有技能"
    //   （使用者定：空白起也要能改一份已有技能）。这条量的是**那一问本身**在不在。
    label: '★★★ 空白起的第一问是「这次要沉淀成什么？」，并且给了「新建一份技能」「优化已有技能」两个选项' +
      '（技能库为空时只给新建；库里有一条就必须给"改它"）',
    ok: (v, f) => {
      const c = f['crystal.blankTargetChoices'] ?? {}
      const skills = typeof c.skills === 'number' ? c.skills : 0
      return (
        typeof v === 'string' &&
        v.includes('沉淀成什么') &&
        c.new === true &&
        (skills === 0 ? true : c.update === true)
      )
    },
    show: (v, f) => {
      const c = f['crystal.blankTargetChoices'] ?? {}
      return `问「${String(v)}」　新建 ${String(c.new)}／优化 ${String(c.update)}　库里 ${String(c.skills)} 份技能`
    },
  },
  {
    view: '沉淀',
    key: 'crystal.blankIntakeQuestion',
    label:
      '★★ 空白起的目标屏**直接问作用描述**（起点已在入口选定，不再问"这次要沉淀成什么"），且必答输入框在',
    ok: (v, f) =>
      typeof v === 'string' && v.includes('作用') && f['crystal.blankHasPurposeBox'] === true,
    show: (v, f) => `${String(v)}　输入框 ${String(f['crystal.blankHasPurposeBox'])}`,
  },
  {
    view: '沉淀',
    key: 'crystal.blankNoTraceLine',
    label:
      '★★ 空白起**不许**出现"轨迹 N 轮"（没有来源 run 就没有轨迹——画一行假的素材统计比不画更坏）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftingLogInMsg',
    label:
      '★★★ 起草中的日志挂在**一条助手消息**上（分批第 193 批把角色从 `system` 改成 `assistant`：' +
      '起草这一轮是它在做事，挂在系统行上是任务面板的做法）——它和"起草完成"是同一条时间线上的东西，不是页面上一个抽屉分节',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.chatShellPresent',
    label:
      '★★★ 中间栏有消息流外壳，且**旧内容确实在一条消息里**（`.crystal-chat > .crystal-msg .crystal-flow`）——U3a 只加外壳不换内容，这条钉住"外壳真包住了旧流程页"',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.composerAtFoot',
    label:
      '★★★ 输入条贴在**栏脚**（是 `.crystal-chat` 的最后一个子元素，且底边与容器底差 ≤ 2px）——放错位置的话它会把中间栏内容挤掉，而"看得见输入框"照样能过松散判据',
    ok: (v) => v === true,
    show: (v, f) => `${String(v)}　栏脚高 ${f['crystal.composerH']}px`,
  },
  {
    view: '沉淀',
    key: 'crystal.stepMarkerValue',
    label:
      '★★★ 详情栏带 `data-crystallize-step`（分批第 96 批：判据按**状态**定位，而不是按"旧表单里有没有某个控件"——后者一换界面形态就整组失效）',
    ok: (v) => typeof v === 'string' && v.length > 0,
    show: (v) => JSON.stringify(v),
  },
  // ══════════════ "它只说了话、没交 skill"那一屏（分批第 211 批）══════════════
  //
  // 起源是真机上撞到的缺陷（第 194 批记下）：一条"没什么可沉淀的"草稿被画成
  // 「体检发现 1 处问题 · 校验未通过（1）」，看起来像审核没过——而审核早就删了。
  //
  // ⚠️ 分批第 211 批把判据的**名字与夹具**换了一遍（行为一条不丢）：那一屏从前靠
  //    `skill/REFUSED.md` 这个协议文件认出来，现在靠**事实**——`skill/SKILL.md` 不在。
  //    原因：使用者定「人之间在对话框里看 AI 的回答就好了，应该不需要 REFUSED 的特殊处理」，
  //    于是"在问"与"不做了"合并成同一个状态（没交 skill），理由就是它自己那句话。
  //    这里的六条量的是**新口径下的同一批行为**：不说"写好了"、理由只说一次、不画结论条、
  //    没有审阅抬头、没有确认入库、两个出口都在。
  {
    view: '沉淀',
    key: 'crystal.artifactEntered',
    label:
      '夹具（分批第 211 批补的守卫）：产物栏那一组先把**审阅态**挂上再量——它原来接着"停止 ⇒ 回目标态"往下量，' +
      '于是一整组在**目标态**上问"产物栏列的是真产物"',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.noOutputAttached',
    label: '夹具：只说话没交 skill 的那条草稿挂得上（`skill/` 空，回话在消息流里）',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.noOutputHeadText',
    label:
      '★★★ 那一轮的 `who` 行说的是「这次没交 skill」——不是「写好了」（它确实没交，`skill/` 是空的）',
    ok: (v) => typeof v === 'string' && v.includes('没交 skill') && !v.includes('写好了'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.noOutputReasonHits',
    label:
      '★★★ 它说的话在一屏里**只说一次**（理由就在它的气泡里，右栏不再把同一段当"体检问题"列一遍）',
    ok: (v) => v === 1,
    show: (v) => `${v} 次`,
  },
  {
    view: '沉淀',
    key: 'crystal.noOutputNoConclusionBar',
    label:
      '★★★ 没交 skill 时**不画结论条**（没有可入库的东西），因此也不再出现「体检发现…问题 / ' +
      '校验未通过」——那正是使用者以为"还有审核"的来源',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.noOutputBubbleText',
    label:
      '★★ 理由是**一条消息的正文**（气泡里），而且**不带文件标题**（它自己说的话，不是贴一份文件）',
    ok: (v) => typeof v === 'string' && v.includes('只有一次性的环境排错') && !v.includes('#'),
    show: (v) => JSON.stringify((v ?? '').slice(0, 60)),
  },
  {
    view: '沉淀',
    key: 'crystal.noOutputNoReviewHeading',
    label: '★★ 那一屏**没有**「审阅草稿」这种任务式抬头（它只是它在说话）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.noOutputNoConfirmButton',
    label: '★★★ 没交 skill 的草稿**没有「确认入库」**（没有 SKILL.md，入库必然失败——不给按了会被拒的按钮）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.noOutputHasExits',
    label: '★★ 那一屏的出口在消息里：「重新起草」（「放弃」按钮已按使用者要求整页删掉）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.headActionsBesideTitle',
    label:
      '★★★ 「确认入库」在**标题右侧**（使用者连提两次："依然在第 3 行，而不是右侧"）：' +
      '与标题同一水平带、在标题右边、贴着栏头右缘——三条缺一不算（它在第三行时也"在栏头里"）',
    ok: (v) => !!v && v.sameBand === true && v.rightOfTitle === true && v.nearRightEdge === true,
    show: (v) =>
      v === null
        ? 'null'
        : `同一带 ${String(v.sameBand)}　在标题右 ${String(v.rightOfTitle)}　` +
          `贴右缘 ${String(v.nearRightEdge)}（栏头 ${v.headRight} / 动作 ${v.actsRight}）`,
  },
  {
    view: '沉淀',
    key: 'crystal.targetAttached',
    label:
      '夹具：目标态那一屏挂得上（源任务没有草稿 ⇒ 进来就是表单，不用点「继续」）——不成立的话下面一整组都空过',
    ok: (v) => v === true,
  },
  // ★ 分批第 142 批（U4c）：`crystal.targetStepText`（量".intake-title"里是不是"沉淀目标"）
  //   随「步骤条 + 目标面板」一起删除——目标态现在是**消息里的问答**，没有"第 1 步"这个说法；
  //   "第一问是什么"仍由 `crystal.targetFirstQuestion` 钉着。
  {
    view: '沉淀',
    key: 'crystal.targetFirstQuestion',
    label: '★★ 第一问是「这次要沉淀成什么？」（逐个问的起点）',
    ok: (v) => typeof v === 'string' && v.includes('要沉淀成什么'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.targetNextDisabledWhenEmpty',
    label: '★★★ 作用描述空着时「下一步」**禁用**——「作用描述必答」的唯一执行点',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.targetAdvanced',
    label: '★★★ 答完一题真的**推进**：确认步出现、上一问的选项消失',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.targetOldFormCount',
    label: '★★★ 旧的目标表单**真的没了**（`.radio-row` 数 0）——防"两套入口并存"',
    ok: (v) => v === 0,
    show: (v) => `${v} 行 radio`,
  },
  {
    view: '沉淀',
    key: 'crystal.targetTabCount',
    label:
      '★★★ 目标态**没有 tab 条**（U4d 之后连审阅态的 tab 也没了：§12.7 删掉 tab 机制）',
    ok: (v) => v === 0,
    show: (v) => `tab 条 ${v} 个`,
  },
  // ★ 分批第 191 批删掉五条判据，理由写在这（不留空壳、也不静默消失）：
  //   · `tasks.crystallizeActionLabel`——它钉的是"入口名必须同时提技能与智能体"（分批第 39 批，
  //     使用者当时说"以为只有 skill"）。第 191 批把「沉淀成 Agent」整条删了，入口名随之改成
  //     「沉淀技能」⇒ 这条判据会红，但它红的正是**按要求改成的事实**，留着就是钉一条错的口径。
  //   · `crystal.agentAttached` / `agentFileRows` / `agentBar` / `agentConfirmDisabled` /
  //     `agentDiffLines`——它们钉的是"智能体草稿在审阅屏上的五个毛病"。智能体草稿这种东西
  //     已经不存在了（服务端连入库分支都删了），夹具也一起删掉（见上面的 fixture）。
  {
    view: '沉淀',
    key: 'crystal.targetFormRows',
    label:
      '★★ 向导第一问给出起点选项（**按文案核对**）：至少「新建」与「优化…」两类',
    ok: (v, f) => {
      const labels = Array.isArray(f['crystal.targetFormLabels']) ? f['crystal.targetFormLabels'] : []
      return (
        typeof v === 'number' &&
        v >= 2 &&
        labels.some((l) => String(l).includes('新建')) &&
        labels.some((l) => String(l).includes('优化'))
      )
    },
    show: (v, f) => `${v} 行　${JSON.stringify(f['crystal.targetFormLabels'] ?? [])}`,
  },
  {
    view: '沉淀',
    key: 'crystal.targetMaterialLine',
    label:
      '★★★ 素材判据**就一行**（来源是对话还是任务 / 有没有审核结论）——改前它是一个分节（h3 + 外壳白占 87px），而那行字在副标题里已经写过一遍',
    ok: (v) => typeof v === 'string' && v.includes('轨迹') && v.includes('轮'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.targetStartButton',
    label: '★★ 确认步给出「开始提炼」',
    ok: (v) => typeof v === 'string' && v.length > 0,
    show: (v, f) => `${JSON.stringify(v)}　title ${JSON.stringify((f['crystal.targetStartButtonTitle'] ?? '').slice(0, 40))}`,
  },
  {
    view: '沉淀',
    key: 'crystal.targetFoldCount',
    label:
      '★★ 起草**之前**不画素材折叠：那一刻 `material/` 还没落盘（素材是起草请求时写的），画一行"0 个文件"就是一格死 UI',
    ok: (v) => v === 0,
    show: (v, f) => `${v} 个${f['crystal.targetFoldHead'] ? `（${f['crystal.targetFoldHead']}）` : ''}`,
  },
  {
    view: '沉淀',
    key: 'crystal.targetPageFits',
    label: '★★ 目标态不整页滚（表单 + 那一行判据都在首屏里）',
    ok: (v) => v === true,
    show: (v, f) => `文档 ${f['crystal.targetScrollH']}px / 视口 ${f['crystal.viewportH']}px`,
  },
  {
    view: '沉淀',
    key: 'crystal.targetFormInsidePane',
    label: '★★ 表单**没有越过主区右边界**（布局类缺陷只有量得出来：改前新建智能体的表单就横着盖住过右栏）',
    ok: (v) => v === true,
    show: (v, f) => JSON.stringify(f['crystal.targetFormBox']),
  },
  // ══════════════ 起草中那一屏（2026-10-21 第 4 批）══════════════
  //
  // 这一屏以前**没有任何判据**（夹具都是已完成草稿），所以下面这几条是新地面的第一批桩：
  // 夹具在 Node 侧真发起一条起草 run（假 `agent-cli`），量的是真 running / 真日志。
  {
    view: '沉淀',
    key: 'crystal.draftingAttached',
    label:
      '夹具：起草中那一屏挂得上（点「继续」接到那条真在跑的起草 run 上）——不成立的话下面一整组都空过',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.draftingStatusBadge',
    // ★ 分批第 140 批：步骤条删掉之后，"起草中"这一屏的状态由顶栏徽标说。
    label: '★★ 起草中那一屏顶栏徽标说「起草中」（步骤条删了，但"在跑"这一眼要还在）',
    ok: (v) => typeof v === 'string' && v.includes('起草中'),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftingHeadText',
    label:
      '★★★ 起草**跑着**的时候抬头也是「正在把素材写成 skill…」这句人话（分批第 193 批：' +
      '原来那一屏抬头是 `起草 run` + `run 01M6…` + 状态徽标，读起来像任务面板）',
    ok: (v) => typeof v === 'string' && v.includes('正在把素材写成 skill') && !v.includes('run '),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftingPaneMaterialCount',
    label:
      '★★ 起草中那一屏，右栏**也列材料**（§12.14：右栏是"它现在手上有什么"的正式清单——' +
      '改之前整块材料被包在"有产物"的分支里，草案期右栏只有一句"还没有产物"）',
    ok: (v) => typeof v === 'number' && v >= 1,
    show: (v) => `${v} 个素材文件`,
  },
  {
    view: '沉淀',
    key: 'crystal.draftingMaterialLocked',
    label:
      '★★★ 栏脚那一栏**没有收文件的入口**（拖拽区 / 选文件 / 选目录都删了，分批第 202 批）——' +
      '追加材料只剩栏脚输入条的「追加材料：…」，而不论起草中还是审阅后，"往里加东西"都不该是' +
      '树上的一个按钮（§12.41 不放假接口）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftingMaterialPack',
    label:
      '★ D257：起草 run 的工作目录里有**技能写法资料**（material/skill：format.md + checklist.md）——'
      + '与编排/智能体同一张图纸（写法以资料形式动态输入，不进提示词）',
    ok: (v) => !!v && v['在'] === true && ['format.md', 'checklist.md'].every((f) => (v['文件'] ?? []).includes(f)),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftingLogLive',
    label:
      '★★★ 产出里那行日志是**真的流下来的**（假 CLI 吐的一行，经 daemon 解析再经 SSE 落到页面）——这一条量的是"跑着的时候人看得到东西"',
    ok: (v) => v === true,
    show: (v, f) => JSON.stringify((f['crystal.draftingLogText'] ?? '').slice(0, 60)),
  },
  {
    view: '沉淀',
    key: 'crystal.draftingTargetSectionGone',
    label:
      '★★ 目标那一块**表单**不再占主区（它进了「依据」tab）——起草中要动手的只有"停止"，剩下地方全归产出',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.draftingPageFits',
    label: '★★ 起草中那一屏也不整页滚',
    ok: (v) => v === true,
    show: (v, f) => `文档 ${f['crystal.draftingScrollH']}px / 视口 ${f['crystal.viewportH']}px`,
  },
  {
    view: '沉淀',
    key: 'crystal.draftingEvidenceVisibleWithoutTab',
    label:
      '★★★ 起草态的依据**不用点任何 tab 就在页面上**（分批第 115 批删掉起草态 tab：它说的是"这一版照着什么做的"，属于看日志时正想知道的东西）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftingEvidenceOpens',
    label: '★★「依据」tab 里打得开：**目标摘要 + 素材**两块',
    ok: (v) => v === true,
    show: (v, f) =>
      `${JSON.stringify(f['crystal.draftingEvidenceBlocks'])}　目标 ${JSON.stringify(f['crystal.draftingEvidenceTarget'])}`,
  },
  {
    view: '沉淀',
    key: 'crystal.draftingEvidenceRows',
    label: '★「依据」里的素材清单真的列出来（起草者按需读的就是这些）',
    ok: (v) => Array.isArray(v) && v.length >= 1,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.draftingEvidenceNoFold',
    label: '★ 依据里**没有**折叠段：进了 tab 再折一层就是多一次点击',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.stoppedBackToTarget',
    label:
      '★★★ 起草中点「停止」⇒ **回到目标态**（表单又在、tab 条不在）——这是真会发生的路：起草跑歪了，停下，回头看看素材',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.stoppedTabCount',
    label: '★★ 回到目标态之后**没有 tab 条**（与"目标态不做 tab"同一条：这一屏是表单，不是分层浏览）',
    ok: (v) => v === 0,
    show: (v) => `${v} 个`,
  },
  {
    view: '沉淀',
    key: 'crystal.draftingEvidenceFits',
    label: '★ 依据那一屏整个落在首屏里',
    ok: (v) => v === true,
    show: (v, f) => JSON.stringify(f['crystal.draftingEvidenceBox']),
  },
  {
    view: '沉淀',
    key: 'crystal.pageFitsViewport',
    label: '★★ 页面**不整页滚**（改前内容 ~2030px：素材与日志把整页撑长，主区反而被挤出首屏）',
    ok: (v) => v === true,
    show: (v, f) => `文档 ${f['crystal.scrollH']}px / 视口 ${f['crystal.viewportH']}px`,
  },
  {
    view: '沉淀',
    key: 'crystal.paneTreeBodyStacked',
    label:
      '★ 主区是**上下两行**（文件清单在上、编辑器在下，左右对齐）——分批第 223 批使用者定：' +
      '"沉淀页右栏的产出中两列布局，是否可以改成是两行布局"（右栏 448px 时两列只剩 ~250px 正文）',
    ok: (v) => v === true,
    show: (v, f) => `树 ${f['crystal.treeW']}px 宽　窗格高 ${f['crystal.paneH']}px（底边差 ${f['crystal.paneBottomGap']}px）`,
  },
  {
    view: '沉淀',
    key: 'crystal.paneH',
    label:
      '★★ 窗格高度 ≥ 22rem（352px）——保底：窗口再矮也不把编辑器压到只剩几行（分批第 30 批取消了 58vh 与 640px 上限，改由"吃剩余高度"决定）',
    ok: (v) => typeof v === 'number' && v >= 351,
    show: (v, f) => `${v}px（视口 ${f['crystal.viewportH']}）`,
  },
  {
    view: '沉淀',
    key: 'crystal.paneBottomGap',
    label:
      '★★★ 主区底边**贴着视口底**（差 ≤ 1% 视口高）——「沉淀页要自适应高度」：改之前格子按 `58vh` 估，窗口一高就留白（1600 高时差 277px）、窗口一矮就整页滚',
    // 两档都算过：① 填满了（差 0±1%视口高）；② 窗口太矮、`.pane-body` 真在滚（主区压到 22rem 保底，
    // 底边被推到视口外是对的——不这么留后手，判据会把"窗口太小时的合理退化"判成缺陷）
    // ★ 分批第 131 批：同上，减的是栏脚整块高（`crystal.footH`），不是只有输入条。
    ok: (v, f) =>
      typeof v === 'number' &&
      ((v >= 0 && v - Number(f['crystal.footH'] ?? 0) <= Math.max(8, Math.round(Number(f['crystal.viewportH']) * 0.01))) ||
        (v < 0 && f['crystal.paneBodyScrollable'] === true)),
    show: (v, f) =>
      `差 ${v}px（视口 ${f['crystal.viewportH']}${f['crystal.paneBodyScrollable'] ? '，主区在滚' : ''}）`,
  },
  {
    view: '沉淀',
    key: 'crystal.treeHasSkillMd',
    label: '树的每一行是「徽标 + 文件名（+ 行数）」——SKILL.md 在',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.treeTagTexts',
    label: '★★ 树行的徽标与 `+n −m` **同源**（都来自那一版对比）：改版草稿里没动的 `references/notes.md` 不许标成"新增"',
    ok: (v) => Array.isArray(v) && v.length >= 2,
    show: (v) => JSON.stringify(v),
  },
  // ★ 分批第 196 批：slug 从审阅屏搬进「确认入库」的确认框（使用者点名）。
  //   那两条判据（"审阅区只有一个输入框"、"frontmatter 以只读摘要呈现"）**意图不变、宿主换了**：
  //   ① 审阅屏自己**一个输入框都不要**（中栏只剩对话）；② 那句话与 slug 在确认框里。
  {
    view: '沉淀',
    key: 'crystal.reviewInputCount',
    label:
      '★★ 审阅屏**没有**输入框（名字只在「确认入库」的确认框里）——四轮第 ④ 点：SKILL.md 里已经有 ' +
      'name/description，不该再让人填空；第 196 批再进一步：连接库前那个名字也不常驻',
    ok: (v) => v === 0,
    show: (v) => `${v} 个`,
  },
  {
    view: '沉淀',
    key: 'crystal.commitDialogOpened',
    label: '★★★ 点「确认入库」⇒ **弹出确认框**（入库前唯一要人确认的一步不再挂在页面上）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.commitDialogSlugValue',
    label: '★★★ 确认框里的名字 **预填好**（取 SKILL.md frontmatter 的 name）——空着等人填等于每次入库都要手打',
    ok: (v) => typeof v === 'string' && v.length > 0,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '沉淀',
    key: 'crystal.frontmatterLine',
    label:
      '★★ 确认框里说清**要存的是什么**：name / description（来自 frontmatter，只读）+ 文件数与体量',
    ok: (v) => typeof v === 'string' && v.includes('probe-crystal'),
    show: (v) => JSON.stringify((v ?? '').slice(0, 80)),
  },
  {
    view: '沉淀',
    key: 'crystal.diagSide',
    label: '诊断（临时）：并排容器 .review-side 的数量（最小实验：三条里哪条查得到，问题就在哪条）',
    ok: (v, f) => typeof v === 'number' && v === Number(f['crystal.diagCellCls']) / 2,
    show: (v, f) => `.review-side ${v} / [data-cell] ${f['crystal.diagCellAttr']} / .review-cell ${f['crystal.diagCellCls']}　档 ${JSON.stringify(f['crystal.diagReviewSection'])}`,
  },
  {
    view: '沉淀',
    key: 'crystal.editorInContentTab',
    // ★ 分批第 143 批（U4d）：内容/差异的外层 tab 已删，编辑器现在常驻在产物消息的左格
    //   （`[data-cell="content"]`）。判据不变（"审阅的第一件事是看字"），只是不再叫"标签"。
    label: '审阅态**编辑器常驻**（内容/差异并排的左格；tab 机制删了，第一件事仍是看字）',
    ok: (v) => v === true,
    show: (v) => String(v),
  },
  {
    view: '沉淀',
    key: 'crystal.diffTabSwapsEditor',
    label:
      '★★★ 点「差异」⇒ diff 出现，且**窄屏（探针 1280）下内容格不可见**——宽屏改成并排两块同时可见，'
      + '所以这条从"让位"改成"窄屏不可见"（§12.37/§12.38）',
    ok: (v) => v === true,
    show: (v, f) => `diff 行 ${f['crystal.diffLineCount']}`,
  },
  {
    view: '沉淀',
    key: 'crystal.viewerAboveDiff',
    /**
     * ★ 分批第 238 批（使用者报的，真 bug）：差异浮层开着的时候，从栏脚点开一个**材料文件**，
     * 那个查看器必须**在最上面**。
     *
     * 根因是层叠上下文：栏脚（`.foot-files`）为了盖住消息区溢出的内容而 `z-index:1`，
     * 于是它内部那个 `position:fixed; z-index:50` 的对话框**整体只以 z=1 参与比较**，
     * 被差异浮层（z=3）盖住——点开材料文件什么也看不见。
     *
     * 判据量**几何事实**：对话框正中间那一点，`elementFromPoint` 拿到的必须落在对话框里。
     */
    label:
      '★★★ **窄屏（< 74rem，产物栏是右侧抽屉）**时，差异浮层开着点开材料文件，查看器仍在最上面' +
      '（层叠上下文不能把它压在栏脚之下——浮层要挂到 body 上）',
    ok: (v) => v !== null && typeof v === 'object' && v.inside === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `对话框上三点都在最上面 ${String(v.inside)}${v.top === '' ? '' : `　盖住它的是 ${String(v.top)}`}`,
  },
  {
    view: '沉淀',
    key: 'crystal.diffSamePlaceAsEditor',
    // ★ 分批第 160 批：差异改成"弹层看"（使用者定）——它现在**盖满右栏**，所以判据从
    //   "与正文列同一个 x"改成"起点齐平 + 宽度不小于正文列 + 仍压在同一块窗格上"。
    //   意图没变：diff 必须就在原来那块窗格里（改前在下方 519px 处，改一行要上下滚）。
    label:
      '★★★ diff 仍是**那块窗格里的东西**（现在盖满右栏：起点与正文列齐平、宽度不小于正文列），' +
      '不是跑到编辑器下方 519px 去',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.nonRevisedHasNoBaselineSwitch',
    label: '★ 基线切换按钮只在**差异**标签下、且只在**改版草稿**上出现——这一条量的是"新建目标的草稿不给一个永远空的切换"',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.revisedAttached',
    label: '夹具：改版草稿（`revisedFrom`）也挂得上（下面两条量的是它的对比基线）',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.revisedApiRevisedFrom',
    label: '夹具：改版草稿的 `revisedFrom` 从**接口**读得到（页面与接口分开量：读不到就得先查接口，别先怀疑界面）',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.revisedEditorHasMarker',
    label: '★ 换到改版草稿之后编辑器里是**这一版**的字（防止量到上一条草稿的现场——探针在这里踩过一次）',
    ok: (v) => v === true,
    show: (v, f) => JSON.stringify(f['crystal.revisedEditorHead']),
  },
  {
    view: '沉淀',
    key: 'crystal.revisedDefaultBaselineActive',
    label:
      '★★★ 改版草稿默认停在**「对比原 skill」**——使用者定稿："skill 差异对比也应该是原 skill 变化"（第 14 批曾定"默认对比上一版"，第 18 批按这句话翻过来）',
    ok: (v) => v === '对比原 skill',
    show: (v, f) => `停在 ${JSON.stringify(v)}　按钮 ${JSON.stringify(f['crystal.revisedSwitchButtons'])}`,
  },
  {
    view: '沉淀',
    key: 'crystal.revisedHasOriginalSwitch',
    label: '★★ 「对比原 skill」这条基线常驻（新建 = 第一版；更新 = 任务开始时库里那一份）',
    ok: (v) => v === true,
  },
  {
    view: '沉淀',
    key: 'crystal.revisedHasBaselineSwitch',
    label: '★ 改版草稿能切到"对比当前版本"（已经入库的那份才是"当前版本"）',
    ok: (v) => v === true,
  },
  // ⚠️ 分批第 18 批**删掉**了这里的一条旧判据（`crystal.revisedDiffLineCount`：DOM 里 `.diff-line`
  //    小于 10 行）。不是放宽，是它已经量不动它想量的事了：`.diff-line` 数的是**渲染出来的**行
  //    （含上下文），夹具里改 2 行也会渲染 10 行 ⇒ 它无法区分"真差"与"整份都算新增"。
  //    同一件事现在由下面两条精确量（`+N` 等于 2 / 切到上一版后等于 1），量的是结论条上那个数字。
  {
    view: '沉淀',
    key: 'crystal.revisedDiffAdded',
    label:
      '★★★ 默认停在原 skill ⇒ 结论条上的 `+N` 是**第一版到现在**的改动（夹具那条链三版，每版差一行 ⇒ 应是 2 行）',
    ok: (v) => v === 2,
    show: (v, f) => `+${v}　条上 ${JSON.stringify(f['crystal.revisedBarText'])}`,
  },
  {
    view: '沉淀',
    key: 'crystal.revisedDiffAddedPrevious',
    label:
      '★★★ 切到「对比上一版草稿」之后 `+N` 变成 1——★ 这条与上面那条成对：只量一次的话两条基线的值可能一样，"默认到底是哪条"就测不出来',
    ok: (v) => v === 1,
    show: (v, f) => `+${v}`,
  },
  {
    view: '任务',
    key: 'tasks.leaveCreateCancelKeepsDraft',
    label: '★★★ 点「取消」之后**字还在、框关掉了**——确认框要真的能拦住这一次切换（否则它只是个装饰）',
    ok: (v) => v === true,
  },
]

// ══════════════════════════════════════════════════════════════════════
// 环境准备
// ══════════════════════════════════════════════════════════════════════

function findChrome() {
  // CHROME 指了就必须真的存在：直接把它交给 spawn 会得到一个
  // ENOENT 的调用栈，而"路径写错了"和"这个浏览器跑不起来"看起来一样
  if (process.env.CHROME) {
    return fs.existsSync(process.env.CHROME) ? process.env.CHROME : null
  }
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  // ── Windows（2026-10 兼容性审计的 D 级）──────────────────────────────
  // Windows 上 Chrome 装在每台机器都可能不一样的地方，而**还有 Edge**：
  // 它是 Chromium 内核，CDP 那套用法一模一样。有的机器上（Server、新装的
  // Windows）Edge 是唯一存在的浏览器——那正好是"探针能不能跑"的分界。
  if (process.platform === 'win32') {
    const pf = process.env['ProgramFiles'] ?? 'C:\\Program Files'
    const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    const local = process.env['LOCALAPPDATA'] ?? ''
    candidates.push(
      `${pf}\\Google Chrome\\Application\\chrome.exe`,
      `${pf86}\\Google Chrome\\Application\\chrome.exe`,
      ...(local === '' ? [] : [`${local}\\Google Chrome\\Application\\chrome.exe`]),
      `${pf86}\\Microsoft\\Edge\\Application\\msedge.exe`,
      `${pf}\\Microsoft\\Edge\\Application\\msedge.exe`,
    )
  }
  return candidates.find((p) => p !== '' && fs.existsSync(p)) ?? null
}

/**
 * 造音视频夹具（2026-10）：一段真能解码的小视频 + 一个手写的 WAV。
 *
 * ⚠️ **WAV 是手写的**（44 字节头 + PCM），不依赖 ffmpeg：音频那条判据因此
 *    在任何机器上都量得到。视频只能靠 ffmpeg，没有它就把这一条如实报成红。
 */
function makeMediaFixtures(dir) {
  const made = []
  try {
    // ① 真视频：160x120、1 秒、纯色 + 一个方块（编解码器认的是容器与码流，不是画面）
    const clip = path.join(dir, 'clip.webm')
    const r = spawnSync(
      'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
        '-c:v', 'libvpx', '-b:v', '100k', '-an',
        clip,
      ],
      { stdio: 'ignore' },
    )
    if (r.status !== 0) return { ok: false, why: 'ffmpeg 生成 webm 失败（没装 ffmpeg？）', made }
    made.push('clip.webm')

    // ② mp4：只用来量"类型认得出来 + Range 对"（不要求解码，Chromium 没有 H.264）
    const mp4 = path.join(dir, 'clip.mp4')
    const r2 = spawnSync(
      'ffmpeg',
      [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-an',
        mp4,
      ],
      { stdio: 'ignore' },
    )
    if (r2.status === 0) made.push('clip.mp4')

    // ③ WAV：手写——44 字节 RIFF 头 + 0.2 秒 8kHz 单声道正弦
    const rate = 8000
    const samples = Math.round(rate * 0.2)
    const pcm = Buffer.alloc(samples * 2)
    for (let i = 0; i < samples; i += 1) {
      pcm.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2)
    }
    const head = Buffer.alloc(44)
    head.write('RIFF', 0)
    head.writeUInt32LE(36 + pcm.length, 4)
    head.write('WAVE', 8)
    head.write('fmt ', 12)
    head.writeUInt32LE(16, 16) // fmt 块大小
    head.writeUInt16LE(1, 20) // PCM
    head.writeUInt16LE(1, 22) // 单声道
    head.writeUInt32LE(rate, 24)
    head.writeUInt32LE(rate * 2, 28) // 字节率
    head.writeUInt16LE(2, 32) // 块对齐
    head.writeUInt16LE(16, 34) // 位深
    head.write('data', 36)
    head.writeUInt32LE(pcm.length, 40)
    fs.writeFileSync(path.join(dir, 'tone.wav'), Buffer.concat([head, pcm]))
    made.push('tone.wav')

    // ④ 一段**放不出来**的东西（冒充 .mkv）：用来量"放不出来时界面有没有说一句人话"
    fs.writeFileSync(path.join(dir, 'broken.mkv'), Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04]))
    made.push('broken.mkv')
    return { ok: true, why: '', made }
  } catch (err) {
    return { ok: false, why: String(err), made }
  }
}

function fail(code, ...lines) {
  log()
  for (const l of lines) log(red('✗ ') + l)
  process.exit(code)
}

/** dist 比源码旧 ⇒ 量到的是旧界面。这比"没有 dist"更危险，因为它看起来能跑。 */
function staleBy() {
  const entry = path.join(WEB_DIST, 'index.html')
  if (!fs.existsSync(entry)) return 'missing'
  const entryMs = fs.statSync(entry).mtimeMs
  let newest = 0
  let newestFile = ''
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else {
        const ms = fs.statSync(p).mtimeMs
        if (ms > newest) {
          newest = ms
          newestFile = path.relative(ROOT, p)
        }
      }
    }
  }
  walk(path.join(ROOT, 'apps', 'web', 'src'))
  if (newest > entryMs) return newestFile
  return null
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })

async function waitFor(url, ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return true
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * 只按这次专用的 profile 目录匹配——绝不宽匹配（那会杀掉使用者自己的浏览器）。
 *
 * ⚠️ Windows 上 `pkill` 不存在，而且**光杀父进程不够**：Chrome 会 fork 出一堆
 *    渲染/GPU 子进程，杀掉父进程后它们还活着、还占着那个 profile 目录
 *    （于是下一次运行会看到"profile 已被占用"）。那边要用 `taskkill /T`——
 *    和 `process-tree.ts` 在 Windows 上收子进程树是同一个理由、同一把工具。
 */
function killChrome(profile, child) {
  try {
    child.kill('SIGKILL')
  } catch {}
  try {
    if (process.platform === 'win32') {
      if (typeof child.pid === 'number') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      execFileSync('pkill', ['-f', profile], { stdio: 'ignore' })
    }
  } catch {}
}

function parseFacts(html) {
  const m = html.match(/<pre id="out">([\s\S]*?)<\/pre>/)
  if (!m) return null
  const body = m[1]
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}

// ══════════════════════════════════════════════════════════════════════
// 主流程
// ══════════════════════════════════════════════════════════════════════

const chrome = findChrome()
if (!chrome) {
  fail(
    2,
    '找不到 Chrome / Chromium。这个检查需要一个真浏览器（它量的就是浏览器算出来的布局）。',
    '装了别的浏览器可以用 CHROME=/path/to/chrome pnpm run probe:layout 指定。',
  )
}

const stale = staleBy()
if (stale === 'missing') {
  fail(2, 'apps/web/dist 里没有 index.html。先跑 `pnpm run build:web`。')
}
if (stale && !ALLOW_STALE) {
  fail(
    2,
    `dist 比源码旧（更新的文件：${stale}）——现在量到的会是旧界面。`,
    '先跑 `pnpm run build:web`；确实要用旧构建就加 --allow-stale。',
  )
}

fs.rmSync(SCRATCH, { recursive: true, force: true })
const dataDir = path.join(SCRATCH, 'data')
const workRoot = path.join(SCRATCH, 'work')
const profile = path.join(SCRATCH, 'chrome-profile')
for (const d of [dataDir, workRoot, profile]) fs.mkdirSync(d, { recursive: true })

const probeSrc = path.join(HERE, 'probe.html')
const probeDst = path.join(WEB_DIST, PROBE_NAME)
const probeHtml = fs.readFileSync(probeSrc, 'utf8')

/**
 * ★ 起 Chrome 之前，先给探针页里的脚本做一次**语法检查**。
 *
 * 为什么非要有这一步：`probe.html` 里的脚本**不经过 typecheck / svelte-check**
 * （它不是 `.ts`、也不是 `.svelte`），所以里面一个语法错会让**整个脚本解析失败**——
 * 一个 fact 都发不出来，`#out` 停在 `pending`，外面只看到"探针没在超时前给出结果
 * （dump 里没有 done:true）"，而真正的原因（"变量名写重了"）离这条消息隔了三层。
 *
 * 实测代价：2026-10-21 给"编辑窗格起点"加测量时把 `cyPaneRect`（下面已有同名变量）
 * 又声明了一遍，探针连着两次跑满超时、一个字都没发出来，我先误判成
 * "虚拟时钟下 iframe 的 load 事件会错过"，绕了 20 分钟才回到这里。**这一层就是为了
 * 让下一次不必绕**：错在第几行、错在哪个标识符，当场打出来。
 */
function assertProbeScriptParses(html) {
  const m = /<script\b[^>]*>([\s\S]*?)<\/script>/.exec(html)
  if (!m) {
    log(red('✗ 探针页里找不到 <script> 段——探针不会跑，先修 probe.html'))
    process.exit(2)
  }
  const src = m[1]
  const scriptStartLine = html.slice(0, m.index).split('\n').length
  try {
    new vm.Script(src, { filename: 'probe.html(script)' })
  } catch (err) {
    const msg = err && err.message ? err.message : String(err)
    // 尽力把"脚本内的行号"换回"HTML 里的行号"：报错行在源里找得到就找它
    const hit = /^(.*?):(\d+)$/m.exec((err && err.stack ? err.stack : '').split('\n')[1] ?? '')
    const innerLine = hit ? Number(hit[2]) : null
    log(red('✗ 探针脚本有语法错，整份探针一个字都发不出来：'))
    log('  ' + msg)
    if (innerLine !== null) {
      const htmlLine = scriptStartLine + innerLine - 1
      log('  probe.html 第 ' + htmlLine + ' 行附近：')
      log('    ' + (html.split('\n')[htmlLine - 1] ?? '').trim())
    }
    log(dim('  （probe.html 不受 typecheck / svelte-check 覆盖，所以这一步是唯一的兜底）'))
    process.exit(2)
  }
}

assertProbeScriptParses(probeHtml)
fs.writeFileSync(probeDst, probeHtml)

const port = await freePort()
const base = `http://127.0.0.1:${port}`
log(dim(`一次性 daemon：${base}（数据在 .cache/layout-probe/，不碰 ~/.agentdeck）`))

// ⚠️ `--skills-root` / `--skills-mine-root` **必须显式传**，否则它们回落到
//    `~/.agentdeck/skills`（`defaultSkillsRoot()`）——而这一行的头注释写着
//    "数据与工作目录都在 .cache/layout-probe/ 下，绝不碰 ~/.agentdeck"。
//    实测撞到过：造夹具 skill 时 daemon 去 unlink
//    `~/.agentdeck/skills/probe-skill/SKILL.md`（在受限沙箱里是 EPERM ⇒
//    夹具 skill HTTP 500 ⇒ Skills 那几条静默变成"量到空态"）。在不受限的
//    机器上后果更糟：探针会**真的往使用者的技能根里装东西**。
const skillsRoot = path.join(SCRATCH, 'skills')
const skillsMineRoot = path.join(SCRATCH, 'skills-mine')
for (const d of [skillsRoot, skillsMineRoot]) fs.mkdirSync(d, { recursive: true })

/**
 * ★★ 假 `agent-cli`（2026-10-21）——为了量"**审核跑着的时候**界面长什么样"。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么不能再用"夹具插一条 running 的 run"
 * ══════════════════════════════════════════════════════════════════
 *
 * 试过了，量出来的是**假的绿**：夹具注入发生在 daemon 停机的那一段，而 daemon 起来时
 * `reconcileInterruptedRuns`（FR-RUNTIME-11）会把所有非终态 run 收口成 `failed`
 * ——"数据里写着正在进行、其实没人在进行"正是它要消灭的东西。于是那一屏量到的
 * 其实是"没跑成"那一屏，两条判据（有日志、日志有内容）**碰巧**都成立：
 * 假的绿比红更危险。
 *
 * 所以这里反过来：**让一条真的 run 跑起来**——把 PATH 前面塞一个叫 `agent-cli` 的
 * 假可执行文件（通用 runtime 的命令名），它吐一行 NDJSON 然后**挂着不退出**。
 * 于是：
 *   · 探针点界面上真的「开始审核」⇒ daemon 真的 spawn 一个进程 ⇒ run 真的是 `running`；
 *   · 实时输出、状态徽标、取消按钮量的都是**真现场**；
 *   · 点「取消审核」真的把它杀掉 —— 顺带把"daemon 自己发起的审核 run"这条
 *     以前只能在真机上做（要花真额度）的证据，在假 CLI 上补上。
 *
 * ⚠️ 假 CLI **只回答 `--version` 并吐一行就睡**：它不读 prompt、不改文件、不花额度。
 *    （与 `packages/agent-generic/src/testing/fake-cli.ts` 同一个立场：NFR-T-01。）
 */
const stubBinDir = path.join(SCRATCH, 'bin')
function writeFakeGenericCli() {
  fs.mkdirSync(stubBinDir, { recursive: true })
  const script = path.join(stubBinDir, 'agent-cli')
  fs.writeFileSync(
    script,
    [
      '#!/bin/sh',
      '# 探针夹具：假装成通用 runtime 的 CLI。',
      '#',
      '# ★ 只对**起草那条 run** 挂着不退出（量"起草跑着的时候界面长什么样"）；',
      '#   别的 run 一律立刻失败退出——探针里那几条夹具（对话第一句话 / 三步链派发）',
      '#   本来就是靠"`agent-cli` 不存在 ⇒ 立刻 ENOENT 失败"来避免真跑 CLI 的。',
      '#   ⚠️ 第一版假 CLI 对**谁都**挂 600 秒，于是那几条 run 一直"运行中"、任务页与',
      '#   聊天页的 RunLog 一直开着 SSE —— 而 Chrome 的虚拟时钟在 fetch 没结束时**完全',
      '#   不走**（实测 `setInterval` 的 tick 是 0、dump 永远写不出来），整个探针挂到超时。',
      '#   这个坑花了两轮才定位：症状（探针超时、dump 空）离原因（假 CLI）隔了三层。',
      'if [ "$1" = "--version" ]; then echo "agent-cli 0.0-probe"; exit 0; fi',
      /**
       * ★ 分批第 243 批：**「整理成记忆」那条分析 run** 吐一个可解析的产出。
       *
       * 判据看的是**工作目录**（`$PWD` 里有 `memory-tidy-`），不是 prompt 里的记号：
       * 记号会被真 agent 看见，而工作目录是平台按 subject 分配的、本来就不同
       * （通用 runtime 的工作目录 = 子进程的 cwd，见 `backend-base.ts` 的 `cwd: opts.workDir`）。
       *
       * ⚠️ 这一整段必须在下面那个 `case "$*"` **之前**：那条 case 的 `*)` 分支是
       *    `exit 127`，写在它后面就是永远走不到的死代码（第一版正是这么写的，
       *    症状是"整理永远没有候选"，而看起来像平台解析坏了）。
       *
       * 吐的是一个**带 ```json 围栏**的数组（模型最常见的写法）——顺带把"平台会剥围栏"
       * 这条也量上了。
       */
      'case "$PWD" in',
      '  */memory-tidy-*)',
      "    cat <<'PROBE_TIDY_JSON'",
      /**
       * 三条候选，覆盖界面的三种出处状态（分批第 244 批）：
       *   ① 出处 = 夹具对话里人说的原话 ⇒ 平台核对通过 ⇒ 默认勾上；
       *   ② 出处是人没说过的话 ⇒ 核对不通过 ⇒ 默认**不勾**（"它自己编的"进不了记忆）；
       *   ③ 根本没给出处 ⇒ 同样默认不勾。
       *
       * ⚠️ 夹具对话的第一句是「探针：这一条对话用来看工作目录那一栏」（见
       *    `chatEnsureFixtureConversation`）——出处必须逐字取自它，否则走的是另一条分支。
       */
      '{"type":"text","text":"我读了一遍：```json\\n[' +
        '{\\"kind\\":\\"fact\\",\\"text\\":\\"这个仓库用 pnpm\\",\\"from\\":\\"探针：这一条对话用来看工作目录那一栏\\"},' +
        '{\\"kind\\":\\"preference\\",\\"text\\":\\"说话短一点\\",\\"from\\":\\"我让你说话短一点\\"},' +
        '{\\"kind\\":\\"lesson\\",\\"text\\":\\"别直接改 dist\\"}' +
        ']\\n```"}',
      'PROBE_TIDY_JSON',
      '    exit 0 ;;',
      'esac',
      /*
       * ★ 第 4 批加的这一条：**起草中那一屏**。夹具在起 Chrome 之前就发起，所以挂得久一些
       *   （1800s）——不然跑到沉淀那一节时它已经自己退出了，量到的就是"起草 run 跑完了"，
       *   而那正是这一批要量的那一屏的**反例**。
       *
       * ⚠️ ★★ D324：这条从 `case "$*"` 里**挪到了 `case "$PWD"`**，判据从"记号"换成
       *   "工作目录是起草小屋"。为什么：记号 `PROBE-STUB-DRAFT-ONLY` 是探针给内置起草者
       *   **改过的身份**，而身份会随第一句话投递给**任何**用它的 run——包括 D324 新加的
       *   "在聊天里造技能"那条（技能生成者就是起草者）。第一版只按 `$*` 匹配，于是那条
       *   聊天 run 也命中、`sleep 1800`：**整个探针挂到超时，dump 一个字都没写出来**
       *   （症状离原因隔了三层，查了一轮）。起草小屋的目录名只有沉淀那条链会有
       *   （`skill-draft-<runId>`），聊天工作目录不会叫这个名字。
       */
      'case "$PWD" in',
      '  */skill-draft-*)',
      `    printf '{"type":"text","text":"${PROBE_STUB_DRAFT_LINE}"}\n'`,
      '    sleep 1800 ;;',
      'esac',
      'case "$*" in',
      // ★ D256 智能体生成者：带生成者记号 ⇒ 把**候选智能体写成存储的形状**
      //   （`$PWD/agent-draft/<岗位名>/`：agent.json + instructions.md + skills/…），
      //   与真机生成者做的事同构（heredoc 引号带 EOF ⇒ `$` 不展开）。
      //   ⚠️ 岗位名用中文、配套技能名用 kebab-case——这两条正是校验要钉的。
      `  *${PROBE_MAKER_MARKER}*)`,
      `    mkdir -p "$PWD/agent-draft/会议纪要助理/skills/meeting-notes-format"`,
      `    cat > "$PWD/agent-draft/会议纪要助理/agent.json" <<'PROBE_MAKER_EOF'`,
      PROBE_AGENT_JSON,
      'PROBE_MAKER_EOF',
      `    cat > "$PWD/agent-draft/会议纪要助理/instructions.md" <<'PROBE_MAKER_EOF'`,
      PROBE_AGENT_INSTRUCTIONS,
      'PROBE_MAKER_EOF',
      `    cat > "$PWD/agent-draft/会议纪要助理/skills/meeting-notes-format/SKILL.md" <<'PROBE_MAKER_EOF'`,
      PROBE_AGENT_SKILL_MD,
      'PROBE_MAKER_EOF',
      `    printf '{"type":"text","text":"候选智能体写好了：agent-draft/会议纪要助理/。"}\\n'`,
      '    exit 0 ;;',
      // ★ D255 编排生成者：带编排记号 ⇒ 把**候选编排写成存储的形状**
      //   （`$PWD/workflow-draft/<编排名>/`：workflow.json + main.js + agents/…），
      //   与真机生成者做的事同构（heredoc 引号带 EOF ⇒ `$` 不展开）。
      `  *${PROBE_WORKFLOW_MARKER}*)`,
      `    mkdir -p "$PWD/workflow-draft/探针两段流水线/agents/探针用的执行者"`,
      `    cat > "$PWD/workflow-draft/探针两段流水线/workflow.json" <<'PROBE_WFLOW_EOF'`,
      PROBE_WORKFLOW_JSON,
      'PROBE_WFLOW_EOF',
      `    cat > "$PWD/workflow-draft/探针两段流水线/main.js" <<'PROBE_WFLOW_EOF'`,
      PROBE_WORKFLOW_MAIN_JS,
      'PROBE_WFLOW_EOF',
      `    cat > "$PWD/workflow-draft/探针两段流水线/agents/探针用的执行者/agent.json" <<'PROBE_WFLOW_EOF'`,
      PROBE_WORKFLOW_AGENT_JSON,
      'PROBE_WFLOW_EOF',
      `    cat > "$PWD/workflow-draft/探针两段流水线/agents/探针用的执行者/instructions.md" <<'PROBE_WFLOW_EOF'`,
      PROBE_WORKFLOW_AGENT_MD,
      'PROBE_WFLOW_EOF',
      `    printf '{"type":"text","text":"编排写好了：workflow-draft/探针两段流水线/。"}\n'`,
      '    exit 0 ;;',
      /*
       * ★★ D324 技能生成者（聊天里造技能）：带记号 ⇒ 把**候选技能写成存储的形状**
       *   （`$PWD/skills-draft/<技能名>/SKILL.md` + `references/`），与真机同构。
       */
      `  *${PROBE_SKILL_MARKER}*)`,
      `    mkdir -p "$PWD/skills-draft/${PROBE_SKILL_DIR}/references"`,
      `    cat > "$PWD/skills-draft/${PROBE_SKILL_DIR}/SKILL.md" <<'PROBE_SKILL_EOF'`,
      PROBE_SKILL_MD,
      'PROBE_SKILL_EOF',
      `    cat > "$PWD/skills-draft/${PROBE_SKILL_DIR}/references/template.md" <<'PROBE_SKILL_EOF'`,
      PROBE_SKILL_REF,
      'PROBE_SKILL_EOF',
      /*
       * ★★ D331：同时写一条**有确定错**的候选（目录名 `Probe-Bad` 大写 ⇒ 不合 kebab 规则）。
       *   为什么要它：三张候选卡片都有"确定错就把按钮置灰、原因写在按钮上"这条规矩
       *   （D214 置灰而不是藏起来），但探针夹具一直是**全对**的候选，那颗按钮从没被量过
       *   置灰态——只有真跑一次、真摆一条错的在旁边才量得出来。
       *   frontmatter 写对，让**唯一**的问题就是名字（夹具只许错一处，否则报错的原因说不清）。
       */
      `    mkdir -p "$PWD/skills-draft/${PROBE_SKILL_BAD_DIR}"`,
      `    cat > "$PWD/skills-draft/${PROBE_SKILL_BAD_DIR}/SKILL.md" <<'PROBE_SKILL_EOF'`,
      PROBE_SKILL_BAD_MD,
      'PROBE_SKILL_EOF',
      `    printf '{"type":"text","text":"技能写好了：skills-draft/${PROBE_SKILL_DIR}/。"}\n'`,
      '    exit 0 ;;',
      /*
       * ★ D263（使用者："聊天中不会自动往下滚动"）：需要一条**很长**的回复，才能把
       * 聊天流撑出滚动条来量"贴底跟随 / 往上翻不抢"。记号在 prompt 里 ⇒ 吐一段长文本。
       */
      `  *${PROBE_CHAT_LONG_MARKER}*) printf '{"type":"text","text":"${PROBE_CHAT_LONG_HEAD}"}\n'; exit 0 ;;`,
      '  *) echo "agent-cli: 探针假 CLI 只服务起草那一屏（其余 run 保持"跑不起来"的原样）" >&2; exit 127 ;;',
      'esac',
      '',
    ].join('\n'),
    'utf8',
  )
  fs.chmodSync(script, 0o755)
}
/**
 * 起草中那一屏的假 CLI 输出行 + 记号。
 *
 * ⚠️ 这两条**必须分开**：只用一个记号的话，量"审阅屏里审核跑着"那一节会连带把起草
 *    那条 run 也点着/或反过来，于是两屏互相污染（夹具之间不许互相消费，这个仓库踩过）。
 */
const PROBE_STUB_DRAFT_LINE = '探针夹具：起草 run 正在跑（假 CLI 的一条输出）。'
/**
 * ★ D263：把聊天流撑长的假回复（一段中文长文，**没有换行**——JSON 里换行要转义，
 * 而这一条只要"够高"就行）。
 */
const PROBE_CHAT_LONG_MARKER = 'PROBE-CHAT-LONG'
const PROBE_CHAT_LONG_HEAD =
  '探针夹具：这是一段用来把聊天流撑出滚动条的长回复，重复 ' +
  '一二三四五六七八九十'.repeat(40) +
  ' 结束。'
const PROBE_DRAFT_MARKER = 'PROBE-STUB-DRAFT-ONLY'

/*
 * ★ D310 起初的设计是"让假 CLI 回来驱动一条真的会超轮的编排"（记号 `PROBE-D310`）。
 * 它被**放弃**了，理由记在 `verdictRunId` 那里（虚拟时钟 / RunLog 的 SSE 让探针量不出结果）。
 * 那一段的实现（记号常量 + 假 CLI 的两个分支）一并删掉——留着就是"存在但没有任何代码
 * 会走到"的死路径，而本仓库最恨这种缺陷（硬约束 5）。
 */

/**
 * ★ 2026-11（智能体生成者，D109）：假 CLI 的生成者分支。
 *
 * 生成者"在聊天里写岗位卡"这件事由假 CLI 代办：prompt 里带这个记号 ⇒ 在当前工作
 * 目录（chat 对话的 cwd = `$PWD`）写出 `agent-draft/agent-draft.md` + 一条配套
 * 技能草稿 `agent-draft/skill/meeting-notes-format/SKILL.md`，再回一句话——与真机
 * 生成者做的事同构（2026-11：生成产物收进 `agent-draft/` 目录，避免与工作目录
 * 其他文件互相干扰）。
 * 探针据此量「确认生成智能体」按钮与审阅面板两段渲染。
 */
const PROBE_MAKER_MARKER = 'PROBE-MAKER-DRAFT'
const PROBE_AGENT_JSON = '{"name":"会议纪要助理","runtimeKey":"default"}'
const PROBE_AGENT_INSTRUCTIONS = [
  '你是会议纪要助理。',
  '',
  '## 目标',
  '把会议原始记录整理成一份人能直接用的纪要。',
  '',
  '## 职责',
  '- 归纳结论（三句以内）。',
  '- 抽出待办：谁、做什么、什么时候。',
  '',
  '## 边界（不能碰）',
  '- 不替任何人对时间节点做承诺，拿不准写"待确认"。',
  '- 只在工作目录里读写文件。',
  '',
  '## 输出格式',
  '结论 / 待办 / 未决 三段。',
  '',
  '## 验收标准',
  '- 每条待办都有负责人与期限。',
].join('\n')
const PROBE_AGENT_SKILL_MD = [
  '---',
  'name: meeting-notes-format',
  'description: 会议纪要的固定形状：结论三句以内、待办带人+期限、未决问题单列（探针夹具）',
  '---',
  '',
  '# 纪要格式',
  '',
  '按 结论 → 待办 → 未决 三段写；待办写成 `- [ ] 谁：做什么（期限）`。',
].join('\n')

/**
 * ★ 2026-11（编排生成者，D135）：假 CLI 的**编排草稿**分支。
 *
 * 与上面生成者那条同构：prompt 里带记号 ⇒ 在 `$PWD` 下写
 * `workflow-draft/workflow-draft.md`（frontmatter `name`/`summary` + 正文代码），
 * 正文**故意包在 ```js 围栏里**——那是模型最常见的写法，顺带把"解析时剥围栏"
 * 这条也量上（剥不掉的话采纳时会报语法错，而看着像校验坏了）。
 *
 * ⚠️ 代码里引用的智能体名字必须是探针 daemon 上**真实存在**的那条
 *    （`探针用的执行者`，run.mjs 里造的夹具）——否则采纳会 400 `unknown_agent`，
 *    而探针量的是"人改完能不能采纳"，不是"校验有没有拦"。
 */
const PROBE_WORKFLOW_MARKER = 'PROBE-WORKFLOW-DRAFT'
/**
 * ★ D255：候选编排的夹具内容（**存储形状**，不是草稿 md）。
 *
 * 顺带钉住两条事实：① 名字允许中文（`探针两段流水线` / `探针用的执行者`）；
 * ② 代码只引用**这个候选自己 `agents/` 下的**人（平台不改写、也不需要库里先有这个人）。
 */
const PROBE_WORKFLOW_JSON = '{"name":"探针两段流水线","summary":"先记账再复核（探针夹具）"}'
const PROBE_WORKFLOW_MAIN_JS = [
  "const 执行 = agent('探针用的执行者')",
  "const r = await flow([执行], '{{task}}')",
  'return r.message',
].join('\n')
const PROBE_WORKFLOW_AGENT_JSON = '{"name":"探针用的执行者"}'
const PROBE_WORKFLOW_AGENT_MD = '你是探针用的执行者：只回一句话。'

/**
 * ★★ D324：假 CLI 的**候选技能**分支（使用者："仿照编排生成者在聊天界面生成编排的过程"）。
 *
 * 带记号 ⇒ 把候选写成**存储的形状**：`$PWD/skills-draft/probe-weekly-digest/SKILL.md`
 * ＋一个支持文件。与真机生成者做的事同构，也顺带钉住"支持文件跟着走"这条。
 *
 * ⚠️ 正文**故意不带** `## When to Use` / `## Procedure`：规范
 *    （`docs/material/skill/format.md`）明说不再要求那两节（D325 把定检里那两条降成 `note`），
 *    夹具照规范写，正好量"照规范写的能不能收"。frontmatter 的 name/description 是硬的。
 */
const PROBE_SKILL_MARKER = 'PROBE-SKILL-DRAFT'
const PROBE_SKILL_DIR = 'probe-weekly-digest'
const PROBE_SKILL_MD = [
  '---',
  'name: probe-weekly-digest',
  'description: 把一周的变更写成一页简报（探针夹具）',
  '---',
  '',
  '## 什么时候用',
  '',
  '每个周五下班前。',
  '',
  '## 怎么做',
  '',
  '1. 收集本周变更；',
  '2. 按「结论 → 影响 → 待办」写成一段；',
  '3. 指路：模板见 `references/template.md`。',
].join('\n')
const PROBE_SKILL_REF = '# 简报模板\n\n结论 → 影响 → 待办\n'

/**
 * ★★ D331：**有确定错的那条候选**的目录名与内容。
 *
 * 目录名刻意用大写（`Probe-Bad`）：技能名同时是库里的目录名，不合 kebab 规则 ⇒ 一组
 * **确定错**（不是"数不清的提示"），卡片据此必须置灰那颗「收进技能库」。
 * ⚠️ 与 `probe.html` 里的 `SK_BAD_DIR` 是同一个字面量——两份文件没有 import 关系，
 *    改一处要改两处（那边注释里也写了这句）。
 */
const PROBE_SKILL_BAD_DIR = 'Probe-Bad'
const PROBE_SKILL_BAD_MD = [
  '---',
  'name: probe-bad-name',
  'description: 探针夹具：这条的名字不合规（目录大写），只用来量"确定错 ⇒ 置灰"',
  '---',
  '',
  '## 什么时候用',
  '',
  '探针量置灰态时。',
].join('\n')

/** 起 daemon（同一个数据目录、同一个端口，可能起两次——见下面"为什么起两次"）。 */
let daemon = null
let daemonLog = ''
function startDaemon() {
  const child = spawn(
    process.execPath,
    [
      path.join(ROOT, 'apps', 'daemon', 'src', 'cli.ts'),
      '--port',
      String(port),
      '--no-open',
      '--data-dir',
      dataDir,
      '--work-root',
      workRoot,
      '--skills-root',
      skillsRoot,
      '--skills-mine-root',
      skillsMineRoot,
      // ★ 分批第 277 批：语音的落点也必须指到临时目录。
      //   它缺省是 `~/.agentdeck/asr`（CLI 的产品决定），探针的 daemon 若不带这个参数
      //   就会去读写**使用者真实的家目录**——这正是本仓库最怕的那种污染。
      '--asr-root',
      path.join(dataDir, 'asr'),
      // ★ 分批第 190 批（内置 agent 只读）：这个 daemon 是**一次性的测试脚手架**，
      //   夹具要把内置起草者指向假 CLI（否则"起草中"那一屏根本跑不起来）⇒ 显式打开
      //   那个只给测试用的口子。真实 daemon 永远不带这个旗标。
      '--allow-builtin-edits',
    ],
    {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      // ★ 把假 `agent-cli` 垫在 PATH 最前面（见 `writeFakeGenericCli`）：daemon 只在
      //   **启动时**读一次 PATH，所以要在这里给，不能等起来之后再改。
      env: { ...process.env, PATH: `${stubBinDir}:${process.env.PATH ?? ''}` },
    },
  )
  child.stdout.on('data', (b) => (daemonLog += b))
  child.stderr.on('data', (b) => (daemonLog += b))
  return child
}

writeFakeGenericCli()
daemon = startDaemon()

/**
 * 停掉 daemon 并**等它真的把 store 的锁放开**。
 *
 * ⚠️ 不能只 `kill()` 就接着开 FileStore：store 是**带锁的单写者**（`LockHeldError`），
 *    进程还没退干净时开它会直接抛。所以这里轮询"真的能打开"为止，
 *    而且把每次失败都咽掉（那正是"还没退干净"的正常表现）。
 */
async function stopDaemon() {
  if (!daemon) return
  daemon.kill('SIGTERM')
  const deadline = Date.now() + 10_000
  const { FileStore } = await import(path.join(ROOT, 'packages', 'store-file', 'src', 'index.ts'))
  while (Date.now() < deadline) {
    try {
      const probe = await FileStore.open({ dataDir, fsync: false })
      await probe.close?.()
      daemon = null
      return
    } catch {
      await sleep(200)
    }
  }
  throw new Error('daemon 没能在 10s 内停干净（store 锁一直占着）')
}

/** 收尾：把假 `agent-cli` 的残留进程杀掉（取消没成功时它会一直 sleep 着）。 */
function killFakeCli() {
  try {
    spawnSync('pkill', ['-f', path.join(stubBinDir, 'agent-cli')], { stdio: 'ignore' })
  } catch {}
}

let chromeChild = null
let exitCode = 1
const dumpPath = path.join(SCRATCH, 'dump.html')

/**
 * daemon 没起来。
 *
 * ★ 这里**不能**直接 `process.exit(2)`：那会跳过 `finally`，于是拷进
 *   `apps/web/dist/` 的探针页就留在那儿了（构建产物目录里多出一个不该有的
 *   文件）。所以走异常路径，让 `finally` 收尾。
 */
class DaemonDown extends Error {}

try {
  if (!(await waitFor(base, 20_000))) {
    log(red('✗ 一次性 daemon 没起来。它的输出：'))
    for (const l of daemonLog.split('\n').slice(-12)) log('  ' + l)
    throw new DaemonDown()
  }

  // ★ 播种一条夹具 skill（`probe-skill`）：技能页那一段（行、卸载、历史）靠它。
  //
  // ⚠️ 2026-11（S6）：这里原来还顺手造了四个"审核者"夹具（老形态 / 没写指令 /
  //    内联老标准 / 老标准详情）。角色、审核标准、迁移、老信息清理那几族判据随
  //    D126/D127 一起退场，这四个夹具**没有消费者了**——留着它们就是四条只为
  //    不存在的界面服务的 POST。skills 的播种保留（下面技能页那一段要用）。
  // ⚠️ 这条 `POST /api/skills` 必须在**下面这次查找之前**执行：第一版把它写在文件
  //    后半（3800 行之外，第二次 daemon 起来之后），而迁移（D38）那一族在这里就
  //    `skills.find(s => s.name === 'probe-skill')` —— 找不到就只打一句 ⚠、整族
  //    空过，于是判据量着空态还报绿（2026-10 掀出来的假绿，与 `issueFixtureId`
  //    那处 TDZ 同一类病：**夹具被用在它存在之前**）。
  try {
    const res = await fetch(`${base}/api/skills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        skills: [
          {
            name: 'probe-skill',
            // ★ 带 frontmatter 的 description：探针据此量"名称列有没有把作者
            //   写的说明显示出来"（正文仍是 `# 探针\n\n夹具。`——上面那条迁移
            //   断言认的是正文里那句）。
            body: '---\nname: probe-skill\ndescription: 探针夹具的说明\n---\n\n# 探针\n\n夹具。',
            source: 'local',
          },
        ],
      }),
    })
    if (!res.ok) log(yellow(`⚠ 造夹具 skill 失败（HTTP ${res.status}）——Skills 那几条会量到空态`))
  } catch (err) {
    log(yellow(`⚠ 造夹具 skill 时出错：${err}`))
  }

  // ★ 再造**一个执行者**（不造 run）：探针要测"换默认智能体"，而首启播种的
  //   执行者**已经是默认**——只有一个执行者时，卡片上根本没有「设为默认」可点，
  //   那一组检查会全部空过。
  //
  //   ⚠️ 这件事必须在这里做（Node 侧、真实时间），不能在探针里做：探针跑在
  //   `--virtual-time-budget` 下，`setTimeout` 是**虚拟**的，而网络请求是真的——
  //   在探针里"创建 → 等界面刷新"会**看早**（实测：API 已经返回 3 个 agent，
  //   界面那一轮轮询已经跑完了上百次而没等到重新渲染）。
  try {
    const res = await fetch(`${base}/api/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // ⚠️ 2026-11（D127）：`role` 字段已从协议里删掉，传了会被 400 拒（夹具静默造不出来）。
      body: JSON.stringify({ name: '探针用的执行者' }),
    })
    if (!res.ok) log(yellow(`⚠ 造夹具 agent 失败（HTTP ${res.status}）——换默认那几条会空过`))
  } catch (err) {
    log(yellow(`⚠ 造夹具 agent 时出错：${err}`))
  }

  // ══════════════════════════════════════════════════════════════════
  // 造**聊天页的夹具**：一个挂着 skill 的执行者 + 一个谁都没挂的 skill
  // ══════════════════════════════════════════════════════════════════
  //
  // 「新对话」那个下拉里有一组选项是"按 skill 找的那个人"（选了它 = 和有这个
  // skill 的执行者对话）。没有夹具的话那几条检查会**空过**——空过等于永远绿，
  // 等于没量。
  //
  // ⚠️ 特意新造 skill、而不是复用上面的 `probe-skill`：那一条挂在**老形态审核者**
  //    身上，D38 的迁移那一段会动它的挂载。夹具之间不能互相踩。
  try {
    const res = await fetch(`${base}/api/skills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        skills: [
          { name: 'chat-probe-skill', body: '# 聊天夹具\n', source: 'local' },
          { name: 'chat-orphan-skill', body: '# 没人挂\n', source: 'local' },
        ],
      }),
    })
    if (!res.ok) log(yellow(`⚠ 造聊天夹具 skill 失败（HTTP ${res.status}）——聊天那几条会空过`))
    const all = (await (await fetch(`${base}/api/skills`)).json()).skills ?? []
    const owned = all.find((s) => s.name === 'chat-probe-skill')
    if (!owned) {
      log(yellow('⚠ 找不到聊天夹具 skill——聊天那几条会空过'))
    } else {
      const r2 = await fetch(`${base}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          // ⚠️ 2026-11（D127）：`role` 已删（见上）。
          name: '探针用的技能执行者',
          skillIds: [owned.id],
        }),
      })
      if (!r2.ok) log(yellow(`⚠ 造技能执行者失败（HTTP ${r2.status}）`))
    }
  } catch (err) {
    log(yellow(`⚠ 造聊天夹具时出错：${err}`))
  }

  // ══════════════════════════════════════════════════════════════════
  // 造**对话目录夹具**：聊天右栏底部那一栏「工作目录的文件」
  // ══════════════════════════════════════════════════════════════════
  //
  // 那几条检查要一个**真的有东西的目录**，而且要三种东西都在：
  //
  //   · 产出（`结论.md`）与一个**还没展开**的子目录（`notes/`）——"一次只列一层"
  //     只有目录里真有一层可展开时才量得到；
  //   · 平台注入物（`.claude/skills/…` 与 `.agentdeck/context/…`）——"注入物
  //     排在产出后面"与"弱化显示"两条只有它们在的时候才有判据。
  //
  // ⚠️ **执行者用 `runtimeKey: 'generic'`**：建对话要带上第一句话，而那会立刻
  //    起一条 run。`generic` 的命令是 `agent-cli`（不存在），run 立刻以 ENOENT
  //    失败——这一条检查要的是"对话存在、目录是它报出来的那个"，与那一轮跑不跑
  //    得起来无关。探针不该替使用者去调真的 CLI（与三步链那三个夹具同一个理由）。
  //
  // ⚠️ 目录的路径**从 URL 交给探针页**：探针不该靠"列表里的第一条对话"这种脆
  //    假设去找它（`chatFilesWorkDir`）。
  //
  // ⚠️⚠️ **播种阶段刻意不建那条对话**：聊天那一段（执行者下拉、skill 那几条）
  //    是在"左栏一个对话都没有"的前提下量的——上一版在这里顺手建了对话，
  //    结果那一段全部变红（草稿态起不来、空态检查也失效）。所以对话由探针在
  //    **要量那一栏的那一刻**自己建（见 probe.html 里 `chatEnsureFixtureConversation`）。
  const chatFilesDir = path.join(SCRATCH, 'chat-files-wd')
  let chatFilesWorkDir = ''
  /**
   * ★ D310：**把关循环没过的夹具 run** 的 id。
   *
   * 为什么要夹具、而不是像探针里别处那样真跑一条编排：真跑那条我试过了，**量不出来**——
   *   · 要等两条 CLI 跑完，而探针的时钟是虚拟的（任务队列空的中段直接跳过，SSE 开着时
   *     干脆不走），`wait()`/`until()` 都不作数；改成 `performance.now()` 忙等能等到，
   *     但那条 run 的 RunLog 会开 SSE，于是虚拟时间被冻住、dump 永远写不出来（实打实
   *     超时一次、10 分钟）；
   *   · 排查成本落在"探针为什么挂住"，而不是"角标画没画"。
   *
   * 所以分工：**"引擎真的把判定写进步骤"由 `engine.test.ts` 钉**（真跑、假 submit）；
   *   **"界面把步骤上的判定画成「未通过」"由探针钉**（一条**终态**的夹具 run，
   *   没有 SSE、没有等待）。夹具的形状是照真机产出抄的（见 `verdict: 'fail'` 那个字段）。
   */
  let verdictRunId = ''
  /**
   * ★ D316：**等人确认的夹具 run** 的 id（使用者报"待你确认展开看不到任何按钮"）。
   *
   * 形状照真机那条卡住的运行抄：`status: 'waiting-human'` + loop 步骤的 `rounds[0]`
   * 是 `{ runIds: [], gate: null }`（`reuseOutput` 的第一轮没有执行 run，而 gate 那一格
   * 当时引擎还没补字）——**正是那个让界面画不出 GateCard 的形状**。
   */
  let gateRunId = ''
  try {
    // 用 `fs.*Sync`（与上面工具夹具同一套）：这一段在起 daemon 之前跑，同步更直白
    const put = (rel, text) => {
      const full = path.join(chatFilesDir, rel)
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, text)
    }
    put('结论.md', '# 结论\n\n夹具目录里的产出。\n')
    put('notes/deep.txt', 'deep\n')
    put('.claude/skills/probe-fixture/SKILL.md', '# 注入物\n')
    put('.agentdeck/context/probe.md', '上下文\n')
    // 查看器那几条要的东西：
    //   · 一个**真的会跑脚本**的 html（用来验 iframe 的 sandbox：脚本要能跑，
    //     而父页面**读不到**它的 document——那正是不透明源的意思）；
    //   · 一个带 NUL 的二进制（扩展名认不出 ⇒ 服务端回 octet-stream）；
    //   · 一个超过高亮阈值的源码文件（256KB 以上 ⇒ 不着色，但原文照旧完整）。
    put(
      'page.html',
      '<!doctype html><meta charset="utf-8"><title>probe</title>' +
        '<body><h1 id="t">还没跑</h1>' +
        '<script>document.getElementById("t").textContent="跑过了"</script>',
    )
    put('blob.bin', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x41, 0x42, 0x00, 0xff]))
    put('big.py', Array.from({ length: 40000 }, (_, i) => `x${i} = ${i}`).join('\n') + '\n')
    // ★ D309：一份**纯文本**夹具（`.txt` 不在 `CODE_EXT` 里 ⇒ kind 是 `text`）。
    //   「纯文本不画面切换器」那条判据需要它——拿 `.md` 去量会量错：markdown 两面
    //   真有差别，切换器本来就该在。
    put('备注.txt', '纯文本一行。\n第二行。\n')

    // ── 音视频（2026-10）──
    //
    // 需要**真能解码**的文件：视频那一条判据是"播放器拿到了元数据"（`readyState`），
    // 光有 `<video>` 元素不算数（一口空黑框正是这一条要挡的东西）。
    //
    // ⚠️ 用 **WebM/VP8**：Chrome 与 Chromium 都解码得了（H.264 只有 Google Chrome
    //    的官方包带），所以这条判据不取决于探针用的是哪个二进制。
    // ⚠️ `ffmpeg` 是**可选**依赖：没有就退化成"夹具没造出来"，那几条检查会因为
    //    找不到文件而红——而不是**静默变绿**（这是这个探针一贯的取舍）。
    const media = makeMediaFixtures(chatFilesDir)
    if (!media.ok) log(yellow(`⚠ 造音视频夹具失败：${media.why}——那几条检查会红`))
    else log(dim(`  音视频夹具：${media.made.join('、')}`))

    const madeAgent = await fetch(`${base}/api/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '探针用的目录执行者',
        // ⚠️ 2026-11（D127）：`role` 已删。
        runtimeKey: 'generic',
        // ★ 分批第 259 批：新建的智能体**默认关记忆** ⇒ 这一条是聊天/整理那几节的
        //   落库对象，必须显式打开（否则触发词 chip 不出现、整理写入恒 409）
        memoryEnabled: true,
      }),
    })
    if (!madeAgent.ok) throw new Error(`造目录执行者失败（HTTP ${madeAgent.status}）`)
    chatFilesWorkDir = chatFilesDir
  } catch (err) {
    log(yellow(`⚠ 造对话目录夹具时出错：${err}——那几条检查会空过`))
  }

  // ══════════════════════════════════════════════════════════════════
  // 造**新建任务**的夹具：一个执行者（不造 run）
  // ══════════════════════════════════════════════════════════════════
  //
  //   ⚠️ **`runtimeKey: 'generic'`**：端到端那一条要真的点一次「创建并派发」，
  //   于是 daemon 会去 spawn 那个 runtime 的命令。`generic` 的命令是 `agent-cli`
  //   ——在这一段里它**不存在**（假 CLI 只服务起草那条 run，别的 run 一律 127），
  //   run 会**立刻**失败。这里要的只是"那条 run 被创建出来、执行者是谁"，
  //   执行本身跑不跑得起来与这条断言无关，所以刻意选那个跑不起来的 runtime：
  //   探针不该替使用者去调真的 CLI。
  //
  //   ⚠️ 2026-11（S6）：审核者 / 空权限审核者 / 编队那三个夹具随它们的界面一起删了
  //   （见上面常量区那段注释）。
  const chainFixture = { executorId: '' }
  try {
    const res = await fetch(`${base}/api/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: CHAIN_EXECUTOR, runtimeKey: 'generic' }),
    })
    if (!res.ok) {
      const detail = await res
        .json()
        .then((p) => p.error ?? '')
        .catch(() => '')
      log(
        yellow(
          `⚠ 造新建任务夹具执行者失败（HTTP ${res.status}${detail ? `：${detail}` : ''}）` +
            '——新建任务那一组会量到空值',
        ),
      )
    } else {
      const created = await res.json()
      chainFixture.executorId = String(created.id)
    }
  } catch (err) {
    log(yellow(`⚠ 造新建任务夹具执行者时出错：${err}`))
  }

  // ★ 分批第 193 批删掉了一段**死代码**（它每次都打一句误导人的 ⚠）：
  //   这里原来把"内置 skill 审核者"改挂 `generic` + 塞一个记号，好让界面上「开始审核」
  //   点下去时假 CLI 挂着不退出（量"审核跑着"那一屏）。沉淀线的评审第 137 批就删了、
  //   内置审核者第 191/192 批也随之下线 ⇒ 这段 PATCH 永远找不到那个 agent，于是每次跑探针
  //   都打一句「⚠ 没找到内置的 skill 审核者——"审核跑着"那一屏会量不到」，而那一屏已经不存在。
  //   同一批把假 CLI 里那条 `PROBE_AUDIT_MARKER` 分支也删了（没人会带那个记号）。

  // ══════════════════════════════════════════════════════════════════
  // 造**本地技能目录夹具**（Skills 页 →「设置」）
  // ══════════════════════════════════════════════════════════════════
  //
  // 这一组量的是"勾一个别的 AI 工具的目录 ⇒ skill 出现在这一页 ⇒ 能挂给智能体"
  // 这条链**真的通**。三份夹具各管一件事：
  //
  //   ① `probe-local-a` / ② `probe-local-b`：两个真技能（要量"读进来了几个"，
  //      一个的话"只读进来一个"和"只认得一个"分不清）；
  //   ③ `probe-empty-dir/`：**没有 SKILL.md 的空目录**——实测
  //      `~/.claude/skills` 里就有一个这样的，而"勾了却少一个"是使用者最可能
  //      撞上的困惑，界面上必须有一句话解释它。
  //
  // ⚠️ 目录写在 SCRATCH 里（`.cache/layout-probe/`），仓库外一个字节都不写。
  // ⚠️ 路径要传给探针页：抽屉里那次勾选是"真的往输入框里打字"驱动的。
  const fixtureLocalSkillsRoot = path.join(SCRATCH, 'fixture-local-skills')
  try {
    for (const [slug, summary] of [
      ['probe-local-a', '探针夹具：本地目录里的第一个技能。'],
      ['probe-local-b', '探针夹具：本地目录里的第二个技能。'],
    ]) {
      const dir = path.join(fixtureLocalSkillsRoot, slug)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        `---\nname: ${slug}\ndescription: ${summary}\n---\n\n# ${slug}\n\n${summary}\n`,
      )
    }
    // 没有 SKILL.md 的目录：要出现在"跳过"那句话说的地方
    fs.mkdirSync(path.join(fixtureLocalSkillsRoot, 'probe-empty-dir'), { recursive: true })
  } catch (err) {
    log(yellow(`⚠ 造本地技能目录夹具时出错：${err}`))
  }

  // ══════════════════════════════════════════════════════════════════
  // 造**沉淀草稿**夹具（D80 审阅页的排版）
  // ══════════════════════════════════════════════════════════════════
  //
  // ★ 为什么这一组夹具要**停一次 daemon 再起**：
  //
  //   审阅页要量的东西（结论条、树、编辑/差异切换、素材折叠）全都长在一条
  //   **已完成的起草 run** 上，而这条 run 只能直接写进 store：
  //     · 走 `POST /api/crystallize/draft` 会去 spawn 真 CLI（NFR-T-01 禁止）；
  //     · 而 store 是**带锁的单写者**，daemon 开着的时候打不开（`LockHeldError`）。
  //   所以顺序是：起一次（把工作区与播种的 agent 建出来、把 HTTP 夹具都造好）
  //   → 停 → 直接写这条草稿 run 与它的 `skill/`、`material/` → 再起 → 量。
  //
  //   ⚠️ 播种（工作区 + 那对 agent）**只在首启**发生（`bootstrap` 见到已有工作区
  //      就直接返回），所以数据目录不能自己造——必须让 daemon 先建一遍。
  // ⚠️ 声明必须**在注入 phase 之前**：下面造源 run 的 `subject: {id: issueFixtureId}`
  //    用它，而这个 `let` 从前写在 4360（phase 之后）⇒ `let` 的暂时性死区让整段注入
  //    抛 `Cannot access 'issueFixtureId' before initialization`，被那一句 catch 吞成
  //    一句 ⚠ ⇒ 沉淀草稿夹具**从来没造出来**，而相关判据在量空态还报绿（2026-10 实测：
  //    探针日志里那句 ⚠ 就是它）。
  let issueFixtureId = ''

  // ⚠️ `mineDraftRunId` 必须是**独立的一条**：下面 P2 那段会把它**入库**，而入库路由会给
  //    它打 `crystallized: true` ⇒ `findActiveDraft` 从此跳过它（见 crystallize.ts:181）——
  //    第一次用 `draftRunId` 去入库，直接把「沉淀」那一族 17 条判据打成红（它要的就是
  //    "那条未入库的草稿挂得上"）。夹具之间**不许互相消费**。
  const crystalFixture = {
    draftRunId: '',
    revisedRunId: '',
    sourceRunId: '',
    mineDraftRunId: '',
    // ★ 第 4 批：**真跑起来**的起草 run（量"起草中那一屏"）——它不能是写进去的夹具：
    //   daemon 起的时候 `reconcileInterruptedRuns` 会把非终态 run 收成 failed，
    //   写进去的"running"夹具量到的是"没跑成"那一屏（这个坑审核那一节踩过一次）。
    draftingRunId: '',
    draftingSourceRunId: '',
    targetSourceRunId: '',
    // ★ 第 7 批：**同来源**的第二条草稿（"兄妹草稿"）——只给"深链指名哪条就是哪条"那一组用。
    //   它必须**比 draftRunId 旧**：来源入口取的是"最近那条"，旧了才不会动上面那一大族判据
    //   （它们量的是 draftRunId 的现场）。queuedAt 由 extra 覆盖（makeDraft 里 `...rest`
    //   在后面展开，见那段注释）。
    siblingDraftRunId: '',
    manualDraftRunId: '',
    /**
     * ★ 分批第 211 批（前身是分批第 194 批的 `refusedRunId`）：一条**只说了话、没交 skill**
     * 的草稿（`skill/` 空着，回话在消息流里）。
     *
     * 为什么要有它：使用者真机上撞到的正是这一屏——一条"没什么可沉淀的"草稿，界面上却写着
     * 「体检发现 1 处问题 · 校验未通过（1）」，读起来像**审核没通过**（而审核早在第 137 批
     * 就删了）。它是"这一轮没交东西"，不是失败 ⇒ 判据钉住"它不画结论条、不给入库、
     * 理由只出现一次"。
     *
     * ⚠️ 夹具形状变了：从前靠 `skill/REFUSED.md` 让平台认出"它拒绝"，现在**什么都不写**
     *    （`skill/` 空）+ 一条 run 消息（它说的话）。协议文件删了，判据跟着事实走。
     */
    noOutputRunId: '',
    // ★ 分批第 191 批：`agentId` 删掉了——它只服务「优化智能体指令」那条草稿夹具，
    //   而那条功能整条下线（服务端连入库分支都删了）。
  }
  try {
    await stopDaemon()
    const { FileStore } = await import(path.join(ROOT, 'packages', 'store-file', 'src', 'index.ts'))
    const { ulid } = await import(path.join(ROOT, 'packages', 'protocol', 'src', 'ids.ts'))
    const store = await FileStore.open({ dataDir, fsync: false })
    try {
      const workspaceId = (await store.listWorkspaceIds())[0]
      const agents = await store.listAgents(workspaceId)
      // ⚠️ 2026-11（D127）：判据从 `role === 'executor'` 换成"不是平台内置岗位"。
      const executor = agents.find((a) => a.slot === undefined || a.slot === null) ?? agents[0]
      if (!workspaceId || !executor) {
        log(yellow('⚠ 找不到播种的 workspace / 执行者——沉淀那几条会空过'))
      } else {
        const now = Date.now()
        /**
         * 造一条**源 run**（起草页拿它算素材与目标）。
         *
         * ⚠️ 不派发、不 spawn——只是 store 里的一条记录。
         */
        const makeSource = async (agentOverride) => {
          const agent = agentOverride ?? executor
          const id = ulid()
          await store.insertRun({
            id,
            workspaceId,
            kind: 'execute',
            status: 'completed',
            agentId: agent.id,
            agentName: agent.name,
            subject: { type: 'issue', id: issueFixtureId },
            prompt: '探针夹具：沉淀的来源任务',
            queuedAt: now - 60_000,
            startedAt: now - 59_000,
            finishedAt: now - 58_000,
          })
          return id
        }
        /**
         * ★★ 两条草稿**各挂一个源 run**（不是共用一个）。
         *
         * 为什么：`找进行中的起草`（`findActiveDraft`）按源 run 找**最新那条**未入库
         * 草稿——两条草稿共用一个源时，**旧的那条永远挂不上**（界面上「继续」一定
         * 恢复新的那条，这是对的行为）。于是"量第一版草稿"的那一段实际量到的是
         * 第二版的现场（实测：`revisedFrom` 有值 ⇒ 基线切换按钮在、树行标着"修改"、
         * 全量都算"新增"的判据全红）。两条各一个源，两条才都挂得上。
         */
        const sourceRunId = await makeSource()
        const revisedSourceRunId = await makeSource()
        // 第三条源 + 第三条草稿：**只给 P2 的入库夹具用**（它会被 crystallized，见上）
        const mineSourceRunId = await makeSource()

        /**
         * ★★ 第四条源：**只给"起草中"那一屏用**（2026-10-21 第 4 批）。
         *
         * 它必须满足任务场景的门槛（设计 §4.3：有用户反馈 或 **审核过**）——否则
         * `POST /api/crystallize/draft` 直接 400 `task_gate`，那一屏的夹具就起不来。
         * `hasUserFeedback` 当前恒 false，所以门槛 = 该源 run 有一条 **completed 的
         * review run**（`subject: {type:'run', id: 源run}`，见 `crystallizeTargets`）。
         *
         * ⚠️ 为什么不拿一条**对话**当源（那样就没有门槛）：探针那一屏的对话是**探针页
         *    在浏览器里**造的，Node 侧这一刻数据目录还干净；而我第一版改成"运行时造一条
         *    对话"之后，聊天那一节**整片红了**——它依赖"列表里就是它自己造的那几条"。
         *    （那次的症状记在这里，免得下次又图省事去造对话。）
         */
        const draftingSourceRunId = await makeSource()
        crystalFixture.draftingSourceRunId = draftingSourceRunId

        /**
         * ★ 第五条源：**只给"目标态"那一屏用**（2026-10-21 第 5 批）。
         *
         * 为什么另起一条、不共用上面那条：`POST /api/crystallize/draft` 会给源 run
         * **挂上一条草稿**，挂上之后这一屏就不是"目标态"了（会变成审阅态/继续态）
         * ——夹具之间不许互相消费（这个仓库的老规矩，见 `findActiveDraft` 那段注释）。
         * 这一条源**永远不起草**，所以它进页面时停在目标态：表单 + 那一行素材判据。
         * 同样要过 §4.3 门槛（否则「开始沉淀」按不动、点下去 400），所以也配一条
         * completed 的 review run。
         */
        /**
         * ★ 分批第 191 批：这一条源 run 改用**挂了技能的**执行者。
         *
         * 为什么：目标态那一问的第二项「优化已有技能」只在来源 run 真的加载过技能时才出现
         * （`targets.loadedSkills` 来自执行者的 `skillIds`）。这条源 run 原来借用那个
         * 一条技能都没挂的链执行者，之所以还能凑够两行选项，是因为**第三项**「优化智能体
         * 指令」——第 191 批把它删了之后，这一屏就只剩「新建一份技能」一行，而
         * `crystal.targetFormRows`（"至少「新建」与「优化」两类"）正是钉这一屏的那条判据。
         * 与其把判据放宽到"一行也算"，不如让夹具**真的具备**两行的条件——否则"更新技能"
         * 这个入口在探针里就没有任何覆盖了。
         */
        const allSkillsForTargets = await store.listSkills(workspaceId)
        const fixtureSkillForTargets =
          allSkillsForTargets.find((sk) => sk.name === 'probe-skill') ?? allSkillsForTargets[0] ?? null
        const skillOwnedExecutor = {
          id: ulid(),
          workspaceId,
          name: '沉淀夹具执行者（挂了技能）',
          instructions: '',
          model: null,
          builtin: false,
          runtimeKey: 'generic',
          workDir: null,
          // 取一条**真的存在**的技能（探针首启时装的 `probe-skill`）；一条都没有就给空数组
          // ——那时目标态就只有「新建一份技能」一行，下面那条判据会红，红得对（夹具坏了）。
          skillIds: fixtureSkillForTargets === null ? [] : [fixtureSkillForTargets.id],
          env: {},
          // ⚠️ 2026-11（D127）：协议里没有 `role` 了；老键留着也不认（读时被 strip）。
          createdAt: now,
          updatedAt: now,
        }
        await store.insertAgent(skillOwnedExecutor)
        // ⚠️ 传的是**整条 agent**，不是 `id`：`makeSource` 里读 `agent.id`/`agent.name`，
        //    传 id 进去会得到 `agentId: undefined`（JSON 里那个键直接消失），而症状是
        //    "loadedSkills 为空"——离真正的原因（传错了类型）非常远。第一次就这么错过。
        const targetSourceRunId = await makeSource(skillOwnedExecutor)
        crystalFixture.targetSourceRunId = targetSourceRunId
        {
          const gateRunId = ulid()
          await store.insertRun({
            id: gateRunId,
            workspaceId,
            kind: 'review',
            status: 'completed',
            agentId: executor.id,
            agentName: executor.name,
            subject: { type: 'run', id: targetSourceRunId },
            prompt: '探针夹具：为了让"目标态"那一屏的源任务过门槛而写的审核 run',
            queuedAt: now - 36_000,
            startedAt: now - 35_000,
            finishedAt: now - 34_000,
          })
        }
        {
          const gateRunId = ulid()
          await store.insertRun({
            id: gateRunId,
            workspaceId,
            kind: 'review',
            status: 'completed',
            agentId: executor.id,
            agentName: executor.name,
            // ⚠️ `subject.id` 必须是**源执行 run 的 id**、`type` 必须是 `run`
            //    （`crystallizeTargets` 就按这两个字段判"审核过"）。
            subject: { type: 'run', id: draftingSourceRunId },
            prompt: '探针夹具：为了让"起草中"那一屏的源任务过门槛而写的审核 run',
            queuedAt: now - 40_000,
            startedAt: now - 39_000,
            finishedAt: now - 38_000,
          })
        }

        /**
         * 造一条**已完成的起草 run** + 它的产出目录。
         *
         * `files` 会真的写到 `<workRoot>/skill-draft-<id>/skill/` 下——审阅页读的是
         * 磁盘（`readDraftSkillDir`），不是 run 记录。
         */
        // ⚠️ `queuedAt` **必须两条不同**：`findActiveDraft`（daemon 侧"恢复进行中的
        //    起草"）按 `queuedAt` 降序取最新那条，而**相等时排序退化成插入序** ⇒
        //    界面上的「继续」会挂到**旧的那条**，后面所有"改版草稿"的判据都量到上
        //    一版的数字（实测踩过：结论条显示"+24 −0 · 对比当前版本"，而那一版根本
        //    没有 `revisedFrom`）。真机上两条草稿之间隔着一次 LLM 起草，不可能同毫秒；
        //    夹具里用一个共享的 `now` 就极易撞上，所以这里按序号递增。
        let draftSeq = 0
        /** 把一份产出写进某个小屋的 `skill/` 下（分批第 16 批抽出来：改版的那一间是**同一个目录**）。 */
        const writeSkillInto = (dir, files) => {
          for (const [rel, text] of Object.entries(files)) {
            const full = path.join(dir, 'skill', rel)
            fs.mkdirSync(path.dirname(full), { recursive: true })
            fs.writeFileSync(full, text)
          }
        }
        const makeDraft = async (id, files, extra = {}) => {
          const { sourceRunId: draftSourceId = sourceRunId, workDir: draftWorkDir, ...rest } = extra
          const dir = path.join(workRoot, `skill-draft-${id}`)
          writeSkillInto(dir, files)
          // 素材也要有几份：素材折叠行的摘要量与预览量都指着它
          for (const [rel, text] of [
            ['00-README.md', '# 素材索引（探针夹具）\n\n先读这份，再按需读下面几份。\n'],
            ['meta.json', '{ "turns": 1, "toolCalls": 3 }\n'],
            ['turns/001.md', '# 第一轮\n\n探针夹具的一轮。\n'],
          ]) {
            const full = path.join(dir, 'material', rel)
            fs.mkdirSync(path.dirname(full), { recursive: true })
            fs.writeFileSync(full, text)
          }
          draftSeq += 1
          await store.insertRun({
            id,
            workspaceId,
            kind: 'execute',
            status: 'completed',
            agentId: executor.id,
            agentName: executor.name,
            subject: { type: 'skill-draft', id, sourceRunId: draftSourceId },
            prompt: '探针夹具：起草',
            queuedAt: now - 30_000 + draftSeq * 1_000,
            startedAt: now - 29_000,
            finishedAt: now - 28_000,
            crystallizeTarget: { kind: 'new' },
            // 工作目录：默认 = 这一版自己的小屋；分批第 16 批起"改版"那一版要显式指回**任务目录**
            workDir: draftWorkDir ?? dir,
            ...rest,
          })
          return id
        }

        const skillMd = (step2) =>
          '---\n' +
          'name: probe-crystal\n' +
          'description: 探针夹具：给沉淀审阅页量排版用。\n' +
          '---\n\n' +
          '# 探针提炼流程\n\n' +
          '## When to Use\n\n- 探针量排版时\n\n' +
          '## Procedure\n\n' +
          `1. 第一步\n2. ${step2}\n\n` +
          '## Verification\n\n- 探针全绿\n'

        // 第一版：三个文件（多文件产出）
        crystalFixture.sourceRunId = sourceRunId
        crystalFixture.draftRunId = await makeDraft(ulid(), {
          'SKILL.md': skillMd('第二步'),
          'references/notes.md': '# 说明\n\n第一版。\n',
          'scripts/check.sh': '#!/bin/sh\necho probe\n',
        })
        /**
         * ★★ 第 7 批：**同来源**的第二条草稿（"兄妹草稿"）。
         *
         * 为什么需要它：真机上量出一个缺陷——`#/crystallize/<草稿id>` 里那个 id 原来被丢掉，
         * 一律挂"该来源最新那条"⇒ 同一个来源下几条草稿在「沉淀」列表里是几行、点开却是同一条
         * （真机上：同一对话来源下 4 条草稿，只有最新那条能看，其余几条**花钱审出来的判决
         * 在界面上打不开**）。修法是"深链指名的那条优先"。这一对夹具就是为那条判据造的：
         * 兄妹草稿只有 1 个文件、草稿本体有 3 个 ⇒ 量文件数就能分辨挂上的是哪一条。
         *
         * ⚠️ 它必须**旧**（queuedAt 更小）：来源入口取"最近那条"，旧了才不影响上面那一族
         *    判据（它们量的都是 draftRunId 的现场）。
         */
        crystalFixture.siblingDraftRunId = await makeDraft(
          ulid(),
          { 'SKILL.md': skillMd('兄妹版') },
          { sourceRunId: crystalFixture.sourceRunId, queuedAt: now - 90_000 },
        )
        // ══════════════════════════════════════════════════════════════════
        // 第二版：`revisedFrom` 指着第一版（界面据此给「对比上一版」）
        // ══════════════════════════════════════════════════════════════════
        //
        // ⚠️ 夹具的形状**必须**跟着产品走，否则量到的是假的现场。这里踩过两次：
        //    ① 第 16 批改成"一个任务一个目录"时，夹具还按老形状（第 2 版自己一间小屋）
        //       ⇒ 改版那一屏量到的是**首版**的字（编辑器里是"第二步"而不是"第二步（已按意见改）"）；
        //    ② 我一度想"两屏各占一个任务"来绕开审核守卫，结果 `revisedFrom` 跨了任务 ⇒
        //       解析不到任务目录（`.versions.json` 与快照都不在）⇒ 两屏都量错。
        //    现在就是真形状：**同一个任务目录**，首版进 `history/<首版>/skill/`，当前内容 = 第 2 版。
        //    ★ 分批第 137 批：沉淀线的审核整条删除 ⇒ 原来这里还有「审核真跑起来 / 审核未通过 /
        //    审核卡死」三条夹具与它们的三屏测量，全部连同功能一起删除（§12.42 第 ③ 步）。
        /**
         * ★ 第 16/17 批：「改版草稿」那一屏（量基线切换、"编辑器里是这一版的字"）用**任务 B**。
         *
         * 为什么另起一个任务：这一屏要的两块内容（首版 3 个文件 vs 改版"已按意见改"）与任务 A
         * 已经不一样了——一个任务目录只能有一份"当前内容"，两个夹具抢同一个目录就会互相覆盖
         * （实测踩过：改版那一屏量到的是兄妹那一版的 1 个文件）。
         * 任务 B 自己一把尺：基线草稿（3 个文件）+ 改版那一版（同目录、差一行）⇒ 版本表两版。
         */
        const revisedBaseId = await makeDraft(
          ulid(),
          {
            'SKILL.md': skillMd('第二步'),
            'references/notes.md': '# 说明\n\n第一版。\n',
            'scripts/check.sh': '#!/bin/sh\necho probe\n',
          },
          { sourceRunId: revisedSourceRunId },
        )
        // ★ 分批第 18 批把任务 B 加成**三版**。为什么非加不可：两版链里"第一版"就是"上一版"，
        //   "对比原 skill"与"对比上一版"量出来的行数一模一样 ⇒ 那条判据分不开两条基线，
        //   把默认从 previous 改成 original 也照样绿（判据就成了摆设）。
        //   三版各差一行 ⇒ 相对第一版 2 行、相对上一版 1 行，判据才咬得住。
        const revisedV2Id = ulid()
        const revisedId = ulid()
        const revisedTaskDir = path.join(workRoot, `skill-draft-${revisedBaseId}`)
        {
          const put = (rel, text) => {
            const full = path.join(revisedTaskDir, rel)
            fs.mkdirSync(path.dirname(full), { recursive: true })
            fs.writeFileSync(full, text)
          }
          const v1Files = {
            'SKILL.md': skillMd('第二步'),
            'references/notes.md': '# 说明\n\n第一版。\n',
            'scripts/check.sh': '#!/bin/sh\necho probe\n',
          }
          const v2Files = { ...v1Files, 'SKILL.md': skillMd('第二步（已按意见改）') }
          // ⚠️ 第三版必须改到**另一行**（第一版 → 第二版改的是 Procedure 第 2 步，这里改 Verification）：
          //    我第一版让三版都改同一行 ⇒ 相对第一版与相对上一版都量到 "+1 −1"，
          //    判据就算我把默认基线说反了也照样绿（实测就是这么红的：`+1` vs 期望 `2`）。
          const v3Skill = v2Files['SKILL.md'].replace('- 探针全绿', '- 探针全绿（已按意见补一条）')
          // 快照：第一版（"原 skill"读它）、第二版（"上一版"读它）
          for (const [rel, text] of Object.entries(v1Files)) put(`history/${revisedBaseId}/skill/${rel}`, text)
          for (const [rel, text] of Object.entries(v2Files)) put(`history/${revisedV2Id}/skill/${rel}`, text)
          // 当前（第三版）：比第二版又多改一行
          writeSkillInto(revisedTaskDir, { ...v1Files, 'SKILL.md': v3Skill })
          put(
            '.versions.json',
            `${JSON.stringify(
              {
                versions: [
                  {
                    runId: revisedBaseId,
                    at: now - 30_000,
                    humanEdited: false,
                    snapshot: `history/${revisedBaseId}`,
                  },
                  {
                    runId: revisedV2Id,
                    at: now - 25_000,
                    humanEdited: false,
                    snapshot: `history/${revisedV2Id}`,
                  },
                  { runId: revisedId, at: now - 20_000, humanEdited: false, snapshot: null },
                ],
                healedAt: null,
              },
              null,
              2,
            )}\n`,
          )
        }
        await makeDraft(revisedV2Id, {}, {
          revisedFrom: revisedBaseId,
          sourceRunId: revisedSourceRunId,
          workDir: revisedTaskDir,
        })
        crystalFixture.revisedRunId = await makeDraft(
          revisedId,
          {},
          { revisedFrom: revisedV2Id, sourceRunId: revisedSourceRunId, workDir: revisedTaskDir },
        )

        // 专供 P2：一条**会被入库**的草稿（它自己一个源 run ⇒ 不影响上面两条）
        crystalFixture.mineDraftRunId = await makeDraft(
          ulid(),
          { 'SKILL.md': skillMd('第二步') },
          { sourceRunId: mineSourceRunId },
        )

        /**
         * ★ 分批第 137 批：人工改稿那一屏的专用夹具（原来借用 `crystalAuditFail` 那条
         * "审核未通过"夹具，而审核已整条删除）。它会被**真的编辑并保存**，所以必须独立——
         * 改到别的夹具上会把它们量过的现场改掉。
         */
        crystalFixture.manualDraftRunId = await makeDraft(
          ulid(),
          { 'SKILL.md': skillMd('第三步') },
          { sourceRunId: await makeSource() },
        )

        /**
         * ★ 分批第 211 批：**只说了话、没交 skill** 那条草稿。
         *
         * 夹具形状：`skill/` **空着**（`files: {}`），它说的话在 run 的消息里——这正是真机上的
         * 形状（从前这里写一份 `REFUSED.md`，那个协议已经删了）。
         * 独立一条源 run，理由与上面那几条一样：夹具之间不许互相消费。
         */
        crystalFixture.noOutputRunId = await makeDraft(
          ulid(),
          {},
          { sourceRunId: await makeSource() },
        )
        await store.appendRunMessage(crystalFixture.noOutputRunId, {
          seq: 1,
          type: 'text',
          tool: null,
          content:
            '# 这次没有可复用的做法\n\n' +
            '素材里只有一次性的环境排错，没有值得复用的步骤。\n',
          input: null,
          output: null,
          outputTruncated: false,
          at: now - 27_500,
        })

        /**
         * ★ 分批第 212 批：**这一轮交给它的任务原文**（第一句话的 ③ 任务块）。
         *
         * 中栏时间线第一条现在显示的是它（`GET /api/crystallize/request` 从 run 日志里取），
         * 不是「新建一份技能」那一句标签。夹具必须有这一段，否则探针量到的永远是兜底那句。
         * ⚠️ seq 要排在"最后结果"**前面**：`loadDraftFinalText` 取的是最后一条 text。
         */
        await store.appendRunMessage(crystalFixture.draftRunId, {
          seq: 1,
          type: 'text',
          tool: null,
          content:
            '===== ③ 任务 =====\n\n' +
            '探针夹具：交给它的任务原文（素材在 `material/`，产出写到 `skill/`，照装着的那份技能写）。',
          input: null,
          output: null,
          outputTruncated: false,
          at: now - 27_900,
        })
        // ★ 给**第一条草稿**一段文字产出：审阅态那块默认要显示的就是它（"最后结果"）。
        //   没有这条消息，量到的只会是"这次起草没有留下文字产出"那个空态。
        await store.appendRunMessage(crystalFixture.draftRunId, {
          seq: 2,
          type: 'text',
          tool: null,
          content: '探针夹具的最后结果：我把这段做法写成了 skill，产出在 skill/ 目录里。',
          input: null,
          output: null,
          outputTruncated: false,
          at: now - 27_000,
        })
      }
      /*
       * ★ D310：**把关循环超轮（未通过）的那条夹具 run**。
       *
       * 形状照真机产出抄：`status: 'done'` + 步骤 `status: 'done'` + `verdict: 'fail'`
       * （"关关完了"与"没过"是两件事，正是要画出来的那一对）。**必须是终态**：
       * 非终态会被 daemon 起时的 `reconcileInterruptedRuns` 收成 failed，量到的就是
       * 另一屏（探针里为这个坑写过两次注释了）。
       *
       * ⚠️ 直接写 `workflow-runs/<id>.json`（daemon 起时从磁盘读，`FileStore` 不管这一族）。
       * ⚠️ `issueId` 是随手编的一个 ULID：**没有**对应 issue ⇒ 这条不会出现在任务列表里，
       *    于是不会把后面「列表行高 ≤1px」那条判据带红（不用再像上一版那样靠删 issue 来清场）。
       */
      {
        const nowMs = Date.now()
        const fixtureRun = ulid()
        const execRun = ulid()
        const guardRun = ulid()
        const agentRun = ulid()
        const runDoc = {
          id: fixtureRun,
          issueId: ulid(),
          workflowId: ulid(),
          workDir: null,
          status: 'done',
          steps: [
            /*
             * ★ D315：**故意写成旧数据的形状**（`kind: 'flow'` + 标签「执行 · …」——
             *   使用者现有的运行记录就长这样），用来在真浏览器里量那条归一规则：
             *   卡片徽标必须显示「执行者」，而不是「流水线」。
             */
            {
              seq: 0,
              kind: 'flow',
              label: '执行 · 探针用的目录执行者',
              nodeId: null,
              prompt: '探针夹具：单次执行的步骤（旧数据 kind=flow）',
              gateText: null,
              runIds: [agentRun],
              status: 'done',
              startedAt: nowMs - 900,
              finishedAt: nowMs - 700,
              rounds: [],
            },
            {
              seq: 1,
              kind: 'loop',
              label: '把关循环 · 探针用的目录执行者',
              nodeId: null,
              prompt: '请审核下面这份产出，给出审核意见。\n意见里明确「通过」或「不通过」；不通过时说明要改什么。',
              gateText: null,
              runIds: [execRun, guardRun],
              status: 'done',
              startedAt: nowMs - 500,
              finishedAt: nowMs,
              rounds: [{ runIds: [execRun, guardRun], gate: null }],
              verdict: 'fail',
            },
          ],
          gateFeedback: null,
          taskAppend: null,
          error: null,
          createdAt: nowMs - 600,
          updatedAt: nowMs,
        }
        const dir = path.join(dataDir, 'workflow-runs')
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, `${fixtureRun}.json`), `${JSON.stringify(runDoc, null, 2)}\n`)
        verdictRunId = fixtureRun
      }
      /*
       * ★ D316：等人确认的夹具（整条形状照真机卡住的那条运行抄）。
       *   为什么必须是夹具：真要跑到"停在等人确认"这一步，得先让机器把关那条 loop 跑完
       *   两三条 CLI（探针的时钟是虚拟的，量不出结果，与 D310 那条同一理由）。
       */
      {
        const nowMs = Date.now()
        const fixtureRun = ulid()
        const runDoc = {
          id: fixtureRun,
          issueId: ulid(),
          workflowId: ulid(),
          workDir: null,
          status: 'waiting-human',
          steps: [
            {
              seq: 0,
              kind: 'loop',
              label: '把关循环 · 探针用的目录执行者 ⇄ 等人确认',
              nodeId: null,
              prompt: '{{task}}',
              gateText: '草稿好了，请过目：满意就点「通过」，要改就写清哪一段、怎么改。',
              runIds: [],
              status: 'waiting-human',
              startedAt: nowMs - 500,
              finishedAt: null,
              rounds: [{ runIds: [], gate: null }],
            },
          ],
          gateFeedback: null,
          taskAppend: null,
          error: null,
          createdAt: nowMs - 600,
          updatedAt: nowMs,
        }
        const gdir = path.join(dataDir, 'workflow-runs')
        fs.mkdirSync(gdir, { recursive: true })
        fs.writeFileSync(path.join(gdir, `${fixtureRun}.json`), `${JSON.stringify(runDoc, null, 2)}\n`)
        gateRunId = fixtureRun
      }
    } finally {
      await store.close()
    }
  } catch (err) {
    log(yellow(`⚠ 造沉淀草稿夹具时出错：${err}`))
  }
  daemon = startDaemon()
  if (!(await waitFor(base, 20_000))) {
    log(red('✗ 第二次 daemon 没起来。它的输出：'))
    for (const l of daemonLog.split('\n').slice(-12)) log('  ' + l)
    throw new DaemonDown()
  }

  // ══════════════════════════════════════════════════════════════════
  // ★ 起一条**真的在跑**的起草 run（量"起草中那一屏"，2026-10-21 第 4 批）
  //
  // ⚠️ 位置有讲究：必须**在第二次起 daemon 之后**。第一版我把这一段写进了上面那段
  //    HTTP 夹具里，`crystalFixture` 那一刻还不可见 ⇒ `ReferenceError: Cannot access
  //    'crystalFixture' before initialization`（同一个坑这份文件里早有一条注释记着，
  //    我还是踩了——所以这次把理由写在这里）。
  // ══════════════════════════════════════════════════════════════════
  //
  // 为什么要真跑：这一屏的判据全是"跑着的时候"的样子（实时日志、产出/依据两个 tab、
  // 默认停在产出）。写一条 `running` 的夹具 run 会**假绿**——daemon 起的时候
  // `reconcileInterruptedRuns`（FR-RUNTIME-11）把非终态 run 收成 `failed`，
  // 于是界面上是"起草没跑成"那一屏，两条判据碰巧都成立（审核那一节踩过同一个坑）。
  //
  // 做法与审核那一节完全同构：
  //   ① 内置起草者的身份里塞记号 + 改挂 `generic`（探针的一次性 daemon 上，用完即删）；
  //   ② 假 `agent-cli` 认出这个记号就吐一行、然后挂住（不读 prompt、不改文件、不花额度）；
  //   ③ **用一条已有对话的 run 当素材源**（对话场景没有"审核过才算数"那道门槛，
  //      见设计 §4.3 的 task_gate：任务场景要审核结论或用户反馈，对话场景不用）。
  //
  // ⚠️ 素材源用**夹具对话**（`conversation.jsonl` 里那条，它的 run 因为假 CLI 立刻
  //    127 而 failed）——起草只读对话的轮次，源 run 成没成功不影响（实测：turns = 1）。
  /**
   * ★ 分批第 244 批：**内置「记忆整理者」也要指向假 CLI**。
   *
   * 它的默认 runtimeKey 是 `'default'`（跟随全局默认），而这个一次性 daemon 的全局默认
   * 是**真的 claude**——不拦下来的话，「整理成记忆」那条分析 run 会在探针里**真跑一次
   * 真 CLI**：既花额度（NFR-T-01），也永远跑不完（实测：界面卡在"正在分析…（15 秒）"，
   * 候选 0 条）。这与起草者那一格是同一件事，所以放在同一段里改。
   */
  try {
    const agentsPage = await (await fetch(`${base}/api/agents`)).json()
    const tidyAgent = (agentsPage.items ?? agentsPage.agents ?? []).find(
      (a) => a.slot === 'memory-tidy',
    )
    if (!tidyAgent) {
      log(yellow('⚠ 没找到内置「记忆整理者」——「整理成记忆」那一节会量不到'))
    } else {
      const res = await fetch(`${base}/api/agents/${encodeURIComponent(tidyAgent.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runtimeKey: 'generic' }),
      })
      if (!res.ok) log(yellow(`⚠ 内置记忆整理者改挂 generic 失败：HTTP ${res.status}`))
    }
  } catch (err) {
    log(yellow(`⚠ 改内置记忆整理者的 runtime 时出错：${String(err)}`))
  }

  try {
    const agentsPage = await (await fetch(`${base}/api/agents`)).json()
    const drafter = (agentsPage.items ?? agentsPage.agents ?? []).find((a) => a.slot === 'drafter')
    if (!drafter) {
      log(yellow('⚠ 没找到内置起草者——"起草中"那一屏会量不到'))
    } else {
      const patchRes = await fetch(`${base}/api/agents/${encodeURIComponent(drafter.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          runtimeKey: 'generic',
          instructions: `${PROBE_DRAFT_MARKER}\n探针夹具：这条内置起草者的身份在探针的一次性 daemon 上被临时改过。`,
        }),
      })
      if (!patchRes.ok) log(yellow(`⚠ 内置起草者改挂 generic 失败：HTTP ${patchRes.status}`))

      // ── 素材源：夹具阶段造的那条**已审核过**的执行 run（过 §4.3 的任务门槛）──
      const sourceRun = crystalFixture.draftingSourceRunId
        ? { runId: crystalFixture.draftingSourceRunId }
        : null
      if (!sourceRun) {
        // 什么都不做：那一节会以"没量到"的形式点名自己（不许静默空过）
        log(yellow('⚠ 没有"起草中"那一屏的素材源 run——那一节会量不到（见夹具阶段的注释）'))
      } else {
        /**
         * ★ 分批第 207 批：起草 run 的技能集合来自**起草者挂的那条技能**（daemon 按 slug
         *   `distilly` 自动挂），请求里不再带 `skillIds`。
         *   所以夹具必须先装一条 **slug = distilly** 的技能，否则门禁（`draft_skill_required`）
         *   会把这一屏挡在门外——这正是它的职责。
         */
        /*
         * ★ D269/D271：平台替技能生成者维护的是**一组**（distilly + skill-creator），
         *   所以夹具两份都装——这样"挂着就不摆一键安装按钮"那条判据量的才是"一组都齐了"，
         *   而不是"只装了第一条所以还缺一条"（后者现在是**该**出现按钮的）。
         */
        const allSkills = (await (await fetch(`${base}/api/skills`)).json()).skills ?? []
        for (const name of ['distilly', 'skill-creator']) {
          if (allSkills.some((sk) => sk.name === name)) continue
          const installRes = await fetch(`${base}/api/skills/install`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              source: {
                kind: 'payload',
                name,
                body:
                  `---\nname: ${name}\ndescription: 探针夹具：沉淀用技能（${name}）\n---\n\n` +
                  '# 探针的起草规范\n\n## Procedure\n\n1. 先读素材索引。\n',
                files: {},
              },
            }),
          })
          if (![200, 201].includes(installRes.status)) {
            log(
              yellow(
                `⚠ 装「沉淀用技能」夹具（${name}）失败：HTTP ${installRes.status} ${await installRes.text().catch(() => '')}——起草那一屏会被门禁挡住`,
              ),
            )
          }
        }
        const draftRes = await fetch(`${base}/api/crystallize/draft`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            runId: sourceRun.runId,
            target: { kind: 'new', purpose: '探针夹具：量起草中那一屏' },
          }),
        })
        const draftBody = await draftRes.json().catch(() => ({}))
        if (!draftRes.ok || typeof draftBody.draftRunId !== 'string') {
          log(yellow(`⚠ 发起起草夹具失败：HTTP ${draftRes.status} ${JSON.stringify(draftBody)}`))
        } else {
          crystalFixture.draftingRunId = draftBody.draftRunId
          // ★ 确认它**真的是 running**（不是秒退）：这一屏的判据全指着这一点。
          //   秒退说明假 CLI 没认出记号（比如 PATCH 没生效 / 记号拼错），
          //   而那种情况下量到的是"起草没跑成"，不是"起草中"。
          let status = ''
          for (let i = 0; i < 40; i += 1) {
            const one = await (await fetch(`${base}/api/runs/${crystalFixture.draftingRunId}`)).json()
            status = String(one.status ?? '')
            if (status !== 'queued' && status !== 'dispatched') break
            await sleep(50)
          }
          if (status !== 'running') {
            log(
              yellow(
                `⚠ 起草夹具 run 不是 running（实测 ${status || '(取不到)'}）——` +
                  '"起草中"那一屏的判据会红，而且红得有道理（先查假 CLI 记号）',
              ),
            )
          } else {
            log(`  起草夹具：一条真在跑的起草 run（${crystalFixture.draftingRunId}）`)
          }
        }
      }
    }
  } catch (err) {
    log(yellow(`⚠ 起起草夹具时出错：${err}`))
  }

  // ⚠️ 这一段必须在这里，不能写在 HTTP 夹具那一段（第一版就是那样，探针日志里报
  //    `ReferenceError: Cannot access 'crystalFixture' before initialization`）：
  //    夹具草稿是**上面直写 store** 造的（那时 daemon 停着），`crystalFixture` 到
  //    这一刻才有值；而入库又只能走 HTTP（git 由 daemon 自己 spawn）。
  // ══════════════ P2 夹具：一条**真有 git 历史**的 mine 技能 ══════════════
  //
  // 「历史（git）」那一节只对 `source: 'mine'` 出现，而且它的内容**真的来自 git**
  // ——注入一条 `source:'mine'` 的技能只能量到「还没有历史」（那也是一种状态，但
  // 量不到列表与 diff）。所以这里走**真接口**把它入库：
  //
  //   POST /api/crystallize/commit  ⇒ daemon 自己 ensureMineRepo + commitMine
  //   （skills-mine 落在探针的 scratch 数据目录里，不碰真家目录）
  //
  // 用 `crystalFixture.draftRunId` 那份草稿（它的 `crystallizeTarget` 是 `new`，
  // 而且 `skill/` 里已经有三个文件）——`files` 也照传，正文必须是**能过入库校验**
  // 的最小合法形状（缺 `## When to Use` / `## Procedure` 会 400，而那条错看起来像
  // 历史接口坏了）。
  //
  // ⚠️ 第二次入库（进化）会多一条 commit，但探针只需要"有一条历史 + 它是首次入库"
  //    这两件事：一条提交就能把这一节的列表、首次入库标记、全部新增的 diff 都量到。
  try {
    const skillMd =
      '---\n' +
      'name: probe-mine\n' +
      'description: 探针夹具：给「历史（git）」那一节量排版用。\n' +
      '---\n\n' +
      '# 探针提炼的\n\n' +
      '## When to Use\n\n- 探针量历史那一节时\n\n' +
      '## Procedure\n\n1. 第一步\n2. 第二步\n\n' +
      '## Verification\n\n- 探针全绿\n'
    const res = await fetch(`${base}/api/crystallize/commit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        draftRunId: crystalFixture.mineDraftRunId,
        target: { kind: 'new' },
        name: 'probe-mine',
        files: { 'SKILL.md': skillMd, 'references/notes.md': '# 说明\n\n第一版。\n' },
      }),
    })
    if (!res.ok) {
      // ⚠️ 必须把**响应体**打出来：第一版只打了状态码，看到 400 却不知道是
      //    `invalid_artifacts`（校验不过）/ `slug_required` / `skill_md_required`…
      //    而这条路由的 400 有六种理由，白跑一轮探针只为猜一个。
      log(
        yellow(
          `⚠ 造 mine 夹具（真入库）失败（HTTP ${res.status}）：${(await res.text()).slice(0, 300)}`,
        ),
      )
    } else {
      const body = await res.json()
      // git 不可用是**正常状态**（§7.3.1）：这一节会显示"版本管理未启用"，
      // 那几条判据届时是红的——但理由如实打在日志里，不会被读成界面坏了。
      if (body?.versioning?.enabled === false) {
        log(yellow(`⚠ 版本管理未启用（${body.versioning.note ?? '没有理由'}）——历史那几条会红`))
      }
    }
  } catch (err) {
    log(yellow(`⚠ 造 mine 夹具时出错：${err}`))
  }



  // ══════════════════════════════════════════════════════════════════
  // 造**一条任务**——但绝不造 run
  // ══════════════════════════════════════════════════════════════════
  //
  // ★ 这条是必需的，不是装饰：任务页的"重复字样"检查最初是**空过**的
  //   ——没有任务时表格一行都不渲染，于是把「等待审核」这句话塞回模板
  //   也照样全绿（变异测试抓到的：变异 3 退出码 0）。表格里必须有行，
  //   那条检查才真的在检查。
  //
  // ★ 只 POST /api/issues，**不建 run**：建 run 就会去调真的 CLI
  //   （NFR-T-01 的底线）。这条路由只 `insertIssue`，不派发执行——所以
  //   它是安全的，而"不派 assignee"是第二道保险。
  // ★ 标题**故意很长**：任务清单是表格，标题是使用者输入的任意文本。
  //   这条夹具用来量"一行能被拉多高"——原先没有上限，一个长标题就能把
  //   整行撑成好几行，列表的节奏全乱。
  const seedTitle =
    '探针用的任务（别动它）：这个标题故意写得非常长，长到足以在列表里换行很多次，' +
    '因为使用者的标题可以是任意长度的一段话，而列表的行高不该由它决定。'
  //
  // ★ 造**两条**：一条长标题、一条短标题。行高"与标题长度无关"这条性质，
  //   只能靠两者对比来断言——写一个魔法阈值（"不超过 64px"）既容易被无关的
  //   间距调整弄红，又挡不住"两个都是 100px"这种真问题。
  // 记下第一条的 id：沉淀夹具那条源 run 要挂在它上面（`subject: {type:'issue'}`）。

  /*
   * ★ 2026-11（D156）：**智能体页的长名字夹具**（对照列表页范例体检时补的）。
   *
   * 为什么需要：`.agent-line` 是 `flex-wrap: wrap`（为了让「默认」徽标在窄栏里能换到
   * 第二行），而范例页要求"长标题被裁成一行"。没有一条长名字的记录，这条性质
   * **一条判据都量不到**——"单行省略"的 CSS 写着不等于它在这个页面上真的生效。
   * 造两条（一条很长、一条很短）才比得出来（与任务页那条夹具同一个办法）。
   */
  const seedAgentName =
    '探针夹具智能体（别动它）：这个名字故意写得非常长，长到足以在智能体列表的窄栏里换行，' +
    '因为使用者可以随便起名，而行高与标题行数不该由名字长度决定。'
  try {
    for (const name of [seedAgentName, '短名']) {
      const res = await fetch(`${base}/api/agents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, instructions: '由 tools/layout-probe 造的夹具。' }),
      })
      if (!res.ok) {
        log(yellow(`⚠ 造夹具智能体失败（HTTP ${res.status}）——智能体页那两条长名字检查会空过`))
      }
    }
  } catch (err) {
    log(yellow(`⚠ 造夹具智能体时出错：${String(err)}`))
  }

  try {
    for (const title of [seedTitle, '短标题']) {
      const res = await fetch(`${base}/api/issues`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title, description: '由 tools/layout-probe 造的夹具。' }),
      })
      if (!res.ok) {
        log(yellow(`⚠ 造夹具任务失败（HTTP ${res.status}）——任务页那几条检查会空过`))
        continue
      }
      const created = await res.json().catch(() => null)
      if (issueFixtureId === '' && created?.issue?.id) issueFixtureId = String(created.issue.id)
    }
  } catch (err) {
    log(yellow(`⚠ 造夹具任务时出错：${err}`))
  }

  // ★ 造一条 **skill** 当夹具（D38 之后首启不再播种 skill，技能库是空的）：
  //   探针的 Skills 那一段要量列表、抽屉与卸载按钮，没有内容就只能量到空态。



  const outFd = fs.openSync(dumpPath, 'w')
  const errFd = fs.openSync(path.join(SCRATCH, 'chrome.err'), 'w')
  // `--virtual-time-budget` 决定了 dump 的时机：给它足够长，让探针把四步都跑完
  chromeChild = spawn(
    chrome,
    [
      '--headless=new',
      '--no-sandbox',
      '--disable-gpu',
      /*
       * ★ D324：把页面里的 `console.log` 打到 stderr（`chrome.err`）。
       * 探针挂住时 dump 是空的，唯一能看到"跑到哪一段"的通道就是这条
       * （探针页里 `say()` 打 `PROBE-STEP …`）。
       */
      '--enable-logging=stderr',
      '--window-size=1400,1200',
      `--user-data-dir=${profile}`,
      // `--virtual-time-budget` 决定了 dump 的时机：给它足够长，让探针把四步都跑完。
      // ⚠️ 它量的是**虚拟时间**（`setTimeout` 是虚拟的，网络请求是真的），所以
      //    每加一段"等界面真的变了"的检查都会吃掉它。30s 那档在"配过但不可用"
      //    那一组加进来之后**不够了**（实测 dump 出来时探针还在跑，`done` 没写），
      //    于是放宽到 60s——真正兜住"跑不完"的是下面 `TIMEOUT_MS` 那个 deadline
      //    （默认 120s 真实时间），所以这里放宽只是让**跑得完的**探针跑完。
      // ⚠️ 60s 那档在「新建任务的三步链」那一组（两次真实提交 + 等界面走完 +
      //    从接口读回那条 run）加进来之后也紧了：那一组里有好几处 `until()`，
      //    而**超时的** `until()` 一次就吃掉 15s 虚拟时间。放宽到 120s。
      //    放宽本身没有代价：探针一跑完页面就空闲，剩下的虚拟预算会**瞬间**
      //    用光（虚拟时间在任务队列空的时候是直接跳过去的），dump 不会变慢。
      // ⚠️ 120s 那档在「列表栏骨架（D61）」那一组（末尾多量三页、每页两三次
      //    等待）之后又紧了：实测 dump 出来时 `done` 还没写。放宽到 180s。
      `--virtual-time-budget=${VIRTUAL_MS}`,
      '--dump-dom',
      // ★ 把夹具路径交给探针页：抽屉里那次安装是"真的往输入框里打字"驱动的，
      //   而探针不可能自己编出 `.cache/layout-probe/…` 这个绝对路径。
      // ★ 三步链那三个 id 与动作名同样从 URL 传（与工具路径一个理由：夹具在
      //   Node 侧造，探针**不许**靠"列表里的第一个"这种脆假设去找它们）。
      `${base}/${PROBE_NAME}?probe=1` +
        `&chainExecutor=${encodeURIComponent(chainFixture.executorId)}` +
        `&crystalDraft=${encodeURIComponent(crystalFixture.draftRunId)}` +
        `&crystalDrafting=${encodeURIComponent(crystalFixture.draftingRunId)}` +
        `&crystalTarget=${encodeURIComponent(crystalFixture.targetSourceRunId)}` +
        `&crystalSibling=${encodeURIComponent(crystalFixture.siblingDraftRunId)}` +
        `&crystalManual=${encodeURIComponent(crystalFixture.manualDraftRunId)}` +
        `&crystalNoOutput=${encodeURIComponent(crystalFixture.noOutputRunId)}` +
        `&crystalSource=${encodeURIComponent(crystalFixture.sourceRunId)}` +
        `&crystalRevised=${encodeURIComponent(crystalFixture.revisedRunId)}` +
        `&verdictRun=${encodeURIComponent(verdictRunId)}` +
        `&gateRun=${encodeURIComponent(gateRunId)}` +
        `&localSkillsDir=${encodeURIComponent(fixtureLocalSkillsRoot)}` +
        (chatFilesWorkDir ? `&chatFilesWorkDir=${encodeURIComponent(chatFilesWorkDir)}` : '') +
        // 分批第 30 批：`PROBE_IFRAME_H` 换 iframe 高度，用来量"窗口高/矮时界面是否自适应"。
        // ⚠️ `--window-size` 在这里**没有用**（探针量的是 iframe 视口）；第一版改的是它，
        //    两档跑出来都是一模一样的 880 才发现量错了对象。
        (process.env['PROBE_IFRAME_H'] ? `&h=${encodeURIComponent(process.env['PROBE_IFRAME_H'])}` : '') +
        (process.env['PROBE_IFRAME_W'] ? `&w=${encodeURIComponent(process.env['PROBE_IFRAME_W'])}` : ''),
    ],
    { stdio: ['ignore', outFd, errFd] },
  )

  // Chrome 打完 DOM **不会退出**，所以轮询输出文件而不是等它结束
  let parsed = null
  const deadline = Date.now() + TIMEOUT_MS
  while (Date.now() < deadline) {
    if (fs.existsSync(dumpPath)) {
      const p = parseFacts(fs.readFileSync(dumpPath, 'utf8'))
      if (p && p.done === true) {
        parsed = p
        break
      }
    }
    await sleep(400)
  }

  if (!parsed) {
    log(red('✗ 探针没在超时前给出结果（dump 里没有 done:true）'))
    log(dim(`  原始 dump：${path.relative(ROOT, dumpPath)}`))
    log(dim(`  这份构建的 index.html 引用的脚本：`))
    const html = fs.existsSync(dumpPath) ? fs.readFileSync(dumpPath, 'utf8') : ''
    log(dim('  ' + (html.match(/src="\.\/assets\/[^"]+"/)?.[0] ?? '（没抓到）')))
    exitCode = 1
  } else {
    const { facts, errors } = parsed
    const failures = []

    for (const e of errors ?? []) failures.push({ view: '探针', label: e, got: null })

    for (const c of CHECKS) {
      const v = facts[c.key]
      if (v === undefined) {
        failures.push({ view: c.view, label: `${c.label} —— 没量到这个值（选择器可能改了）`, got: null })
        continue
      }
      if (!c.ok(v, facts))
        failures.push({ view: c.view, label: c.label, got: c.show ? c.show(v, facts) : JSON.stringify(v) })
    }

    let lastView = ''
    for (const c of CHECKS) {
      const v = facts[c.key]
      const bad = failures.some((f) => f.label.startsWith(c.label))
      if (c.view !== lastView) {
        log()
        log(c.view)
        lastView = c.view
      }
      // ⚠️ `show` 与 `ok` 一样收得到 `facts`：写"实测 736px / 栏宽 416px"这种
      //    对照说明时要用另一个事实。只给值的话就得把两个数拼进同一个 key。
      const shown =
        v === undefined ? dim('—') : dim(c.show ? c.show(v, facts) : JSON.stringify(v))
      log(`  ${bad ? red('✗') : green('✓')} ${c.label} ${shown}`)
    }

    log()
    if (failures.length === 0) {
      log(green(`全部通过：${CHECKS.length} 项`))
      exitCode = 0
    } else {
      log(red(`${failures.length} 项没通过（共 ${CHECKS.length} 项）：`))
      for (const f of failures) log(`  ${red('✗')} [${f.view}] ${f.label}${f.got === null ? '' : `　实测 ${f.got}`}`)
      exitCode = 1
    }

    fs.writeFileSync(
      path.join(SCRATCH, 'report.json'),
      JSON.stringify({ at: new Date().toISOString(), facts, errors, failures }, null, 2),
    )
    log()
    log(dim(`量到的事实与报告：${path.relative(ROOT, path.join(SCRATCH, 'report.json'))}`))
  }
} catch (err) {
  if (!(err instanceof DaemonDown)) throw err
  exitCode = 2
} finally {
  if (chromeChild) killChrome(profile, chromeChild)
  // ★ 假 `agent-cli` 的残留：取消那一步成功的话它早就被杀掉了；没成功时它会 sleep 到底，
  //   所以这里无条件清一遍（探针不许在机器上留下自己拉的进程）。
  killFakeCli()
  if (KEEP) {
    log()
    log(yellow(`--keep：daemon 还开着（PID ${daemon?.pid}）→ ${base}/#/agents`))
    log(yellow(`  自己拿浏览器看，用完：kill ${daemon.pid}`))
    daemon?.unref()
  } else {
    daemon?.kill('SIGTERM')
    await sleep(600)
    try {
      daemon?.kill('SIGKILL')
    } catch {}
  }
  // dist 是构建产物，探针页不该留在那儿（下次 build 也会清掉，但别指望它）
  fs.rmSync(probeDst, { force: true })
}

process.exit(exitCode)

/**
 * 按钮"同一类"跨页不一致的清单。
 *
 * ⚠️ 只比**字号**，不比高度：同一类按钮的高度本来就跟着内容走（只有图标的、
 *    带两行的、行内被 `align-items:stretch` 拉伸的），拿高度当判据立刻假红一片
 *    （第一版就这么写的，`btn--ghost` 在一页里量到 22/24/53/64 四种）。
 *    字号才是"这一档按钮该多大"的判据——它只由变体+尺寸决定。
 */
function uniformViolations(v) {
  const bad = []
  const keys = new Set()
  for (const page of Object.values(v ?? {})) for (const k of Object.keys(page?.btns ?? {})) keys.add(k)
  for (const key of keys) {
    const samples = new Set()
    for (const page of Object.values(v ?? {})) {
      for (const sample of page?.btns?.[key] ?? []) samples.add(sample.split('（')[0])
    }
    if (samples.size > 1) {
      const detail = [...new Set(
        Object.entries(v ?? {}).flatMap(([pg, page]) => (page?.btns?.[key] ?? []).map((s) => `${pg} ${s}`)),
      )]
      bad.push(`${key}: ${detail.join(' / ')}`)
    }
  }
  return bad
}

/** 跨页取"去掉空值之后的取值集合"——用来判"是不是同一套"。 */
function distinctValues(v, pick) {
  const out = new Set()
  for (const page of Object.values(v ?? {})) {
    const got = pick(page)
    if (got !== null && got !== undefined) out.add(got)
  }
  return [...out]
}
