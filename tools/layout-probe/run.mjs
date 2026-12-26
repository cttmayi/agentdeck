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
//   "任务内容 + 执行者"，那三个夹具没有任何界面需要它们了 ⇒ 一起删。留下这一个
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
/*
 * ⚠️ D333：这里原来还有第 6 页 `crystallize`（沉淀页）。那一页整条退场 ⇒ 采样表少一页。
 * 这张表叫"要求一致的页"，所以**删页必须同时删这一项**，否则跨页对比会去量一个不存在的地址。
 */
const LIST_PAGES = ['chat', 'tasks', 'agents', 'schedules', 'workflows']

const CHECKS = [
  // ══════════════════════════════════════════════════════════════════
  // 新建任务：任务内容 ⇒ 执行者 ⇒ 只读摘要 ⇒ 提交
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
    label: '前提：新建任务页打开了（`#/tasks/new` 有「执行者」那张卡片）',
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
    label: '★「任务内容」在「执行者」**上面**（先写任务、再选执行者；顺序反过来就成了“先指派一个不认识任务的人”）',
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
    label: '★ 那张卡片的标题是「执行者」（任务内容 + 执行者 = 这一页的全部输入）',
    ok: (v) => v === '执行者',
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
      '这一页只填任务内容 + 选执行者（「这次怎么走」不再有第二个入口）',
    ok: (v) =>
      !!v && v['两档切换'] === 0 && v['三步链'] === 0 && v['动作选择器'] === 0 && v['勾选框'] === 0,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '新建任务',
    key: 'newtask.agentSelectCount',
    label: '★★ 「执行者」里**恰好一个下拉**（组那一档退场之后不该还有第二个——两个下拉 = 两种执行入口，必然分叉）',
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
      '★★★ 「执行者」里只有能接活的：**没有置灰项**、内置「助手」带「（内置）」标识、' +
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
    key: 'newtask.executorGroups',
    label:
      '★★ 「执行者」里**每个选项都待在有名字的分组里**（智能体 / 编排两组平级；只给其中一组加分组名会被这条抓住）',
    ok: (v) =>
      Array.isArray(v) &&
      v.length >= 1 &&
      v.every((g) => typeof g.label === 'string' && g.label !== '') &&
      v.some((g) => g.a >= 2) &&
      // 有编排就得有"编排那一组"（没有编排时不强求）
      (v.every((g) => g.w === 0) || v.some((g) => g.w > 0)),
    show: (v) =>
      Array.isArray(v)
        ? v.map((g) => `${g.label}(人${String(g.a)}/编排${String(g.w)})`).join('　')
        : String(v),
  },
  {
    view: '新建任务',
    key: 'newtask.optionValueShape',
    label:
      '★★ 「执行者」的选项值**都是复合值**（`a:<智能体 id>` / `w:<编排 id>`）——D384 之后同一个下拉里既有又有，前缀是"选的是人还是编排"的唯一区分',
    ok: (v) => !!v && v.bad.length === 0 && v.a >= 2,
    show: (v) =>
      v ? `人 ${String(v.a)} · 编排 ${String(v.w)} · 没前缀的 ${JSON.stringify(v.bad)}` : '没量到',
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
    key: 'agents.skillBoxLongList',
    label:
      '★★★ 装了很多条技能的智能体（夹具造 30 条）打开时：技能框**不冒出自己那一格**、独有技能列表**自己滚**、页面不横向溢出——原来 60 条技能会把右边一栏直接撑出界面（D514）',
    ok: (v) => !!v && v.ok === true,
    show: (v) => (v === null || typeof v !== 'object' ? String(v) : JSON.stringify(v)),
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
      '技能那一格**不给候选清单**（只读态只列它挂着的：这一轮的夹具内置智能体没挂共享技能，' +
      '所以共享段是空的——那是事实不是缩水；独有技能有就照旧列出来），' +
      '记忆的开关/写入口/行内改删都还在原位只是锁住；而**自建仍然能改**（D448）',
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
      /*
       * ★★ D448（"挂载的技能"两段并成一段、只读态只列它挂着的）：原来这里硬要求
       *   "锁着的勾选框 ≥ 1 且全灰"——那条在**它本来就没挂共享技能**的内置智能体上
       *   会红（它的技能是 `agents/<id>/skills/` 那一档，在「独有技能」那一段）。
       *   现在判"这一格有没有货"：共享段有就锁着，没有就由独有技能行撑着，总数 ≥ 1；
       *   **不缩水**这个意图没变（不许把信息藏起来），只是真相换了个形状。
       */
      v.skillCellNoCandidates === true &&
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
          `置顶全灰 ${String(v.memPinDisabled)}　技能格不给候选 ${String(v.skillCellNoCandidates)}` +
          `（共享 ${String(v.skillBoxes)} / 独有 ${String(v.exclusiveRows)}）` +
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
    label:
      '★★★ 任务页栏头有「放弃/恢复」和「删除任务」两颗操作，并与顶栏共用同一条工具条' +
      '（同轨道、同高、每格同高）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      v.hasAbandon === true &&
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
    /**
     * ★ D459（使用者："默认进入页面展开第一级，但如果第一级没有内容，默认不展开"）：
     *   默认态现在是**按数据算**的（一级有内容才展开），而夹具的任务都是刚刚创建的
     *   ⇒ 这一组的默认态仍然是展开，这条判据照旧量"点一下会折叠"（意图没变）。
     *   "一级为空则默认收拢"那条在探针里造不出数据（要 3 天前的任务），由纯函数单测
     *   `defaultGroupOpen` 钉着。
     */
    label: '★ 组头点击折叠（aria-expanded true→false；夹具任务都在 3 天内 ⇒ 默认展开——D459）',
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
    key: 'tasks.timelinePresent',
    label: '★ 任务详情主区是聊天式时间线（可滚动），不再回到旧的 run 切换视图',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.neverRunDescription',
    label: '★ 从没跑过的任务：时间线不伪造 run，只显示任务说明',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.timelineRuns',
    label: '★ 有 run 的任务：每轮都有输入与元信息，终态轮次有「查看过程」入口',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.processViewer',
    label: '★ 点「查看过程」会打开固定定位的全屏浮层，并让完整日志真的有高度',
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
    key: 'chat.independentScroll',
    label:
      '★★★ 聊天流按对话独立保存滚动位置和贴底状态：首次打开在底部，A/B 来回切换各自恢复，B 贴底后切回 A 不会把 A 带到别处',
    ok: (v) =>
      !!v &&
      v['可滚'] === true &&
      v['首次打开B在底部'] === true &&
      v['切回A恢复位置'] === true &&
      v['切回B恢复位置'] === true &&
      v['B贴底操作成功'] === true &&
      v['B贴底后不把A带走'] === true &&
      v['切回B仍贴底'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '聊天',
    key: 'chat.whoBesideBubble',
    /**
     * ★★★ D350（使用者："聊天页的『你』，和气泡高度对齐吧，这样紧凑些"）：
     *   **说的人那一格与气泡同一行**——贴气泡左侧、与气泡**首行**对齐。
     *
     * 为什么这条判据要量三样（而不是"标签在气泡左边"一样）：改紧很容易改坏成
     * 「标签还在上一行、只是间距变小」（看着更挤，但高度没省）或者「标签被 flex
     * 压成 0 宽 / 跑到气泡右边」。三条合起来才等于使用者要的那个形状。
     * 意图沿革：这条之前**没有任何判据**盯着那条小字（它在气泡上方单独一行，
     * 谁都没量）。D350 把它改成同行之后才补上——不是"删了一条旧判据"，是补一条新的。
     */
    label:
      '★★★ 聊天页的「你」与气泡**同一行**：贴气泡左侧、与气泡首行对齐（不再单独占一行）——紧凑（D350）',
    ok: (v) =>
      !!v &&
      v['同一行'] === true &&
      v['在气泡左侧'] === true &&
      v['首行对齐差'] <= 2.5 &&
      v['与气泡间隔'] > 0,
    show: (v) =>
      v === null
        ? 'null（没有使用者气泡可量）'
        : `标签「${String(v['标签'])}」、同一行 ${String(v['同一行'])}、在左侧 ${String(
            v['在气泡左侧'],
          )}、首行差 ${String(v['首行对齐差'])}px、间隔 ${String(v['与气泡间隔'])}px`,
  },
  {
    view: '聊天',
    key: 'chat.turnDetailModal',
    /**
     * ★★★ D351（使用者："CLI 的答复目前只显示最后的结果，我想在气泡中增加一个点击按钮，
     *   可以弹出显示来让用户查看细节"）：入口在**气泡上方那行元信息**里，点开是这一轮
     *   run 的完整流水。
     *
     * 四条一起量：按钮在元信息行且**不在气泡里** / 点开真的开 / 里面有这一轮的历史
     * （文字行 + 终态行：说明从 `since=-1` 补发到末尾了）/ 能关掉。
     * ⚠️ 不量"有工具调用行"：夹具的假 CLI 在聊天里只吐一段文字，量它只会量到 0
     *   ——那种判据看着很严格，实际上恒为假，等于没量。
     */
    label:
      '★★★ 气泡上方那行元信息里有「过程」→ 点开弹窗看到这一轮的完整流水（历史补到末尾、不是空窗），能关掉（D351）',
    ok: (v) =>
      !!v &&
      v['在元信息行'] === true &&
      v['打开了'] === true &&
      v['行数'] > 0 &&
      v['文字行'] > 0 &&
      v['结束行'] > 0 &&
      v['空态'] === false &&
      v['关掉了'] === true,
    show: (v) =>
      v === null
        ? 'null（页面上没有跑完的轮次可点）'
        : `按钮「${String(v['按钮'])}」· ${String(v['行数'])} 行（文字 ${String(
            v['文字行'],
          )} / 工具 ${String(v['工具行'])} / 终态 ${String(v['结束行'])}）· 打开 ${String(
            v['打开了'],
          )} · 关掉 ${String(v['关掉了'])}`,
  },
  {
    view: '聊天',
    key: 'chat.turnDetailSize',
    /**
     * ★★★ D352（使用者："框小了，宽高有要放大，要有利于阅读"）：「过程」弹窗要**占够地方**。
     *
     * 为什么量比值不量像素：探针的 iframe 是 1280×880，真机窗口不一样——写死"宽 ≥ 1200px"
     * 在别的窗口上就是假绿（这个仓库吃过一次"量错了对象"的亏，见 D69.12 那段注释）。
     * 三条判据对应的正是"读起来累"的三种样子：太窄（长命令与输出全折行）、太矮（一屏
     * 十几行，翻页比读累）、以及**溢出**（框大到超过视口 ⇒ 头或脚被切掉、双滚动条）。
     *
     * ⚠️ D354（使用者："现在太大了，调整正常些"）：上一版钉的是"宽 ≥ 95% 占满视口"，
     *   而 92vh×98vw 铺得太满、像换了一页。现在**两头都钉**：宽度有下限（别又变小）
     *   也有上限（别又铺满）——只钉一头的话，两次反馈会来回摆。
     */
    label:
      '★★★ 「过程」弹窗**够大但留边**：宽在视口的 80%–92%、日志区高 ≥ 68%，且不溢出（≤ 94%）（D352 立、D354 调）',
    ok: (v) =>
      !!v &&
      v['弹窗有full档'] === true &&
      v['视口宽'] > 0 &&
      v['弹窗宽'] >= v['视口宽'] * 0.8 &&
      v['弹窗宽'] <= v['视口宽'] * 0.92 &&
      v['日志区高'] >= v['视口高'] * 0.68 &&
      v['弹窗高'] <= v['视口高'] * 0.94,
    show: (v) =>
      v === null
        ? 'null（没开出弹窗，量不到）'
        : `视口 ${String(v['视口宽'])}×${String(v['视口高'])}、弹窗 ${String(v['弹窗宽'])}×${String(
            v['弹窗高'],
          )}（${String(v['弹窗有full档'] ? 'full' : '不是 full')}）、日志区 ${String(
            v['日志区宽'],
          )}×${String(v['日志区高'])}`,
  },
  {
    view: '聊天',
    key: 'chat.turnDetailGrowsWithWindow',
    /**
     * ★★★ D353（使用者："感觉还是很小呢，高度大约只有整屏的（50%），你检查一下呢"）：
     *   **框的高低要跟着窗口走**，不能被一个固定上限卡住。
     *
     * 坏的那一版是 `min(76vh, 46rem)`：46rem（736px）在任何高于 968px 的窗口里都先到，
     * 于是 1500 高的窗口里弹窗只有 ~55%——"窗口越大越显小"。这一条把窗口临时拉到
     * 1500 高再量，就是要让那个上限露出来（默认 880 高的窗口里两种写法差不出 20px，
     * 量了也是假绿）。
     */
    label:
      '★★★ 窗口拉高到 1500 时，「过程」弹窗与日志区跟着长（≥ 视口的 80% / 72%）——高度跟视口走，不是被固定上限卡住（D353）',
    ok: (v) =>
      !!v &&
      v['高窗_视口高'] >= 1400 &&
      v['高窗_弹窗高'] >= v['高窗_视口高'] * 0.8 &&
      v['高窗_日志区高'] >= v['高窗_视口高'] * 0.72,
    show: (v) =>
      v === null
        ? 'null（没开出弹窗，量不到）'
        : `高窗视口 ${String(v['高窗_视口高'])}、弹窗 ${String(v['高窗_弹窗高'])}、日志区 ${String(
            v['高窗_日志区高'],
          )}`,
  },
  {
    view: '聊天',
    key: 'chat.turnDetailCompact',
    /**
     * ★★★ D355（使用者："你帮忙审视一下，当前哪些过程显示是必要的，我想尝试精简一些"）：
     *   **一次工具调用 = 一行、一条工具输出 = 一行、平台记录默认收起（可展开）**。
     *
     * 为什么要量行高而不是文本长度：文本长度只能证明"截断了"，证明不了"没有换行铺开"。
     * 一行的高度 ≈ 20px（`.log` 的 `--fs-xs` + 1.55），折成两行就是 40px 上下，
     * 阈值 30px 正好卡在两者之间。这条判据在改坏时（把 `pre` 换行放回来）会立刻红。
     */
    label:
      '★★★ 过程里**一次工具调用 / 一条工具输出各占一行**（行高 ≤ 30px、摘要含命令本身而不是 JSON 片段、超长时由 `.ellipsis` 视觉截断而不是按字数硬切），平台记录默认收起、点一下能显示（D355/D356/D447）',
    ok: (v) =>
      !!v &&
      v['工具行'] >= 1 &&
      v['工具行高'] > 0 &&
      v['工具行高'] <= 30 &&
      v['输出行高'] > 0 &&
      v['输出行高'] <= 30 &&
      String(v['工具摘要']).length >= 10 &&
      /*
       * ★★ D447：这里原来钉"摘要 ≤ 61 字"——那个 60 字是 JS 的硬截断，使用者嫌末尾多个
       *   '…' 之后改成了 CSS 省略号（`oneLine` 不再截字符，框窄了由全局 `.ellipsis` 截）。
       *   所以**字数上限这条判据撤了**（它测的是旧实现），"没铺开"由上面的行高 ≤ 30 保证；
       *   "只用 `.ellipsis` 一种写法"由 `tests/ui-style.test.ts`（D190）钉着。
       *   ⚠️ 顺手记一个边界：在这个过程弹窗里量不到有效盒子（实测 0 宽），所以
       *      "框比文字窄"这条路**量不了**，别在这里加一个看着像真的假判据。
       */
      /* ★ D356：摘要不许是纯结构符号（`{` 那种）——真机上"只显示一个花括号"就是这么来的 */
      !/^[{}[\]]+$/.test(String(v['工具摘要']).trim()) &&
      /*
       * ★★ D356 的第二半（反证时补上的）：摘要里得**能看到命令本身**。
       *   只钉"不是纯符号"是不够的——把摘要改回"格式化 JSON 的第二行"时，量到的是
       *   `"type": "commandExecution",`：既不是纯符号、长度也够，**仍然什么信息都没有**。
       *   夹具的命令里有「探针」两个字，摘要取对了必然包含它。
       */
      String(v['工具摘要']).includes('探针') &&
      String(v['平台按钮']).length > 0 &&
      v['展开后行数'] > v['收起时行数'],
    show: (v) =>
      v === null
        ? 'null（没开出弹窗，量不到）'
        : `工具行高 ${String(v['工具行高'])}px（摘要「${String(v['工具摘要'])}」）、输出行高 ${String(
            v['输出行高'],
          )}px、${String(v['平台按钮'])}：${String(v['收起时行数'])} → ${String(v['展开后行数'])} 行`,
  },
  {
    view: '聊天',
    key: 'chat.turnDetailTextFold',
    /**
     * ★★★ D364（使用者对着一条 run 的第 18 行说："可以增加展开功能吗"）：
     *   **正文行（agent 的回复）太长时默认折叠，点「展开全文」看全部**。
     *
     * 为什么要它：一次 run 里 agent 的每次回复都是一整段，全展开时"过程"被正文淹没，
     * 工具调用与帧摘要反而看不见——而"过程"要的是骨架，正文在上面的气泡里已经有了。
     */
    label:
      '★★★ 过程弹窗里**正文太长默认折叠**、点「展开全文」看全部（D364）',
    ok: (v) =>
      !!v && v['有正文折叠'] === true && v['展开后正文长'] > v['折叠时正文长'],
    show: (v) =>
      v === null
        ? 'null（没开出弹窗，量不到）'
        : `折叠按钮 ${String(v['有正文折叠'])}、折叠时 ${String(v['折叠时正文长'])} 字 → 展开后 ${String(v['展开后正文长'])} 字`,
  },
  {
    view: '聊天',
    key: 'chat.turnDetailRowNumbers',
    /**
     * ★★ D370（使用者："隐藏平台显示记录后，行数重新计算"）：
     *   左列的数字是**当前显示的第几行**（1 起、连续），不是消息流里的 `seq`。
     *   隐藏平台记录后仍用原始 seq 会留下一串空洞（0、1、2、7、8、12…），
     *   而人在"过程"里说"第几行"指的就是眼前这个列表。
     *   ⚠️ 原始序号仍留在 `title` 上——要与磁盘那份 jsonl 对照时还找得到。
     */
    label:
      '★★ 过程弹窗左列的序号 = **当前显示的第几行**（1 起、连续，隐藏平台记录后不留空洞）；原始 seq 在 title 上（D370）',
    ok: (v) => !!v && v['序号连续'] === true && v['原始序号在title'] === true,
    show: (v) =>
      v === null ? 'null（没开出弹窗，量不到）' : `连续 ${String(v['序号连续'])}、title 带原始序号 ${String(v['原始序号在title'])}`,
  },
  {
    view: '聊天',
    key: 'chat.turnDetailButtonPlace',
    /**
     * ★★★ D371（使用者："过程中的 command 有个显示不合理：展开按钮在右侧，展开后
     *   收起按钮跑到左侧最下，不合理；位置要保持在右侧最上的位置，方便用户操作"）。
     *
     * 判据量**同一个按钮在收起与展开两态下的位置**：
     *   · `靠右`（行右边缘 − 按钮右边缘）两态都必须 ≤ 16px（贴在右侧）；
     *   · `离顶`（按钮上边缘 − 行上边缘）两态都必须 ≤ 8px（停在顶部，不往下掉）。
     * 原来是"正文 `pre` 排在按钮前面"，`pre` 独占整行 ⇒ 按钮被挤到下一行行首（左下）。
     */
    label:
      '★★★ 过程里的「展开 / 收起」按钮**位置不动**：收起与展开都在这一行的**右上**（贴右、贴顶）（D371）',
    ok: (v) => {
      if (!v || !v['收起时按钮'] || !v['展开后按钮']) return false
      const near = (p, right, top) => p['靠右'] <= right && p['离顶'] <= top
      return near(v['收起时按钮'], 16, 8) && near(v['展开后按钮'], 16, 8)
    },
    show: (v) =>
      v === null
        ? 'null（没开出弹窗，量不到）'
        : `收起 ${JSON.stringify(v['收起时按钮'])} · 展开 ${JSON.stringify(v['展开后按钮'])}`,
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
      + '岗位名（中文）/ 配套技能与指令字数、没有错、可生成；工作目录里同时有平台写的 material/（写法资料）；'
      + '★★ D536：meta 里还要有"支持文件 N 个"与"自带 subagent 定义 N 个（…）"这两个事实',
    ok: (v) =>
      !!v &&
      v['卡片在'] === true &&
      String(v['标题']).includes('会议纪要助理') &&
      String(v['元信息']).includes('meeting-notes-format') &&
      // ★★ D536：卡片 meta 里要有"真相"——技能几条 / 支持文件多少个 / 自带定义哪几个
      String(v['元信息']).includes('支持文件') &&
      String(v['元信息']).includes('自带 subagent 定义') &&
      (v['候选']?.['子代理'] ?? []).includes('meeting-clerk.toml') &&
      (v['候选']?.['支持文件数'] ?? 0) > 0 &&
      // ★★ D536：候选接口只发"卡片视图"——技能正文与支持文件内容不许过网
      //   （一条从仓库搬来的技能可能带几百 KB 语料，5 MB 的对话详情没人要）
      v['候选']?.['正文未过网'] === true &&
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
   * ③ 主按钮提供可点的「让助手修」；④ 原因真的列在卡片上。
   */
  {
    view: '聊天',
    key: 'chat.skCandidateBlocked',
    label:
      '★★★ 有**确定错**的候选（目录名大写、不合 kebab）：卡片照样画出来，标题写「还收不了」，' +
      '主按钮提供可点的「让助手修」，原因完整列在卡片上',
    ok: (v) =>
      !!v &&
      v['两张卡'] === true &&
      v['收不了那行'] === true &&
      v['可修复'] === true &&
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
    key: 'tasks.workbenchPresent',
    label: '★ 看板模式进入智能体工作台（不是旧的列看板）',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.workbenchGroups',
    label: '★ 工作台按「需要你处理 / 进行中 / 已完成」分段，当前夹具进入进行中',
    ok: (v) => Array.isArray(v) && v.includes('进行中'),
    show: (v) => (Array.isArray(v) ? v.join(' | ') : String(v)),
  },
  {
    view: '任务',
    key: 'tasks.workbenchCardCount',
    label: '★ 工作台把任务渲染成卡片（不是旧列看板方块）',
    ok: (v) => typeof v === 'number' && v > 0,
  },
  {
    view: '任务',
    key: 'tasks.workbenchSearch',
    label: '★ 工作台工具条带任务/智能体搜索框',
    ok: (v) => v === true,
  },
  {
    view: '任务',
    key: 'tasks.workbenchCardIdentity',
    label: '★ 卡片有头像、智能体/来源副标题和状态点',
    ok: (v) => v === true,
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
     *   ⚠️ D349 起这一格**默认不显示**（使用者："这些标签可以默认不显示吗，改成用 --debug
     *   标志启用"）⇒ 本探针的 daemon 带 `--debug` 起（见 `startDaemonArgs` 那一段），
     *   量的就是调试模式下的样子。
     *   判据四条：行里有 / 栏头里有 / 显示的是**后 8 位**（前缀是时间，同一秒会撞）/
     *   `title` 与 `data-entity-id` 都是**完整 id**（点了复制的是它）。
     */
    label:
      '★★★ 任务/聊天的列表行与详情栏头都有短 id（后 8 位、可点复制完整 id）——说一个 id 就能定位；D289 立、D349 改成默认不显示、只在带 --debug 起 daemon 时显示',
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
  /*
   * ⚠️ D430：这里原来有一条 `ids.skillsShortId`（"技能列表的每一行都有短 id"，
   *   D296 立的规矩）。使用者说"技能不需要短码（就是 这个 01M6KJ2JE0YETQ0WFNWYKWGVNX）"
   *   ⇒ 技能页的 `EntityId` 整块删了，这条判据与它的事实一起删（一个不存在的界面
   *   元素没法"仍然被钉住"）。替代它的是 `skills.rowLines`：那条现在正面量
   *   "整张主表里一个短码都没有"。
   */
  {
    view: '智能体',
    key: 'ids.agentShortId',
    /**
     * ★ D298：智能体页的短 id（使用者拍板"按同类一致处理"）。**只放栏头副题**：
     *   列表行那份副信息已经挤了四样（指令摘要 / 技能数 / 记忆数 / runtimeKey）。
     */
    label:
      '★★★ 智能体详情栏头的副题里有短 id（后 8 位、点一下复制完整 id）——与另外五页同一规矩；D349：默认不显示、只在 --debug 时显示（D298）',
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
      '★★★ 编排定义的列表行与栏头副题都有短 id（后 8 位、点一下复制完整 id）；D349：默认不显示、只在 --debug 时显示（D296）',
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
    key: 'style.workbenchCard',
    /**
     * 工作台卡片是已确认 Demo 的主视觉：白底、1px 线、12px 圆角、15/15/13 内边距。
     * 判据直接钉住实际计算样式，避免以后只剩功能、视觉又退回普通列表块。
     */
    label:
      '★★ 工作台卡片保持 Demo 的白底、描边、12px 圆角和 15/15/13 内边距',
    ok: (v) =>
      !!v &&
      v.classes.includes('workbench-card') &&
      v.bg === 'rgb(255, 255, 255)' &&
      v.borderColor === 'rgb(210, 216, 225)' &&
      v.radius === '12px' &&
      v.padding === '15px 15px 13px',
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

  // ── Skills：本机目录里的技能（D426）──
  // ══════════════════════════════════════════════════════════════════
  // 「列表下方那一段」：看得见 ⇒ 可以设定看哪些目录 ⇒ 能收编进库 ⇒ 能挂给智能体
  // ══════════════════════════════════════════════════════════════════
  //
  // ★★ D426 使用者三句话定了这一段（原来是安装面板里的「从本地安装」页签，那条整条删了）：
  //    · 「技能列表可以看到 ~/.agents/skills 下的 skill」⇒ 那一段在**主列表下方**，
  //      所以判据的宿主是 `[data-local-skills]`，不再是安装面板里的页签；
  //    · 「可以设定可以看到哪些目录」⇒ 段头那几个目录勾（写进 `hiddenSkillDirs`）；
  //    · 「智能体选择到这 3 个目录的 skill 后，自动复制到 .agentdeck 目录中
  //      （这样可以防止被删除）」⇒ 逐条「安装」；智能体页勾选后**保存时**收编。
  //
  // ⚠️ 旧的那一族（页签在场 / 按目录折叠 / 组里带路径 / 组里没有勾选框 / 空目录说
  //    "里面没有技能" / 目录读不了要报）宿主全没了（页签与分组一起删的），所以整族删掉。
  //    其中**意图仍然成立**的两条重新落在新宿主上：路径要写得出来（改成逐行写自己的
  //    目录）、跳过的东西要带原因（`skills.localSkipNote`）。这是"判据跟着意图走"，
  //    不是把判据减了。
  //
  // ⚠️ 夹具目录由 `--skill-scan-dirs` 指到 `.cache/layout-probe/fixture-skill-dirs`
  //    （见 run.mjs）：探针**不许**依赖跑探针那台机器上恰好装了什么，也不许写真实家目录。
  {
    view: '技能',
    key: 'skills.localPanelButtonFound',
    label: '前提：Skills 页顶栏那颗「安装技能」在（安装面板是另一件事——它还在；'
      + '「从本地安装」不再是它里面的页签了）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.localSectionFound',
    label: '★★★ 列表下方有「本机目录里的技能」那一段（D426 起它是这些技能的唯一入口；'
      + '找不到它，下面这一族全空过）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.localSectionRows',
    /**
     * 意图：这一段列出来的就是**接口说能装的那些**，一条不多一条不少。
     * 为什么按名字逐条比而不是只比个数：个数对上而名字错位（比如把"删除"按钮挂错行）
     * 时个数一样绿；名字 + 它自己那格的目录一起比才看得出"行与数据对不对得上"。
     */
    label: '★★★ 段里的行 = 接口给的条目（名字逐条对上），且**每一行都写出它自己的目录**',
    ok: (v, f) =>
      !!v &&
      Array.isArray(v['界面']) &&
      Array.isArray(v['接口']) &&
      v['界面'].length === v['接口'].length &&
      v['界面'].every((n, i) => n === v['接口'][i]) &&
      Array.isArray(v['目录']) &&
      v['目录'].length === v['界面'].length &&
      v['目录'].every((d) => typeof d === 'string' && d.length > 0),
    show: (v, f) =>
      v === null || v === undefined
        ? 'null'
        : `界面 ${JSON.stringify(v['界面'])}　接口 ${JSON.stringify(v['接口'])}　目录 ${
            JSON.stringify(v['目录'])
          }`,
  },
  {
    view: '技能',
    key: 'skills.localRowsAllHaveInstallButton',
    label: '★★★ **每一条**都有自己的「安装」（不是整目录一键装——那会把使用者还没看过的也一起装进来）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.localDirSwitches',
    /**
     * 意图（使用者原话「可以设定可以看到哪些目录」）：**存在的**候选目录各有一个开关，
     * 默认全开（= 老行为）。
     * ★★ D434（使用者："觉得如果没有 ~/.agents/skills 也会有错误提示，是这样的吗"）：
     *   **不存在的候选不给开关**（没有东西可看，开关也没意义；它哪天出现了，下一次扫描
     *   就把开关带回来）。所以判据从"三个 id 都在"改成"界面上的开关 == 接口里存在的那些"
     *   ——夹具里 `agents` 故意不存在，正好把这一条量实。
     * ⚠️ 看的是 id（标题会跟着语言变，id 不会）。
     */
    label:
      '★★★ 段头有**每个存在的候选目录一个开关**（夹具里 claude / codex；不存在的那个没有开关），且默认全勾着',
    ok: (v) =>
      !!v &&
      Array.isArray(v['开关']) &&
      Array.isArray(v['接口存在']) &&
      // 界面上的开关与接口里"存在"的那批**逐项一致**（不多、不少）
      v['开关'].length === v['接口存在'].length &&
      v['接口存在'].every((id) => v['开关'].includes(id)) &&
      Array.isArray(v['勾着']) &&
      v['勾着'].every((b) => b === true),
    show: (v, f) =>
      v === null || v === undefined
        ? 'null'
        : `开关 ${JSON.stringify(v['开关'])}　接口存在 ${JSON.stringify(v['接口存在'])}　勾着 ${JSON.stringify(v['勾着'])}`,
  },
  {
    view: '技能',
    key: 'skills.localMissingDir',
    /**
     * ★★★ D434（使用者："觉得如果没有 ~/.agents/skills 也会有错误提示，是这样的吗"）。
     *
     * 夹具里第三个候选（`agents`）**故意不存在**——这正是"一台只用 Claude / Codex 的
     * 机器"的形状。量四件：
     *   ① 接口里它 `exists: false`；
     *   ② 接口里它 **`error: null`**（"不存在"不是错误——这是这次改的核心）；
     *   ③ 界面上**没有它的开关**（开关只给存在的目录画）；
     *   ④ 整个本机目录那一段**一条警告都没有**（原来这一条会弹
     *      「这个目录读不了：…（目录不存在或读不了：…）」，而且没有开关能关掉它）。
     * ⚠️ 2 与 4 是同一个病的两面：①③ 是"看不见"，②④ 是"不喊"。只量 ①③ 会漏掉
     *    "接口其实还在把它当错误报"（那同样错，只是错法不同）。
     */
    label:
      '★★★ 不存在的候选目录：接口 `exists:false` / **`error:null`**、界面**没有开关**、' +
      '那一段**一条警告都没有**（D434：不存在不是错误）',
    ok: (v) =>
      !!v &&
      Array.isArray(v['接口不存在']) &&
      v['接口不存在'].includes('agents') &&
      Array.isArray(v['不存在的候选报错了吗']) &&
      v['不存在的候选报错了吗'].every((e) => e === null) &&
      Array.isArray(v['开关']) &&
      !v['开关'].includes('agents') &&
      v['界面上的警告条数'] === 0,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.localMergeNewest',
    /**
     * ★★★ 使用者定："同名在两处 ⇒ 合成一行，**装最近改过的那一份**"。
     *
     * 量三件：只有一行；那一行写的目录 = 接口算出来的首选（`skills[].dir`，即 mtime 最新的）；
     * 另一份仍然被说出来（"另有 N 个目录里也有"）——不然使用者以为只有一份。
     * ⚠️ D431：那句提示从**可见的第二行**挪进了目录格的 `title`（行高要一行），所以
     *    现在读 `title`；"另一份被说出来"这个意图一个字没变。
     * ⚠️ 期望值从**接口**取，不从夹具的路径硬编码：`preferred` 的规则只有 daemon 一处，
     *    探针这儿再算一遍就等于第二处规则。
     */
    label: '★★★ 同名跨目录 ⇒ **合成一行**，且装的是**最近改过的那一份**（另一端写在"另有 N 个目录里也有"）',
    ok: (v) =>
      !!v &&
      v['同名行数'] === 1 &&
      typeof v['界面指的目录'] === 'string' &&
      v['界面指的目录'] === v['接口首选'] &&
      typeof v['另有提示'] === 'string' &&
      v['另有提示'].includes('另有'),
    show: (v) =>
      v === null || v === undefined
        ? 'null'
        : `同名行数 ${String(v['同名行数'])}　界面 ${String(v['界面指的目录'])}　接口首选 ${String(v['接口首选'])}　另有：${String(v['另有提示'])}`,
  },
  {
    view: '技能',
    key: 'skills.localSkipNote',
    /**
     * ★ 看到了却没当成技能的东西要**带原因**说出来——否则就是"少了一个"，
     *   还会让人去查权限、查扫描是不是坏了。
     * ★★ D433：但**符号链接那一种不说**（使用者："如下这样的错误不需要显示"）：
     *   "不跟符号链接"是我们的规矩，不是使用者的目录坏了。这一条由下面的
     *   `skills.localSkipFilter` 正面量（这里只要求"还有话说"）。
     */
    label: '★ 看到了却没当成技能的东西要**带原因**说出来（没有 SKILL.md / 版本库目录…）'
      + '——否则就是"少了一个"，还会让人去查权限、查扫描是不是坏了',
    ok: (v) => typeof v === 'string' && v.length > 0 && v.includes('跳过'),
    show: (v) => `${String(v)}`,
  },
  {
    view: '技能',
    key: 'skills.localSkipFilter',
    /**
     * ★★★ D433（使用者："如下这样的错误不需要显示 / 跳过：baoyu-markdown-to-html
     *   （符号链接，未跟随）"）。
     *
     * 量的是**"接口里有、界面上没有"这个组合**（只看界面会漏掉"接口其实也没报"）：
     *   ① 接口的 `skipped` 里**有** `kind: 'symlink'` 那一条（数据没丢，CLI / 以后的界面
     *      想说实话时还在）；
     *   ② 界面上那一行里**不提**"符号链接"；
     *   ③ 同一行里**照样说**"没有 SKILL.md"那一条——滤掉的只是符号链接，不是把所有
     *      "跳过"都抹了（那会把真问题一起藏掉）。
     * ⚠️ 夹具里那个链接是指向 `claude/probe-claude-skill` 的（真实用法："两个工具共用一份"），
     *   与使用者机器上那条同形。
     */
    label:
      '★★★ 符号链接那一条：**接口里报、界面上不显示**；同一行里"没有 SKILL.md"那条照旧说',
    ok: (v) =>
      !!v &&
      v.接口里有符号链接 === true &&
      v.界面上说了符号链接 === false &&
      v.界面上说了没SKILLmd === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.localToggleHides',
    /**
     * ★★★ 使用者原话「可以设定可以看到哪些目录」——所以要量它**真的生效**：
     * 取消勾选 codex 之后 ① 设置真的写了（接口 `dirs[codex].visible === false`）、
     * ② 只有 codex 里才有的那条不再列、③ 同名那条改指 claude（因为 codex 那份被藏了）。
     * ③ 是这条判据的重点：它证明"合并 + 首选"是按**当前可见集合**算的，不是缓存下来的。
     */
    label: '★★★ 取消勾一个目录 ⇒ 设置真的写进去（接口 visible=false）、那个目录里的技能不再列、'
      + '同名那条改指剩下的那一份',
    ok: (v) =>
      !!v &&
      v['接口可见'] === false &&
      Array.isArray(v['界面上还有的']) &&
      !v['界面上还有的'].includes('probe-codex-skill') &&
      typeof v['同名改指'] === 'string' &&
      String(v['同名改指']).includes('/claude/'),
    show: (v) =>
      v === null || v === undefined
        ? 'null'
        : `接口可见 ${String(v['接口可见'])}　界面上还有的 ${JSON.stringify(v['界面上还有的'])}　同名改指 ${String(v['同名改指'])}`,
  },
  {
    view: '技能',
    key: 'skills.localToggleRestored',
    label: '★ 再勾回来 ⇒ 接口立刻回到 `visible: true`（设置是双向的，不是只关不开）',
    ok: (v) => v === true,
    show: (v) => `${String(v)}`,
  },
  {
    view: '技能',
    key: 'skills.localColumns',
    /**
     * ★★ D430："两处都改"——技能页下面那张「本机目录里的技能」表也去掉「说明」列，
     *   说明挂到技能名的 `title` 上；「本机目录」那列留着（这一段"从哪儿来"就是它）。
     *   量三件：表头 4 列且不含「说明」、名字上有 `title`、行里不再平铺说明。
     */
    label: '★★ 本机目录那段仍为 4 列（含「目录」），用途说明显示在技能名下方，完整内容也保留在 `title` 上',
    ok: (v) =>
      !!v &&
      Array.isArray(v.表头) &&
      v.表头.length === 4 &&
      !v.表头.includes('说明') &&
      // ⚠️ 这一列的表头实际叫「目录」（`skills.colLocalDir`）——不是「本机目录」，
      //    第一版按主表那种叫法写，判据红在一个字上（值时对、名字错）。
      v.表头.includes('目录') &&
      typeof v.名字上有title === 'string' &&
      v.名字上有title.length > 0 &&
      v.名称下方有说明 === true &&
      v.行里看得见说明 === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.rowLines',
    /**
     * ★★★ D430（使用者："技能不需要短码（就是 这个 01M6KJ2JE0YETQ0WFNWYKWGVNX）"）。
     *
     * 这条是 D425 那条的**反转**，而且是使用者亲手推翻的：D425 把那两样东西塞进
     * 名字下面同一行（"三行变两行"）；D430 干脆**两样都搬走**——来源进自己的列、短码删掉
     * ⇒ 技能行第一格回到**一行**。
     *
     * 量两件：
     *   ① 每个技能行的第一格只有一种行顶线；
     *   ② 整张主表里 `[data-entity-id]` **一个都没有**。⚠️ 探针那台 daemon 是带
     *      `--debug` 起的（短码只在 `--debug` 下画，D349）⇒ "没有"是真没有，不是没开 debug。
     */
    label:
      '★★★ 技能行第一格最多两行（名字 + 用途说明），且整张主表里**没有短码**',
    ok: (v) =>
      !!v &&
      Array.isArray(v['行数']) &&
      v['行数'].length >= 1 &&
      v['行数'].every((n) => typeof n === 'number' && n >= 1 && n <= 2) &&
      v['行数'].some((n) => n === 2) &&
      v['短码个数'] === 0,
    show: (v) =>
      v === null || v === undefined
        ? 'null'
        : `每格行数 [${(v['行数'] ?? []).join(', ')}]　短码 ${String(v['短码个数'])} 个`,
  },
  {
    view: '技能',
    key: 'skills.localInstallCopies',
    /**
     * ★★★ 使用者："智能体选择到这 3 个目录的 skill 后，自动复制到 .agentdeck 目录中
     *   （这样可以防止被删除）"——手点「安装」就是同一个动作。
     * 量两件：装之前库里**没有**它（否则"装上去了"是假的）；装之后**接口上真的多一条**
     * （不是只把按钮变灰——那是本地状态）。
     */
    label: '★★★ 点「安装」⇒ 接口上真的多出那条技能（`GET /api/skills` 里真有一条），'
      + '不是只变个按钮状态',
    ok: (v) =>
      !!v && v['装之前没有'] === true && v['装完接口里有'] === true,
    show: (v) =>
      v === null || v === undefined
        ? 'null'
        : `装之前没有 ${String(v['装之前没有'])}　装完接口里有 ${String(v['装完接口里有'])}　装的是 ${String(v['技能'])}`,
  },
  {
    view: '技能',
    key: 'skills.localInstallSourceKind',
    // ⚠️ 从本地目录收编进来的那条，库里的 `source` 是 **`local`**（不是 `path`——`path`
    //    是**扫描**时那个 spec 的 kind），来源目录落在 `localDir` 上。第一版按 `path`
    //    写：量到 `local` ⇒ 红，而界面其实是对的（判据写错了）。
    label: '★ 收编进来的那条来源是**本地**（`source === "local"`，且 `localDir` 就是它自己的目录）',
    ok: (v, f) => v === 'local' && typeof f['skills.localInstallSourcePath'] === 'string',
    show: (v, f) => `${JSON.stringify(v)}　来源目录：${String(f['skills.localInstallSourcePath'] ?? '')}`,
  },
  {
    view: '技能',
    key: 'skills.localInstalledRowGone',
    /**
     * ★★★ 使用者定："如果 agentdeck 下有同名，就不用显示其他目录下的内容了"。
     * 所以收编之后那一条要**整条消失**——不许留一行灰着的"已安装"（那是半状态）。
     */
    label: '★★ 收编进库之后，那一条**立刻从这一段消失**（库里已有同名 ⇒ 不再列，没有"已安装"半状态）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.localRowInList',
    label: '★★★ 装进来的那条**真的在主列表那张表里**（两处渲染，中间断了就表现成"装完看不见"）',
    ok: (v) => v === true,
  },
  {
    view: '技能',
    key: 'skills.cellAlign',
    /**
     * ★★ D432（使用者："还是有些没有居中的问题"）。
     *
     * 一行里四格的内容中线都要与**行中线**重合（≤1px）：名字块、来源那串、时间文字、
     * 动作按钮。D431 之前是全站表格默认的顶对齐——那时一行里常装两行文字，顶对齐对；
     * 紧凑变体只有一行内容，顶对齐会让四格各在一个高度上（实测名字低 3.3、来源低 5.5、
     * 按钮却正好居中）。
     * ⚠️ 量**结果**（内容块的几何中心），不量类名；`vertical-align` 只作诊断一并记下。
     */
    label: '★★ 技能行四格的内容块（含名称与说明两行）都与行中线重合（≤1px）',
    ok: (v) =>
      !!v &&
      Array.isArray(v['格子对齐']) &&
      v['格子对齐'].every((a) => a === 'middle') &&
      Array.isArray(v['每格偏移']) &&
      v['每格偏移'].length === 4 &&
      v['每格偏移'].every((o) => typeof o.偏移 === 'number' && Math.abs(o.偏移) <= 1),
    show: (v) => (v === null ? 'null' : `对齐 ${JSON.stringify(v['格子对齐'])}　偏移 ${JSON.stringify((v['每格偏移'] ?? []).map((o) => o.偏移))}`),
  },
  {
    view: '技能',
    key: 'skills.typography',
    /**
     * ★★ D432（使用者："字体也检查一下，感觉太小了"）。
     *
     * 三条一起钉：
     *   ① 技能名按**标题档**排——14px（= 正文档）且字重 600，与任务 / 智能体 / 聊天列表
     *      的标题同一档（那几页实测也是 14 / 600）；改之前它是 `code` 全局样式的 13px / 400；
     *   ② 名字**不是灰色小块**——`code` 的底色与内距要摘掉（目录名是标识，不是行内代码）；
     *   ③ 元信息（来源 / 更新于）仍在 12px 那一档：全站元信息就是这个档，不跟着标题一起变大。
     * ⚠️ 正文档从 `body` 的**计算值**取（`--fs-base` 令牌里是 `0.875rem`，自己换算等于第二处规则）。
     */
    label: '★★ 技能名按标题档（14px / 600，无底色），元信息仍 12px——"感觉小"是因为名字比别页标题小一档',
    ok: (v) =>
      !!v &&
      v.名字字号 === '14px' &&
      v.名字字重 === '600' &&
      v.名字底色 === 'rgba(0, 0, 0, 0)' &&
      v.名字内距 === '0px/0px' &&
      v.正文档 === '14px' &&
      v.来源字号 === '12px' &&
      v.时间字号 === '12px',
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.sourceColumn',
    /**
     * ★★★ D430（使用者："技能的来源，新建一列来显示"）。
     *
     * 意图三件：
     *   ① 来源**自己占一格**（第 2 格），不在名字那一格里（D266 时期它在名字下面一行小字）；
     *   ② 值没变（D266 定的口径）：本地装进来的那条指到**它自己的目录**（以技能名结尾），
     *      提炼那条写 `mine:<名字>`——**不带**"我提炼的"、也不带 `·`；
     *   ③ 主表里一枚徽标都没有（D265 那条仍然成立）。
     * ⚠️ 与 D266 相比唯一变了的是**"来源: "前缀**：表头写着「来源」，值里再说一遍就是同一句
     *   话两遍——这条判据因此从"以 `来源: mine:` 开头"改成"以 `mine:` 开头"。
     */
    label:
      '★★★ 来源**自己占一列**（不在名字那格），值不变：本地那条指到自己的目录、' +
      '提炼那条写 `mine:<名字>`、零徽标',
    ok: (v) =>
      !!v &&
      v.本地装进来的那行还在 === true &&
      v.来源在第几格 === 1 &&
      v.来源不在名字那一格 === true &&
      v.本地那行以技能名结尾 === true &&
      v.提炼那条写成来源标识 === true &&
      v.主表里还有徽标 === 0,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.rowHeight',
    /**
     * ★★★ D431（使用者："检查一下每行的高度呢，现在只需要一行就够了"）。
     *
     * D430 之后每行只剩**一行文字**，但那时的行高还是 55px（内距 12×2 + 动作按钮 30px），
     * 看着像还留着第二行的位置。现在换成紧凑表格变体（内距 8 ⇒ 47px）。
     *
     * 量三件，都量**真盒子**：
     *   ① 主表每条技能行都不高于 50px（最多两行：名称 + 用途说明）；
     *   ② 同一页的行高保持在同一档（最高 − 最低 ≤ 2px）——没有说明的行不额外留空行，
     *      会有约 1px 的自然高度差；
     *   ③ 本机目录那段也 ≤50px 且保持同一档。
     * ⚠️ 底线不是 64px 那条 `--list-row-min-h`：那是**列表栏**的骨架。数据表的行高由
     *    内距 + 内容（按钮 30px）决定，本来就比列表栏紧——两套骨架各管各的。
     */
    label:
      '★★★ 技能页两张表采用紧凑的双行说明布局：行高 ≤50px 且各自行内一致',
    ok: (v) =>
      !!v &&
      Array.isArray(v.每行) &&
      v.每行.length >= 1 &&
      v.每行.every((h) => typeof h === 'number' && h <= 50) &&
      typeof v.最高 === 'number' &&
      typeof v.最低 === 'number' &&
      v.最高 - v.最低 <= 2 &&
      Array.isArray(v.本机段行高) &&
      v.本机段行高.every((h) => typeof h === 'number' && h <= 50) &&
      (v.本机段行高.length < 2 || Math.max(...v.本机段行高) - Math.min(...v.本机段行高) <= 2),
    show: (v) =>
      v === null || v === undefined
        ? 'null'
        : `主表 ${(v.每行 ?? []).join('/')}px　本机段 ${(v.本机段行高 ?? []).join('/')}px　` +
          `内容 ${String(v.首格内容高)}px + 内距 ${(v.首格上下内距 ?? []).join('/')}px`,
  },
  {
    view: '技能',
    key: 'skills.updateButtons',
    /**
     * ★★★ D429（使用者的原话："技能页，安装的技能缺少一个更新按钮，目前只有卸载"）。
     *
     * 这条钉两件事，而且**两件都是使用者的决定**：
     *   · 有来源的行（`github:` / `localdir:` / `path:`）**必须有**「更新」；
     *   · `mine:`（自己提炼的）那行**必须没有**——使用者选的是"不画按钮"，
     *     所以界面上不许出现一颗点下去只会报错的按钮。
     */
    label: '★★★ 主表里：安装来的那行**有**「更新」，自己提炼的那行**没有**（使用者定：没来源就不画按钮）',
    ok: (v) =>
      !!v &&
      v['本地装进来的那行有更新'] === true &&
      v['提炼那行有更新'] === false &&
      // 那行**还有别的动作**（卸载…），所以只钉"没有更新这颗"，不钉按钮总数
      Array.isArray(v['提炼那行的按钮']) &&
      !v['提炼那行的按钮'].some((label) => String(label).includes('更新')),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.updateSaysCurrent',
    /**
     * ★★★ 点一下「更新」而来源与库里**一致**时：回执说"已是最新"，而且**没有写盘**
     *   （`updatedAt` 没变）。"没变化"与"更新了"必须分得开——否则每次点都像成功，
     *   使用者永远不知道自己那份到底动过没有。
     */
    label: '★★★ 点「更新」（来源没变）⇒ toast 说「已是最新」，且时间戳没变（没写盘）',
    ok: (v) => !!v && v['说了已经最新'] === true && v['时间戳没变'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能',
    key: 'skills.updateApplies',
    /**
     * ★★★ 库里正文被改过（探针走 `PUT /api/fs/skill:<名字>/file` 真改的，就是展开行里
     *   "点文件名就能改"那条路）⇒ 点「更新」要说「已更新」，并且正文**真的回到来源那份**。
     *   ⚠️ 这是整条功能的终点：按钮存在、会说"已更新"，但内容没回来，等于什么都没做。
     */
    label: '★★★ 库里被改过 ⇒ 点「更新」说「已更新」，正文**真的回到来源那份**（改过的那行消失）',
    ok: (v) =>
      !!v && v['说了已更新'] === true && v['正文回到来源那份'] === true && v['改过的正文还在'] === false,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '智能体',
    key: 'agents.localSkillOptionFound',
    /**
     * ★★★ D426 的新承诺：**智能体页的技能选择器里**要出现"本机目录里还没进库的那一条"
     *   ——不然"让智能体选择到这些目录的 skill"就没有入口。
     * ⚠️ 夹具是 `probe-codex-skill`（故意不是上面手装的那条：这条要证明的是"还没进库的
     *    也能被选到"，用一条已经进库的就量不出区别）。
     */
    label: '★★★ 智能体的技能选择器里出现**本机目录里还没进库的那一条**（勾它 = 收编入口）',
    ok: (v, f) => v === true && Array.isArray(f['agents.localSkillOptionNames']),
    show: (v, f) => `${String(v)}　选择器里的本机条目：${JSON.stringify(f['agents.localSkillOptionNames'] ?? null)}`,
  },
  {
    view: '智能体',
    key: 'agents.localSkillAdopt',
    label: '★★★ 勾上并**保存** ⇒ 两件事一起发生：它进了技能库（`/api/skills` 里多一条），'
      + '**并且**挂到了这个智能体身上（`/api/agents` 的 `skillIds` 里有它的 id）——'
      + '只有一边就说明"收编"没发生或收编了没挂上',
    ok: (v) =>
      !!v &&
      v['装之前没有'] === true &&
      v['收编进了库'] === true &&
      v['那条来源是本地'] === 'local' &&
      v['挂到了智能体'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '智能体',
    // ⚠️ 判据的 `key` 必须是**事实的键**（探针按事实键取值）。第一版这里写成
    //    `agents.localSkillPickRegisters`——名字起得像判据、却没有生产者 ⇒ 量到的是
    //    "没量到这个值"，而它要钉的那件事其实全是绿的。
    key: 'agents.localSkillBoxChecked',
    /**
     * ★★★ 这条是**实测抓到的 bug 的判据**（不是补的说明）：勾上那条本机技能之后，
     *   `localPicks` 变了，但「保存」按钮仍然 `disabled`（`dirty` 只看草稿字段）⇒
     *   点击被吞掉，界面一声不响。探针当初量到的是 `checkedAfter=true` 而
     *   `skillsHas=false`、`agentSkillIds=[]`、没有报错——所以这里把"勾选框真的勾上了"
     *   与"保存按钮是能按的"分开钉住，再往下才是"点下去真的收编了"。
     */
    label: '★★★ 勾上那一刻，勾选框**自己**真的 `checked`，且「保存」按钮**能按**'
      + '（不再是灰的——只有勾选也算改动）',
    ok: (v, f) => v === true && f['agents.localSkillBoxChecked'] === true,
    show: (v, f) => `${String(v)}　勾选框 checked ${String(f['agents.localSkillBoxChecked'])}` +
      `　保存按钮在 ${String(f['agents.localSkillSaveButtonFound'])}`,
  },
  {
    view: '智能体',
    key: 'agents.localSkillStillLocal',
    /**
     * ★★ 收编这一下要么两边都成，要么**把表单拦住并说清为什么**（`adoptLocalPicks()` 的
     *    失败路径会把原因写进正文的 `.notice`）。所以这里钉两件：保存后正文里**没有**
     *    报错、以及那一条**从这一段消失**（进了库就不再属于"本机目录里可装的"）。
     *    ⚠️ 与 `skills.localInstalledRowGone` 是两个位置：那条钉技能页那一段，这条钉
     *      智能体页选择器里的同一件事。
     */
    label: '★★ 收编之后正文里**没有**报错，且那一条**从选择器这一段消失**（进库了）',
    // 事实是"那一段里还列着它吗"⇒ 期望 false（进了库就不再列）
    ok: (v, f) => v === false && f['agents.localSkillSaveError'] === null,
    show: (v, f) => `那一段里还列着它 ${String(v)}　保存后正文报错 ${String(f['agents.localSkillSaveError'])}`,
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
    /**
     * ★★★ D430（使用者："技能的来源，新建一列来显示""移除技能的说明列"）：列集合就是
     *   **技能 / 来源 / 更新于 / 操作**。
     * 这条是 D264/D265 那条的**反转**：D264 定的"说明单独一列"、D265 删掉的"来源一列"，
     * 现在两者调了个位置——说明进了名字的悬停、来源回到列里。版本 / 文件仍然不许有。
     */
    label: '★★★ 列集合 = 技能 / 来源 / 更新于 / 操作（说明不再占列、来源回来了；仍无「版本」「文件」）',
    ok: (v) =>
      Array.isArray(v) &&
      v.length === 4 &&
      v[0] === '技能' &&
      v[1] === '来源' &&
      v[2] === '更新于' &&
      !v.includes('说明') &&
      !v.includes('版本') &&
      !v.includes('文件'),
    show: (v) => (Array.isArray(v) ? v.join(' / ') : String(v)),
  },

  {
    view: '技能',
    key: 'skills.descInNameTitle',
    /**
     * ★★ D430（使用者："将说明变成鼠标悬停在技能名上进行显示"）。
     * 三件都要成立：名字上有 `title` 且就是那条技能的说明全文、说明**不在**行的可见文字里、
     * 没有说明的技能**不给空 title**（空 tooltip 比没有更奇怪）。
     */
    label:
      '★★ 用途说明显示在技能名下方一行、超出省略，完整内容保留在 `title` 上；没有说明的那条不生成空行或空 title',
    ok: (v) =>
      !!v &&
      v.标题里是整句说明 === true &&
      v.名称下方有说明 === true &&
      v.说明是独立一行 === true &&
      v.说明单行省略 === true &&
      v.行里看得见说明 === true &&
      // 无说明那行：`null` = 库里一条没有说明的都没有（量不到），不算失败
      (v.无说明那条给了title === null || v.无说明那条给了title === false),
    show: (v) => JSON.stringify(v),
  },

  {
    view: '技能',
    key: 'skills.slugCellFlexWrap',
    label: '★ 首格 `▸ 名字` 是 flex 且不折行（D69.8：列一窄就换行的问题的根治）',
    ok: (v) => v === 'nowrap',
  },
  // ── ★ 2026-12：安装独立页（使用者立项）──────────────────────
  //
  // 安装从技能页拆成独立一页（`#/install`）。原「技能页安装面板」那批判据跟着意图
  // 重写（意图没变，判据不能删；宿主变了就换宿主）：
  //   · 弹框课（2026-10 使用者报"安装是右侧弹框"）：页面在主区内容盒里、非浮层、
  //     无遮罩——独立页也是"页面即内容"，不许退回弹框味（install.inMain /
  //     install.noBackdrop）；
  //   · 主结构按"装什么"分两个大页签（技能 / 智能体），默认技能（install.kindTabCount /
  //     install.skillTabActiveFirst）；
  //   · 技能页签内三个来源子页签还在（路径/GitHub · 远端目录 · 本地清单）
  //     （install.sourceTabCount），主操作「检查并安装」跟着表单走、可见
  //     （install.submitVisible）——原来那条"主操作在栏头"的位置意图在独立页里
  //     变成了"主操作看得见"；
  //   · 远端目录状态链（2026-10 那个"裸用 store"的 bug）在子页签里原样守着
  //     （install.remoteUnavailableLabel / install.remoteStates）；
  //   · 智能体大页签必须有个落脚点（清单表 / 空态 / 取不到的红字都算，探针环境
  //     可能取不到清单——install.agentsLanding）。
  // 已随面板消失、不再量的：返回入口（独立页由侧栏导航，没有可关的东西）、
  // Esc 关闭、页签条里的重复关闭键。
  { view: '技能 / 安装', key: 'install.title', label: '安装页标题（侧栏那一项就是它）', ok: (v) => v === '安装' },
  {
    view: '技能 / 安装',
    key: 'install.inMain',
    label: '★ 安装页在主区内容盒里、且不是浮层（position 不是 fixed/absolute——2026-10 那课）',
    ok: (v) => v === true,
  },
  {
    view: '技能 / 安装',
    key: 'install.noBackdrop',
    label: '★ 没有背景遮罩（它是普通视图，不是对话框）',
    ok: (v) => v === true,
  },
  {
    view: '技能 / 安装',
    key: 'install.kindTabCount',
    // ★ 大页签：先选**装什么**（技能 / 智能体）——两条接口、两个库，是最该分清楚的一件事。
    label: '★ 大页签恰好两个（技能 / 智能体）',
    ok: (v) => v === 2,
    show: (v) => `${v} 个`,
  },
  {
    view: '技能 / 安装',
    key: 'install.skillTabActiveFirst',
    label: '★ 默认停在「技能」大页签（装什么的第一件事默认是技能）',
    ok: (v) => v === '技能',
  },
  {
    view: '技能 / 安装',
    key: 'install.listTabActiveFirst',
    // ★ 2026-12（使用者拍板）：「从清单安装」排第一、作为默认——清单是最常用的一条路。
    label: '★ 默认停在「从清单安装」子页签（清单排第一）',
    ok: (v) => v === '从清单安装',
  },
  {
    view: '技能 / 安装',
    key: 'install.sourceTabCount',
    // ⚠️ 原来是技能页安装面板里的 3 个（路径/GitHub · 远端目录 · 本地清单）——D426 把
    //   「从本地安装」挪到主列表下方、页签回到 3；2026-12 整块搬进独立页的技能大页签，
    //   数目不变。数目正是"有没有人多塞一个页签/少一个"的判据。
    label: '★ 技能大页签里三个来源子页签都在（清单 · 链接/GitHub/包目录 · 远端目录）',
    ok: (v) => v === 3,
    show: (v) => `${v} 个`,
  },
  {
    view: '技能 / 安装',
    key: 'install.sourceClarity',
    label: '★★ 安装页说明了本机目录与普通安装的区别，并提供「去技能页」入口',
    ok: (v) =>
      !!v &&
      v.去技能页 === '去技能页' &&
      /链接/.test(String(v.路径页签)) &&
      /本机/.test(String(v.本机目录提示)),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '技能 / 安装',
    key: 'install.submitVisible',
    label: '★ 主操作「检查并安装」在路径子页签里、可见（独立页没有栏头，主操作跟着表单走）',
    ok: (v) => v === '检查并安装',
  },
  {
    view: '技能 / 安装',
    key: 'install.remoteUnavailableLabel',
    // ★ 2026-10 使用者报过："安装 skill 提示远端不可用，我明确已经启动 remote 了"。
    //   根因是模板里裸用 store（`{#if remoteError}`，对象恒为真）⇒ 这条提示**无条件**
    //   显示、冒号后面空着。判据刻意**与环境无关**：没出现也算通过（远端在跑、
    //   目录拉到了就该没有它），出现了就必须带上真实错误文字。
    label: '★「远端不可用」出现时必须带真实错误（冒号不许空着——2026-10 那个 bug）',
    ok: (v) => typeof v === 'string' && (v === '(没有出现，正常)' || /：\s*\S/.test(v)),
  },
  {
    view: '技能 / 安装',
    key: 'install.remoteStates',
    // ⚠️ 那条 bug 同时把"未登录"与"目录为空"两个状态压成了死代码，而界面上
    //   看不出少了东西（"整页只有一句提示"也像正常）。所以这里钉"四种里至少有一种"。
    label: '★ 远端目录子页签的状态至少渲染出一种（不可用 / 未登录 / 空 / 表）',
    ok: (v) => typeof v === 'string' && v !== '',
  },
  {
    view: '技能 / 安装',
    key: 'install.agentsLanding',
    // ★ 智能体大页签必须有落脚点（清单表 / 空态 / 取不到的红字都算）——探针环境
    //   可能取不到清单，钉死某一种会把环境差异当失败。
    label: '★ 智能体大页签有落脚点（清单表 / 空态 / 取不到的红字至少一种在渲染）',
    ok: (v) => typeof v === 'string' && v !== '',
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
    // ⚠️ D333：这一项从九项变八项——「沉淀」随那一页退场删了（见下面 `navItems` 那条的注释）。
    //   数字型判据最容易滞后：加/删一项就回来改这个数，并把"为什么是这一项"写进注释。
    label: '★ 侧边栏是**九项**（聊天最轻、排第一；D58 把「新建任务」并进「任务」、'
      + '2026-11 加了「定时任务」「设置」「关于」「编排」「编排任务」；'
      + 'S3 减掉「智能体组」、D123 减掉「工具」、D132 减掉「编排任务」、D333 减掉「沉淀」；'
      + '2026-12 加了「安装」——装技能和智能体的独立一页，排「技能」之后）',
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
      // ★ 2026-12（触发器统一）：定时、目录、Hook 统一为「触发器」。
      // ★ 2026-11（编排立项）：「编排」排触发器之后（同属"任务生成器"一类；
      //   运行画面是子路由，不是又一个视图——这条判据只数侧栏项）。
      // ★ 2026-11（编排任务立项，使用者拍板"侧栏应该有一编排任务页"）：「编排任务」
      //   排「编排」之后——定义页与运行列表相邻，跑过的编排从侧栏直达。
      // ★ 2026-11（关于页立项）：「关于」排最后——说明页不是天天用的入口。
      // ⚠️ 2026-11：「智能体组」（S3）、「工具」（D123）、「编排任务」（D132）三项
      //   随它们的视图一起删了。
      // ⚠️ D333：「沉淀」也删了——使用者拍板"去掉沉淀那个功能，直接用生成技能那条流程"，
      //   那一页（视图名、导航项、九个组件）整条退场。造技能现在只有一条路：
      //   技能页「AI 生成…」→ 聊天里跟技能生成者说 → 候选卡片上「收进技能库」。
      // ★ 2026-12（安装页立项）：「安装」插在「技能」之后——装东西是技能/智能体
      //   相邻的动作（技能页只留已安装列表管理，安装整件事搬进这一页）。
      JSON.stringify(['聊天', '任务', '智能体', '技能', '安装', '触发器', '编排', '设置', '关于']),
    show: (v) => (Array.isArray(v) ? v.join(' → ') : String(v)),
  },
  {
    view: '外壳',
    key: 'shell.navGroups',
    label: '★★ 侧边导航按「日常使用 / 扩展与自动化 / 系统」三组排列，原九项顺序保持不变',
    ok: (v) =>
      JSON.stringify(v?.map?.((group) => group.标题)) ===
        JSON.stringify(['日常使用', '扩展与自动化', '系统']) &&
      JSON.stringify(v?.[0]?.项目) === JSON.stringify(['聊天', '任务', '智能体']) &&
      JSON.stringify(v?.[1]?.项目) === JSON.stringify(['技能', '安装', '触发器', '编排']) &&
      JSON.stringify(v?.[2]?.项目) === JSON.stringify(['设置', '关于']),
    show: (v) => JSON.stringify(v),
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
    label: '★ 触发器右栏可见（占详情那列，>200px）——缺把手列时它被网格塞进 0.375rem 的缝隙，点「新建触发器」毫无反应',
    ok: (v) => v >= 200, show: (v) => `${v}px` },
  { view: '定时任务（D115）', key: 'schedules.createFormOpens',
    label: '★ 点「新建触发器」表单真出现（标题 + 5 个预设键 + 结果区三行 + 名字框 + 时间行，主表单不铺变量 chips）',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.progressiveDisclosure',
    label: '★★ 新建触发器默认只显示主流程：新建任务模板始终可见，低频高级项收在「更多设置」里',
    ok: (v) =>
      !!v &&
      v.默认收起 === true &&
      /更多设置/.test(String(v.摘要)) &&
      v.任务模板不在折叠区 === true,
    show: (v) => JSON.stringify(v) },
  { view: '定时任务（D115）', key: 'schedules.promptEditorDirectoryVars',
    label: '★★ 目录来源的大编辑器弹层里显示全部 9 个变量，且默认/矮视口/窄矮视口下都落在面板与视口内、可点击',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.compactGrid',
    label: '★ 成对短字段共用共享 `.pair-field`（两列并排），窄栏自动退单列——防"成对字段退成上下排"回归',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.sectionOrder',
    label: '★★ 触发器设置按「基本信息 → 触发源 → 事件到任务 → 任务内容 → 执行」固定五段排列——防来源字段重新混进路由或执行区',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.taskTemplateDefaultAndErrorClear',
    label: '★★ 新建任务模板留空时说明会使用 {{name}}；出现必填提示后修改字段会立即清掉旧提示',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.routingDefaults',
    label: '★★ 标题模板默认清空，按来源、分组和每组处理方式动态显示默认占位值且始终可编辑；事件到任务默认「每次新建任务」，延续任务模板锁定，切到「延续同一个任务」后默认标题跟随变化、延续任务模板启用',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.compactFieldHeads',
    label: '★★ 带说明的字段用「标签 + 说明」同一行、控件下一行，不再把标签/控件/说明竖向堆成三行',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.taskTemplatesSideBySide',
    label: '★★ 「新建任务模板」始终在主表单，低频的「延续任务模板（可选）」收在「更多设置」里，展开后仍可编辑',
    ok: (v) => v === true },
  { view: '定时任务（D115）', key: 'schedules.denseLayout',
    label: '★★ 触发器表单宽栏保留成对短字段并排（时间与结果、文件匹配与变化、每组处理与忙时策略），目录分组与标题变量联动、工作目录三态统一，窄栏自动退回单列',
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
      '★★★ 定时任务的列表行与栏头副题都有短 id，且两处是同一条（后 8 位、点一下复制完整 id）；D349：默认不显示、只在 --debug 时显示（D296）',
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
    label: '★ 预设交互真能点（每周→工作日快捷点亮且 cron 出 1-5、每月→最后一天（L）、自定义→cron 输入框）+ 每组处理与工作目录走统一设置（定时不出现跟随事件目录、不再有立刻分配）+ 星期按钮无文字溢出',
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
  {
    view: '定时任务（D115）',
    key: 'schedules.narrowSubItems',
    label:
      '★★ 触发器列表拉窄到 240px 时，副行元信息不重叠：徽标保持原宽、长路径/地址与时间用省略号截断，所有子项留在副行范围内',
    ok: (v) =>
      v?.listWidth === 240 &&
      v.rows?.length === 2 &&
      v.rows.every(
        (row) =>
          row.subWidth > 0 &&
          row.contained === true &&
          row.overlap === false &&
          row.overflowing > 0 &&
          row.fixedBad.length === 0 &&
          row.textBad.length === 0,
      ),
    show: (v) =>
      v?.rows
        ?.map(
          (row) =>
            `${row.name}: 宽${row.subWidth} 截断${row.overflowing}`
            + ` 越界${row.contained ? '否' : '是'} 重叠${row.overlap ? '是' : '否'}`
            + ` 徽标坏${row.fixedBad.length} 文本坏${row.textBad.length}`,
        )
        .join('　') ?? '没量到',
  },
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
      '★★ 新建编排先显示场景模板与执行者槽位，高级代码区默认收起；`.with-detail` 跟着加上，'
      + '「目录」一节在但置灰',
    ok: (v) =>
      !!v &&
      v.nameInput === true &&
      v.advancedDefaultClosed === true &&
      v.slotSelects >= 1 &&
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
      v['不折行'] === true &&
      // ★★ D408（使用者："代码区多了滚动条，有滚动条后，鼠标选择出现位置偏离"）：
      //    原因不是颜色/字体，而是**两层盒子不一样大**——textarea 的滚动条吃掉它自己的
      //    clientWidth/Height，而高亮层旧版 `inset:0` 铺满、不会跟着缩。
      //    三件：滚动条真的出现了（否则没量到东西）；高亮层盒子 == textarea 内容盒；
      //    滚动后高亮层按 -scrollLeft/-scrollTop **平移**、自己不许滚动。
      v['有滚动条'] === true &&
      v['高亮层不滚动'] === true &&
      v['滚动条下两层同盒'] === true &&
      v['滚动同步'] === true &&
      // ★★ D409（使用者："加一个高度限制，最好适配浏览器当前高度的值"）：
      //   代码区的高度上限必须**随浏览器内高**（不是写死的像素），且到顶之后是**内部滚动**、
      //   行号列跟着正文一起滚（不然行号会错位）。
      v['高度上限']?.有上限 === true &&
      v['高度上限']?.不超过视口四分之三 === true &&
      v['竖向内部滚动'] === true &&
      v['行号列与正文同步滚'] === true,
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
      v['高级编辑默认展开'] === true &&
      typeof v['最近运行'] === 'string' &&
      v['最近运行'].includes('最近运行') &&
      (v['最近运行'].includes('还没有运行过') || v['最近运行'].includes('查看本次运行')) &&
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
    key: 'chat.headWorkDirNextToTurns',
    label: '★★ 聊天栏头的轮数旁边直接显示完整工作目录路径（悬停可见全文）',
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
    key: 'chat.slashMenu',
    /**
     * ★ 2026-12：斜杠命令的"/ 提示"（第一条 `/kb`）。
     *
     * 判据量的是**位置与开合**，不是"有个弹层"：
     *   ① 敲 `/` 弹出来、且底边在输入条上边沿之上（输入条在栏脚，往下弹会掉到屏幕外）；
     *   ② 命令词敲完整（`/kb`）就收起——Enter 要回到"发送"，不是先插入空格再要人按第二次；
     *   ③ 没有匹配（`/zzz`）就**什么都不画**（不写"没有匹配的命令"那种话）。
     *
     * ⚠️ 行里的字是 daemon 给的用法行（`/kb [后缀]`）——前端**不硬编码命令名**，
     *   加一条命令只改 daemon 一个目录。
     */
    label:
      '★★ 敲 `/` 或中文标点模式的句首顿号都会弹出命令提示、**长在输入条上方**（完整命令收起、' +
      '没有匹配时什么都不画、输入法组合期间不改字），行里写的是 daemon 给的用法行',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.opens === true &&
      v.above === true &&
      String(v.label).includes('/kb') &&
      v.closedWhenComplete === true &&
      v.hiddenWhenNoMatch === true &&
      v.prefixNormalized === true &&
      v.opensFromNormalized === true &&
      v.completeNormalized === true &&
      v.closedAfterNormalizedComplete === true &&
      v.keepsInterior === true &&
      v.waitsForComposition === true &&
      v.normalizesOnCommit === true &&
      v.opensAfterCommit === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `弹出 ${String(v.opens)}　在输入条上方 ${String(v.above)}　敲完整收起 ${String(v.closedWhenComplete)}　` +
          `无匹配不画 ${String(v.hiddenWhenNoMatch)}　顿号归一 ${String(v.normalizesOnCommit)}　` +
          `组合期间不改 ${String(v.waitsForComposition)}　行「${String(v.label)}」`,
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
      '★★★ 工作目录那颗「浏览…」与目录选择框里的「关闭 / 面包屑末段 / 选这个目录」都只有**一行**' +
      '（中文的 min-content 是一个字：flex 行里一挤就会折行，这一条专门盯它）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      ['browse', 'close', 'crumb', 'pick'].every((k) => v[k] === 1),
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : Object.entries(v)
            .map(([k, n]) => `${k}=${String(n)} 行`)
            .join('　'),
  },
  {
    view: '聊天',
    key: 'chat.workDirPickerShape',
    /**
     * ★★ 2026-12 重设计（使用者："主要觉得不好用，重新设计一下这个目录对话框"）：
     *   ① 侧栏有**位置**（根目录 / 家目录是必须的——没有它们出不了 ~）；
     *   ② **面包屑可点**（≥ 2 段：当前层 + 上一级）。旧设计是一条长路径塞在输入框里，
     *      回到上上层只能反复点「上一级」。
     *   只钉"在不在"，不钉文案（文案随语言变）。
     */
    label: '★★ 目录选择框：侧栏有「根目录 / 家目录」、点目录行**真能进去**、进去后面包屑变成 ≥2 段（可点）',
    ok: (v) =>
      !!v &&
      Array.isArray(v['places']) &&
      v['places'].includes('root') &&
      v['places'].includes('home') &&
      typeof v['rows'] === 'number' &&
      v['rows'] > 0 &&
      v['entered'] === true &&
      typeof v['crumbsAfterEnter'] === 'number' &&
      v['crumbsAfterEnter'] >= 2,
    show: (v) => JSON.stringify(v),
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
  /*
   * ★★★ D339：附件入口搬到**材料区栏头**（使用者：「工作目录的『打开』后面，紧跟着
   *   『引用对话』，现在换行了」），对话头那排那颗撤掉（「顶栏的『引用对话』就不需要了吧」）。
   */
  {
    view: '聊天',
    key: 'chat.attachEntryBesideReveal',
    label:
      '★★★ 三颗附件入口（引用对话 / 传文件 / 传目录）在**右栏底部同一组**里' +
      '——★ D339：它们是"给这个目录带材料"这一组入口；2026-12 起「打开」搬到上面' +
      '路径那一行（使用者："打开放到顶上，工作目录那一行"），栏底只留这三颗',
    ok: (v) =>
      !!v && typeof v === 'object' && v['都在'] === true && v['同一行'] === true && v['在打开之后'] === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `${(v['顺序'] ?? []).join(' → ')}　同一行=${String(v['同一行'])}`,
  },
  {
    view: '聊天',
    key: 'chat.quoteActionNotInToolbar',
    label:
      '★★ 对话头那排**不再有**「引用对话」（★ D339：动作在，只是挪进了材料区栏头）——' +
      '两处入口会让人以为是两个功能；这条防它被加回去',
    ok: (v) => !!v && typeof v === 'object' && v['顶栏有'] === false,
    show: (v) => (v === null || typeof v !== 'object' ? String(v) : `顶栏有=${String(v['顶栏有'])}`),
  },
  {
    view: '聊天',
    key: 'chat.attachChipsAboveComposer',
    label:
      '★★ 挂上附件之后 chips 在输入条**上方**（它回答"这一句会带什么"）——' +
      '塞进输入条会让栏脚凭空长高一行（老坑）',
    ok: (v) => !!v && typeof v === 'object' && v['有chips'] === true && v['在输入条上方'] === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `有chips=${String(v['有chips'])}　上方=${String(v['在输入条上方'])}`,
  },
  {
    view: '聊天',
    key: 'chat.attachChipRemovable',
    label:
      '★★★ 加一段引用之后出现 chip，点它的 × **真的移得掉**（只移引用、不删盘上的文件）' +
      '——★ D337：选完就落盘，所以 chip 上带的是真实路径；移除只是"这一轮不带了"',
    ok: (v) => !!v && typeof v === 'object' && v['点得掉'] === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `添加=${String(v['添加了'])}　${String(v['移除前'])} → ${String(v['移除后'])}`,
  },
  {
    view: '聊天',
    key: 'chat.attachClearedOnSend',
    label:
      '★★ 发送之后 chips 清空（附件属于那一轮，不属于这条对话）——不发出去就一直挂着，' +
      '发出去就归零',
    ok: (v) => !!v && typeof v === 'object' && v['发送前'] > 0 && v['发送后'] === 0,
    show: (v) => (v === null || typeof v !== 'object' ? String(v) : `${String(v['发送前'])} → ${String(v['发送后'])}`),
  },
  {
    view: '聊天',
    key: 'chat.attachBarAbsentOnDraft',
    label:
      '★★ **起草态（新建对话页）没有附件入口**——★ D337：使用者定了"新建对话先不可加文件"，' +
      '界面也不许暗示支持（免得人以为能传、点了没反应）；★ D339：判据改看那三颗入口',
    ok: (v) => !!v && typeof v === 'object' && v['起草态有条'] === false,
    show: (v) => (v === null || typeof v !== 'object' ? String(v) : `起草态有条=${String(v['起草态有条'])}`),
  },
  {
    view: '聊天',
    key: 'chat.quotedNoteContrast',
    label:
      '★★★ 引用旁注「这一轮引用了 …」的**标签与正文都看得清**（对比度 ≥ 4.5，底色取它真正渲染出来的那层）' +
      '——★ D341：坏的那一版结构全对，但底色用了 `--accent-dim`（亮色下就等于 `--accent`）、' +
      '标签也用 `--accent` ⇒ 标签与底色同一个色值、直接看不见。这种错只有量颜色才抓得到',
    ok: (v) =>
      !!v &&
      typeof v === 'object' &&
      typeof v['标签对比度'] === 'number' &&
      typeof v['正文对比度'] === 'number' &&
      v['标签对比度'] >= 4.5 &&
      v['正文对比度'] >= 4.5,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `标签 ${String(v['标签对比度'])}:1　正文 ${String(v['正文对比度'])}:1　底=${String(v['底'])}　旁注自带底=${String(v['旁注自带底色'])}`,
  },
  {
    view: '聊天',
    key: 'chat.quotedBlockOnTurn',
    label: '★★ 引用过的那一轮有一块「这一轮引用了」（不是只在库里记着）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.quotedBlockInBubble',
    label:
      '★★ 引用块在**你的气泡里面、正文之前**（像微信/Telegram 的引用回复：先"引用了什么"，再是你的原话），' +
      '而且**拖选时选不中**（`user-select: none`——它是平台写的注脚，不能被复制成"你说过的话"）' +
      '——★ D343：沿革是 D320 气泡之上 → D342 气泡之下 → 现在气泡内顶部，三次都在调"这条信息摆哪儿"',
    ok: (v) =>
      !!v && typeof v === 'object' && v['在气泡之内'] === true && v['是正文之前'] === true && v['不可选中'] === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `气泡内=${String(v['在气泡之内'])}　正文前=${String(v['是正文之前'])}　不可选中=${String(v['不可选中'])}　竖线=${String(v['左竖线'])}`,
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
    label: '点材料区栏头的「引用对话」能开挑选弹窗（★ D339：入口从对话头那排挪过来的）',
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
    label:
      '★★ 每一行紧凑、勾选框是原生大小（8~20px）：★ D534 起一行 = 标题 + 智能体名 · N 轮（≤64px），' +
      '**每行都要有智能体名**——文本框那条规矩漏到勾选框上就会又高又空（D322 红过）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v['每行都紧凑'] === true &&
      v['每行都有智能体名'] === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `${v['行数']} 行：${(v['rows'] ?? []).map((r) => `${r['高']}px/${r['勾选框宽']}px/${r['智能体'] || '（无）'}`).join(' / ')}（对照左栏一行 ${v['左栏一行高']}px）`,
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
    key: 'chat.quotePickerFilterAndSelectAll',
    label:
      '★★ D535：挑选器有「按智能体过滤」与「全选」，而且**过滤之后全选只勾过滤出来的那几段**' +
      '（过滤要真的变少、全选后段数 = 可见行数、再点能取消、过滤复位回到全部）；' +
      '两个淡字标签（智能体 / 范围）**都在一行里**（全局 `select{width:100%}` 会把它压成一字一行）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v['有过滤'] === true &&
      v['有全选'] === true &&
      v['过滤只收窄'] === true &&
      v['都属它'] === true &&
      v['全选只勾可见的'] === true &&
      v['全选后禁用'] === false &&
      v['再点能取消'] === true &&
      v['取消后禁用'] === true &&
      v['复位回到全部'] === true &&
      v['标签单行'] === true &&
      v['下拉不占满'] === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `全部 ${v['全部行数']} → 过滤后 ${v['过滤后行数']} → 全选后 ${v['全选后段数']} 段（按钮「${v['全选后标签']}」）→ 取消后 ${v['取消后段数']} 段 → 复位 ${v['复位后行数']}　智能体标签 ${v['过滤标签']?.宽 ?? '-'}×${v['过滤标签']?.高 ?? '-'}px　范围标签 ${v['范围标签']?.宽 ?? '-'}×${v['范围标签']?.高 ?? '-'}px`,
  },
  {
    view: '聊天',
    key: 'chat.quoteSelectionSurvives',
    label:
      '★ 勾着的对话要一直是勾着的，而且那一行的标题与智能体名都还在（界面上的勾选框与选择状态不许打架）——' +
      '★ D336：原来这里看的是"还带着轮次列表"，没有轮次列表之后改看"这一行自己还完整"；' +
      '★ D534：完整那一行里的第二样从摘要换成智能体名',
    ok: (v) =>
      v !== null && typeof v === 'object' && v['勾着的行数'] > 0 && v['勾着的行还看得见'] === true,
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
    label:
      '★ 没选对话时确认键按不动，勾一段之后才亮；**勾上就是整段**（没有逐轮勾选的第二层）——' +
      '★ D336：使用者「选择对话的时候，不需要那么细，还要挑选轮次」，所以这里量的是"没有逐轮框"' +
      '（意图与 D322 那条相反：那时要它画出来，现在要它不存在）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v['没选时禁用'] === true &&
      v['勾上了'] === true &&
      v['勾上后可用'] === true &&
      v['没有逐轮勾选'] === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? String(v)
        : `${v['按钮文字'] ?? ''}　逐轮框 ${v['逐轮框数']} 个　范围=${v['范围下拉'] ?? ''}`,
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
      '★★★ 「工作目录的文件」栏有「打开」，点了发出 `POST /api/fs/reveal` 且路径与栏头一致' +
      '（在系统文件管理器里打开这个目录）；★ D339：「打开」**后面紧跟附件入口那三颗**' +
      '（使用者要的是"打开后面紧跟着引用对话"）',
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
      '★★★ 聊天设置里有「语音输入」一节：**两个引擎包的状态行都在**、灵敏度/输出方式齐全、' +
      '有降噪开关、状态行说实话（缺包就直说），且缺包时给「下载引擎」而不是「试录」；' +
      '「选模型/选语言」两个下拉**已经不在**（引擎固定搭配、中英混说自动）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      // 两个包各一行，顺序固定：流式（出预览）→ 离线（出定稿）
      Array.isArray(v.engines) &&
      v.engines.length === 2 &&
      v.engines[0] === 'streaming' &&
      v.engines[1] === 'offline' &&
      Array.isArray(v.enginesPresent) &&
      v.enginesPresent.length === 2 &&
      Array.isArray(v.sensitivities) &&
      ['stable', 'normal', 'quick'].every((x) => v.sensitivities.includes(x)) &&
      v.denoise === true &&
      // ★ 281 批：输出方式两档都在（"只回填"必须是默认值，见 `auto-send.ts`）
      Array.isArray(v.outputs) &&
      ['input', 'via-skill'].every((x) => v.outputs.includes(x)) &&
      // ⚠️ 反向判据：不该再有"选模型/选语言"
      v.hasModelSelect === false &&
      v.hasLanguageSelect === false &&
      /语音模型包|预编译包|装不上|模型包/.test(String(v.status)) &&
      v.hasDownload === true &&
      v.hasSelftest === false,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　包 ${JSON.stringify(v.engines)}（在 ${JSON.stringify(v.enginesPresent)}）　` +
          `灵敏度 ${JSON.stringify(v.sensitivities)}　输出 ${JSON.stringify(v.outputs)}　降噪 ${String(v.denoise)}　` +
          `模型下拉 ${String(v.hasModelSelect)}　语言下拉 ${String(v.hasLanguageSelect)}　` +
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
      '★★ 聊天输入条里有**麦克风按钮**（带无障碍标签）：点一下有明显反应（缺包时用 toast 说清' +
      '原因、按钮用虚线表达不可用），而且它不占栏脚高度',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.present === true &&
      String(v.label).length > 0 &&
      v.stateBefore === 'idle' &&
      v.reacts === true &&
      // 285 批：原因是 toast（浮层），而且按钮用"虚线"表达不可用（不靠文字、不占高度）
      (typeof v.reason === 'string' ? v.reason.length > 0 : true) &&
      v.unavailable === true,
    show: (v) =>
      v === null || typeof v !== 'object'
        ? 'null'
        : `在 ${String(v.present)}　标签「${String(v.label)}」　起始态 ${String(v.stateBefore)}　` +
          `点击有反应 ${String(v.reacts)}　toast「${String(v.reason)}」　虚线态 ${String(v.unavailable)}　` +
          `栏脚高 ${String(v.composerH)}px`,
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
      '开始前有五个方向、默认勾中三项、可填重点并看到证据库存；' +
      '候选可改正文、可换类型，**每条都标出处，只有"出处真在人的话里"的才默认勾上**；' +
      '审阅页保留本次方向并可调整，依据默认折叠、点击后展开；' +
      '人亲手勾上之后点「记下」，记忆真的变多（接口上数得到）',
    ok: (v) =>
      v !== null &&
      typeof v === 'object' &&
      v.opened === true &&
      v.intro === true &&
      v.setup?.directionIds?.join(',') === 'human,correction,doc,success,refresh' &&
      v.setup?.directionsChecked?.join(',') === 'true,true,true,false,false' &&
      v.setup?.focusPresent === true &&
      v.setup?.focusMax === 200 &&
      v.setup?.inventoryPresent === true &&
      v.setup?.inventoryItems >= 4 &&
      v.setup?.candidatesOnly === true &&
      v.rows === 3 &&
      v.editable === true &&
      v.kinds === true &&
      v.reviewSelection === true &&
      v.evidenceDefaultCollapsed === true &&
      v.evidenceExpanded === true &&
      v.evidenceAfter >= 1 &&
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
      v.layout?.selectFits === true &&
      v.layout?.oneLine === true &&
      v.layout?.listWidth >= 480 &&
      v.note === true &&
      /*
       * ★ 第 262 批：它在「沉淀技能」**左边** ⇒ D333 换成**它是那一排的第一颗**。
       *   意图没变（"这条整段分析的入口排最左"），只是沉淀那一颗退场后，可比的对象换成了
       *   "排在它前面还有没有别的按钮"。
       */
      v.firstInRow === true &&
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
          `　方向 ${JSON.stringify(v.setup?.directionIds ?? [])} 默认勾 ${JSON.stringify(v.setup?.directionsChecked ?? [])}` +
          `　重点输入 ${String(v.setup?.focusPresent)}（上限 ${String(v.setup?.focusMax)}）` +
          `　证据库存 ${String(v.setup?.inventoryItems)} 项　只产出候选 ${String(v.setup?.candidatesOnly)}` +
          `${Array.isArray(v.texts) ? ` ${JSON.stringify(v.texts)}` : ''}　可改 ${String(v.editable)}　` +
          `可换类型 ${String(v.kinds)}　默认勾中 ${String(v.countBefore)}/3（${JSON.stringify(v.checkedBefore ?? [])}）` +
          `　审阅保留方向 ${String(v.reviewSelection)}　依据默认折叠 ${String(v.evidenceDefaultCollapsed)}` +
          `　展开后 ${String(v.evidenceAfter)} 块（${String(v.evidenceExpanded)}）` +
          `　勾选对齐 ${String(v.layout?.checksAligned)}（${JSON.stringify(v.layout?.checkXs ?? [])}）` +
          `　正文等宽 ${String(v.layout?.textsAligned)}（${JSON.stringify(v.layout?.textWs ?? [])}）` +
          `　类型列对齐 ${String(v.layout?.kindsAligned)}　行高 ${JSON.stringify(v.layout?.rowHeights ?? [])}` +
          `　类型选项完整 ${String(v.layout?.selectFits)}（${JSON.stringify(v.layout?.selectFit ?? [])}）` +
          `　列表宽 ${String(v.layout?.listWidth)}　手动勾后 ${String(v.countAfter)}` +
          `　排在第一颗 ${String(v.firstInRow)}` +
          `　同一条工具条 ${String(v.toolbar?.sameTrack)}/${String(v.toolbar?.sameHeight)}/${String(v.toolbar?.cellsSame)}` +
          `（格高 ${JSON.stringify(v.toolbar?.heights ?? [])} vs 顶栏 ${JSON.stringify(v.toolbar?.topHeights ?? [])}）` +
          `　回执 ${String(v.note)}　记忆 ${String(v.before)} → ${String(v.after)}` +
          `　测量后已收起 ${String(v.closed)}` +
          `${v.note === true ? '' : `　现场：${String(v.tail ?? '')}`}`,
  },
  {
    view: '聊天',
    key: 'chat.memoryToastUndo',
    /**
     * ★★ D427：写记忆的回执是 **toast**，而且带着「撤销」。
     *
     * 为什么"撤销"必须量：使用者要的是"那句话去掉"，而那句话里唯一有功能的是**撤销**。
     * 整句删干净、撤销也跟着没了的话，`DELETE /api/agents/:id/memory/:id` 就变成一条
     * 没有界面的路由（硬约束 5）。所以撤销搬进 toast 的动作位——它跟着这 5 秒一起走。
     */
    label: '★★ 写记忆的回执是 toast，且 toast 里带着「撤销」（撤销搬进浮层，没跟着那句一起消失）',
    ok: (v) => v === true,
    show: (v, f) => `${String(v)}　回执原文 ${JSON.stringify(f['chat.tidyAnalyses']?.noteText ?? null)}`,
  },
  {
    view: '聊天',
    key: 'chat.memoryNoResidentNote',
    label: '★★★ 对话里**没有**那条常驻的「已记进它的记忆 · 撤销」（D427：整句去掉，改成 toast）',
    ok: (v) => v === true,
    show: (v) => `${String(v)}`,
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
      '（栏脚那行小字已按要求删掉），与「任务内容」的 Enter 换行**正好相反**',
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
      '★★ 任务详情的**右侧文件栏**照旧能列（与聊天共用组件：base 传错会表现成"取不到"或一直骨架屏，两者肉眼都不明显）——要求真的拿到东西，且**不许**出现"取不到"那一块',
    ok: (v) => v === true,
  },
  // ⚠️ 208 批在这里**删掉**了两条判据（`agents.drafterSkillMissing` / `…Installed`）：
  //   它们想用"清空挂载 → 看未装 → 装回 → 看已装"驱动界面，但 `agents` 是**页面级 store**，
  //   只在视图挂载时重拉；改服务端状态后界面不会自己刷新，而整页 reload 会把探针的虚拟时钟搞死
  //   （实测：探针超时、dump 里没有 done）。那一态改由 daemon 侧判据钉（删/装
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
      '★★★ 起草者那一格**真的挂着它的参考技能与问法**（agents.builtinSkillsText 里看得到 distilly、' +
      'skill-creator 与 grilling）——分批第 207 批：技能集合改由 `Agent.skillIds` 决定（与任务 run ' +
      '同一条通道），内置 agent 只读 ⇒ 挂载由平台装/卸时对齐；★ D334：起草者补上 grilling' +
      '（在此之前它只挂两份写法参考，没有问法）',
    ok: (v) =>
      typeof v === 'string' &&
      v.includes('distilly') &&
      v.includes('skill-creator') &&
      v.includes('grilling'),
    show: (v) => JSON.stringify((v ?? '').slice(0, 80)),
  },
  {
    view: '智能体',
    key: 'agents.skillCountMatches',
    label:
      '★★★ 列表那行「N 个技能」= 详情里真挂着的那几条（勾着的共享技能 + 独有技能栏）——' +
      '★ D335：它原来数的是 `skillIds.length`（引用条数），于是一台老机器上写着 2、点开一条都' +
      '勾不着（那两条引用指着早已删掉的 vendor 记录），而真正的三条是独有技能',
    ok: (v) =>
      !!v &&
      typeof v === 'object' &&
      v.shown !== null &&
      v.exclusive >= 1 &&
      v.shown === v.shared + v.exclusive,
    show: (v) =>
      v ? `行里写 ${String(v.shown)} = 共享 ${String(v.shared)} + 独有 ${String(v.exclusive)}` : '没量到',
  },
  {
    view: '聊天',
    key: 'chat.uploadToWorkDir',
    label:
      '★★★ 聊天页**也能把文件拖进「工作目录的文件」**（与沉淀页同一个控件、同一份服务端实现），' +
      '落点是 `uploads/`，读回来**逐字等于**上传内容',
    ok: (v) =>
      !!v &&
      v.panel === true &&
      v.conversation === true &&
      // ★ D344：拖进来只变成待发 chip（发送前盘上没有），发送之后才落盘、才读得到
      v.chipAppeared === true &&
      v['发送前盘上没有'] === true &&
      v.textOk === true,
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
    view: '探针',
    key: 'probe.realCliRuns',
    /**
     * ★★★ D377：**探针里一次真 CLI 都不许跑**（NFR-T-01）。
     *
     * 使用者发现他那台机器的网关上有 `claude_code` 流量，追下去是**这个探针**每次
     * 运行都真调了 Claude Code（夹具智能体没钉 runtimeKey ⇒ 跟随 daemon 的全局默认
     * = 真的 claude）。这条判据读 daemon 的审计流水，任何一条非 generic 的 run 都红。
     */
    label:
      '★★★ 探针里一次真 CLI 都不许跑（审计流水里每条 run 的 runtime 都必须是 generic）——夹具智能体没钉 runtimeKey 时，daemon 的全局默认是真 claude',
    ok: (v) => !!v && v.counted > 0 && Array.isArray(v.runs) && v.runs.length === 0,
    show: (v) =>
      !v
        ? '没量到'
        : v.counted === null
          ? `读不到审计流水：${String(v.reason ?? '')}`
          : `${String(v.counted)} 条 run，非 generic 的：${v.runs.length === 0 ? '无' : v.runs.map((r) => `${String(r.runId)}(${String(r.runtime)})`).join(' ')}`,
  },
  {
    view: '聊天',
    key: 'chat.filesPlatformMaterialManaged',
    label:
      '★★ `attachments/` 与 `material/` 在文件栏里被标成**平台注入物**（D374：它们是平台自己写进去的材料，不是 agent 的产出——使用者原话"attachments/ 显示得像 agent 的产出"）',
    ok: (v) => !!v && v.attachments === true && v.material === true,
    show: (v) =>
      `attachments ${v?.attachments === null ? '没列出来' : String(v?.attachments)}　material ${v?.material === null ? '没列出来' : String(v?.material)}`,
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
    key: 'chat.fileViewerBarInHead',
    label:
      '★★★ 查看器的工具栏（路径 / 大小 / 渲染·原文 / 复制原文 / 新标签页打开）住在**标题栏**里、只有一份，正文第一个元素就是内容本身（原来它在正文第一行，浮层顶部白占两行；D512）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerOpenWithDefaultApp',
    label:
      '★★★ FileViewer 标题栏里真的出现**可见的「用默认方式打开」按钮**——源码里写了 `data-open-external` 不够：构建产物过期或条件不满足时，页面照样没有这颗按钮',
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
    key: 'chat.fileViewerRawFillsAndGutterScrolls',
    label:
      '★★★ 文件查看器的「原文」吃满浮层正文，且长文滚动时行号与正文同一行同步移动——原文只占 62vh 会留下大片空白；行号和正文各自滚动则会越滚越对不上',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerSourceHighlighting',
    label:
      '★★★ Makefile / C / C++ / Python / Shell 用公共 highlight.js 着色，带执行位的 `.py` / `.sh` 仍进 FileViewer（但不能交给默认应用），且高亮只加标记不改字符、换行和行号数',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerJsonKeepsSourceLines',
    label:
      '★★★ JSON 渲染面不再重新格式化：正文、换行和行号数与磁盘逐字一致，且渲染面与原文面同高',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerCodeFacesSameHeight',
    label:
      '★★★ 看长代码时，渲染面与原文面都吃满浮层且高度一致，行号随正文一起滚动——代码面被 62vh 卡住而原文面 84vh 会来回跳高度',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerFocusedLineReadable',
    label:
      '★★★ 从带行号的链接进入后，定位行的行号是实心强调色底 + 白字 + 粗体，对比度至少 4.5——淡灰字配 18% 透明底看不清',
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
    key: 'chat.fileViewerMissingPath',
    label:
      '★★★ 不存在的路径点不动，但**只给作者写的链接加批注**：自动识别的（正文/行内代码）确认不存在就原样纯文本（不淡化、不提示），作者写的 `[文字](目标)` 才淡化；存在的照旧可点，命令（`node scripts/…`）保持纯文本——四件一起量（D507 / D508 / D509）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerLinkNav',
    label:
      '★★★ 文档里的相对链接**就地**在查看器里打开（路径换算按文档所在目录，含 `../`），并且「← 返回」把文件与状态带回来——原来点了是新标签页里一页原始 Markdown，要回去只能关标签页（D505）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerHtmlFillsViewer',
    label:
      '★★★ FileViewer 没有底栏时绝不渲染空 `.modal-foot`，头 + 正文填满整只弹窗，HTML iframe 高度等于正文可用高度——源码里写了类名不够，旧实现会在真浏览器里少 25px 或退回 62vh',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerPdfFrame',
    label:
      '★★★ PDF 的 iframe **没有** `sandbox` 属性（带上它 Chrome 的内置阅读器就不启动，点开是一块灰），响应那条 `sandbox` 的 CSP 照旧，而且 iframe 吃满 FileViewer 正文——三件一起才是能用且高度一致的那一组（D503：六种组合量过，只去 CSP 仍然空白）',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerFillableSurfaces',
    label:
      '★★★ 所有标成撑满的预览面都在真浏览器里吃满正文剩余高度：HTML / PDF / CSV / 图片 / 源码 / 十六进制 / 超大文件只读行 / 视频；空底栏之外还检查整条 flex 高度链，避免下一类承载面再次停在 62vh',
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
      '★★ 二进制不当文本渲染：NUL 文件与“无 NUL、非法 UTF-8”的文件都只给说明 + 十六进制（后者被当文本会得到一屏替换字符）',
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
    key: 'chat.fileViewerLargeToolbarAligned',
    label:
      '★★★ 超过 8 MiB 的文本进入按行视图后，模式文字、跳转标签、输入框、按钮和范围文字**共用同一条垂直中线**——全局 `label` 的表单边距不能泄漏进来把这一排顶歪',
    ok: (v) => v === true,
  },
  {
    view: '聊天',
    key: 'chat.fileViewerLargeFocusedLineReadable',
    label:
      '★★★ 大文件按行视图跳转后，定位行的行号同样使用高对比实心强调色和粗体——不能只在普通文件里看得清',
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
     * ★★ D184：**行级密度两档的第二档**——表格比列表栏紧（不是松散的 16/24）。
     * ★★ D431（使用者："检查一下每行的高度呢，现在只需要一行就够了"）：技能页这两张表
     *   改用了**紧凑变体**（`.table--tight`）——数据行 `td` 上下各 **8**（与表头同值）。
     *   D184 那时写的是 12/8（"表头比数据行紧一档"）；紧凑档里没有更紧的一档可退，
     *   所以两者同值，**不变量本身没变**（表格仍然比列表栏紧，行高 ≤48）；
     *   行高那一条由 `skills.rowHeight` 正面钉住。
     */
    label: '★★ 表格是紧凑档：单元格竖内距 8px、表头 8px（D431 紧凑变体）',
    ok: (v) =>
      !!v &&
      v['单元格']?.['上'] === '8px' &&
      v['单元格']?.['下'] === '8px' &&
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
    /**
     * ★ D449：成本卡改名「日志与导出」（`data-set-costs` → `data-set-logs`）；D451 重排。
     *   判据跟着数据走，**意图不变**：五张卡（通用 / 布局 / 日志与导出 / 工作目录 / 远端能力）
     *   一个都不许少——少一张就是"某项功能没有界面入口"（日志压缩、孤儿目录、审计导出
     *   都只有这一个地方）。
     */
    label: '★ 设置页六卡片齐全（通用 / 布局 / 日志与导出 / 工作目录 / 文件打开 / 远端能力）',
    ok: (v) => v === true,
  },
  {
    view: '设置（2026-11）',
    key: 'settings.fullWidthCards',
    /**
     * ★★ D451（使用者："整个设置的布局你重新调整一下"）：旧排法有**空半格**——
     *   「布局」跨满整行，它前面那张「工作目录」的右半就空着（`.card-grid` 是
     *   `align-items: start`，卡片不会互相拉平填空，所以那片空白是看得见的）。
     *   这条钉住"只有远端能力跨满"：配合五张卡都在，两行刚好排满。
     */
    label: '★★ 设置页两列排满：**只有「文件打开」与「远端能力」跨满整行**，其余四张各占一列（不留空半格）',
    ok: (v) => v === true,
    show: (v, f) => `${Array.isArray(f['settings.cardSpans']) ? f['settings.cardSpans'].join(' | ') : '没量到'}`,
  },
  {
    view: '设置（2026-11）',
    key: 'settings.versionRow',
    /**
     * ★★ D497：「通用」卡里有一行**只读的版本号**，而且它与 `/api/identity` 给的是同一个值。
     *   **不钉具体号**（钉死它每次发版都要改判据，而那种判据很快会被改成永远通过）。
     */
    label: '★★ 设置「通用」卡里有版本行（`vX.Y.Z` 形状），且与接口 `/api/identity` 的值一致',
    ok: (v) => !!v && v['形状对'] === true && v['与接口一致'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '设置（2026-11）',
    key: 'settings.cardOrder',
    /**
     * ★★ D451：**顺序是布局的一部分**——配对靠的是"高矮相近 + 同一类事"：
     *   通用 | 布局（这台机器怎么表现）、日志与导出 | 工作目录（盘上攒下的东西怎么清）、
     *   远端能力（跨满）。换个顺序这些配对就散了，所以钉住。
     */
    label: '★★ 设置页卡片顺序：通用 → 布局 → 日志与导出 → 工作目录 → 文件打开 → 远端能力',
    ok: (v) => v === 'general,layout,logs,workdirs,fileOpen,remote',
    show: (v) => String(v),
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
    key: 'settings.workdirCard',
    label:
      '★ 「工作目录」卡在（D373：删对话/删任务**不动**工作目录 ⇒ 没有入口的目录必须有个看得见的地方）',
    ok: (v) => v === true,
  },
  {
    view: '设置（2026-11）',
    key: 'settings.workdirRows',
    label:
      '★★ 孤儿目录清单**行数 = 接口给的条数**（夹具造了 1 个；"卡片在但永远空着"会被这条抓住）',
    ok: (v, f) => f['settings.workdirApiCount'] >= 1 && v === f['settings.workdirApiCount'],
    show: (v, f) => `表里 ${v} 行　接口 ${f['settings.workdirApiCount']} 条`,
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
      '★★ 每条链路下面有**块**页签：① 设定 / ② 任务（★★ D360：原 ① 框架 + ② 身份 合成一块——' +
      '块边界 = 投递通道：设定进系统提示、任务进用户消息）；' +
      '★ D340：附件清单是 **任务块里的变量**（`{{attachments}}`），**不单开一块**',
    ok: (v) => Array.isArray(v) && v.length === 2 && v[0] === '① 设定' && v[1] === '② 任务',
    show: (v) => (Array.isArray(v) ? v.join(' | ') : String(v)),
  },
  { view: '新建表单 / 设置', key: 'settings.activeTab', label: '默认停在「任务」（原来的「执行」档，D131 改名）', ok: (v) => v === '任务' },
  {
    view: '新建表单 / 设置',
    key: 'settings.activeBlock',
    label: '★ 默认停在「① 设定」那一块（D360 起第一块是设定）',
    ok: (v) => v === '① 设定',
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
    key: 'settings.varRowCountIsSeven',
    /*
     * 这条判据改过三次名字（`varRowCountIsNine` → `IsFive` → `IsSeven`），**意图一次没变**：
     *   表里列出来的条数 = 这一块真实的变量数，变了就说明表与代码/文档又分叉了。
     *   · 2026-11（S6）：审核那四个变量退役 ⇒ 九条 → 五条；
     *   · ★ D360：`{{identity}}` 并进「① 设定」⇒ 五条 → 六条；
     *   · ★★ D522：加 `{{skillRoot}}`（技能正文根目录，正文不再内联进消息）⇒ 六条 → 七条。
     */
    label:
      '变量表正好七条（D360 的 `{{identity}}` + D522 的 `{{skillRoot}}`）——条数变了就说明表与文档/代码又分叉了',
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
    label: '★ 顶栏左边写着**当前这一页**的名字（任务 / 智能体 / 技能三页都对——工具页随 D123 退场换沉淀页、沉淀页随 D333 退场换技能页，承担同一件事）',
    ok: (v) => v && v['#/tasks'] === '任务' && v['#/agents'] === '智能体' && v['#/skills'] === '技能',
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
      // ⚠️ D333：这一格原来钉的是**沉淀页**的页面动作（新建沉淀 + 设置）。沉淀页退场 ⇒
      //    换**技能页**（安装技能 / AI 生成… / 刷新），仍然逐个写死，不写成"数量 > 0"。
      // ★ 2026-12：安装拆去独立页 ⇒ 技能页只剩「AI 生成…」/「刷新」；安装页自己**没有**
      //   页面动作（页面本身就是安装，再放一颗"安装"是重复）。
      JSON.stringify(v['#/skills']) === JSON.stringify(['AI 生成…', '刷新']) &&
      JSON.stringify(v['#/install']) === JSON.stringify([]),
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
    key: 'topbar.sameAsSidebar#/skills',
    label: '页名与侧栏那一项一致（技能）',
    ok: (v) => v === '技能',
  },
  {
    view: '顶栏',
    key: 'topbar.oneLine',
    label: '★ 顶栏恒为**一行**（逐页都量）：高度被 `.shell` 的 calc 用着，换行会把整页挤歪',
    ok: (v) => v && v['#/tasks'] === true && v['#/agents'] === true && v['#/skills'] === true,
  },
  {
    view: '顶栏',
    key: 'topbar.overflowPx',
    label: '★ 顶栏**不横向溢出**（逐页都量）：窄窗口下动作收进 `⋯`，不靠换行解决',
    ok: (v) => v && v['#/tasks'] === 0 && v['#/agents'] === 0 && v['#/skills'] === 0,
  },
  {
    view: '顶栏',
    key: 'topbar.actionsAtSidebarEdge',
    label:
      '★★ 这一页的动作，**左缘与侧栏右缘对齐**（= 与主区内容共一条竖线）——页名长短不影响它，顶栏与 .shell 共用同一个 grid，结构上就对齐',
    ok: (v) => v && v['#/tasks'] === true && v['#/agents'] === true && v['#/skills'] === true,
    show: (v) => JSON.stringify(v),
  },
  {
    view: '顶栏',
    key: 'topbar.actionsLeftOfTitleRight',
    label:
      '★★ 这一页的动作在最左边那一组里，而在最右边的是与页面无关的那几个（推到最右时两者隔着一千多像素，看起来是两件不相干的事）',
    ok: (v) => v && v['#/tasks'] === true && v['#/agents'] === true && v['#/skills'] === true,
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
      ['#/tasks', '#/agents', '#/skills'].every(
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
    ok: (v) => v && v['#/tasks'] === 34 && v['#/agents'] === 34 && v['#/skills'] === 34,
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
      ['#/tasks', '#/agents', '#/skills'].every(
        (k) => v[k] === true || v[k] === '不适用（这一页没有"当前模式"）',
      ),
    show: (v) => JSON.stringify(v),
  },
  {
    view: '顶栏',
    key: 'topbar.moreHiddenWide',
    label: '★ 宽屏下 `⋯` **不出现**（逐页都量）：收起来只是窄屏的事',
    ok: (v) => v && v['#/tasks'] === true && v['#/agents'] === true && v['#/skills'] === true,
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
      '★★ 行的第二行（辅助信息）在**声明了它的两页**（定时任务 / 编排）同字号同字色：'
      + '⚠️ D333 之前是"三页"——沉淀页原来大一号（`--fs-sm`）且没写字色（继承 `--text`），'
      + '这条判据正是它带出来的；那一页退场后只剩这两页，门槛（12px、同字色）不变',
    ok: (v) => {
      const a = v?.schedules
      const b = v?.workflows
      if (!a || !b) return false
      return a.fs === 12 && b.fs === 12 && a.color === b.color
    },
    show: (v) =>
      ['schedules', 'workflows']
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
    key: 'lang.workbenchGroupsInEn',
    label: '★ 工作台分组标题翻成英文，一个中文字都不剩',
    ok: (v) =>
      Array.isArray(v) &&
      v.includes('In progress') &&
      v.every((s) => s.length > 0 && !/[\u4e00-\u9fff]/.test(s)),
  },
  {
    view: '语言切换',
    key: 'lang.workbenchFiltersInEn',
    label: '★ 工作台状态筛选翻成英文',
    ok: (v) =>
      Array.isArray(v) &&
      v.includes('All') &&
      v.every((s) => s.length > 0 && !/[\u4e00-\u9fff]/.test(s)),
  },
  {
    view: '语言切换',
    key: 'lang.workbenchSearchInEn',
    label: '★ 工作台搜索框占位文案翻成英文',
    ok: (v) => v === 'Search tasks or agents',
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
    label: '★ 2026-11：任务页「任务内容」PromptField——展开弹层能开能关',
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
    } catch {
      // 还没起来（连接被拒）：继续等，判据是循环末尾那个布尔值，不是这里
    }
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
  } catch {
    // 进程可能已经自己退了：杀不到不算失败（下面按 profile 再补一刀）
  }
  try {
    if (process.platform === 'win32') {
      if (typeof child.pid === 'number') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    } else {
      execFileSync('pkill', ['-f', profile], { stdio: 'ignore' })
    }
  } catch {
    // 没有可杀的进程时 `pkill` / `taskkill` 会以非 0 退出：这里只要"杀过了"
  }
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

/*
 * ★ D373：设置页「工作目录」卡要量"记录已删、目录还在"的清单 ⇒ 夹具造一个孤儿目录。
 *   名字必须过 daemon 侧的形状判定（`chat-<ULID>`，且那个 id 在库里不存在），
 *   大小 > 0 才能证明它真的被统计了。
 */
{
  // 26 位 Crockford base32，库里**不存在**这个对话 ⇒ 它一定是孤儿（这里不能调 `ulid()`：
  // 那个 import 在下面几百行之后才发生）
  const orphanWorkDir = path.join(workRoot, 'chat-01J00000000000000000000000')
  fs.mkdirSync(orphanWorkDir, { recursive: true })
  fs.writeFileSync(path.join(orphanWorkDir, 'out.md'), 'x'.repeat(2048))
}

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
       * ⚠️ D333：这里原来有一条按**工作目录**匹配的分支——沉淀起草 run 的小屋叫
       *   `skill-draft-<runId>`，它吐一行然后 `sleep 1800`，好让探针量"起草中"那一屏。
       *   沉淀退场 ⇒ 那种目录不会再被创建，分支删掉。
       *
       *   ★ 但那段注释里记着的坑**必须留着**（它是"身份会传给任何 run"这件事的教训）：
       *   记号 `PROBE-STUB-DRAFT-ONLY` 是探针给内置起草者**改过的身份**，而身份会随第一句话
       *   投递给**任何**用它的 run——包括 D324 新加的"在聊天里造技能"那条（技能生成者就是
       *   起草者）。第一版按 `$*` 匹配，于是那条聊天 run 也命中、`sleep 1800`：**整个探针挂到
       *   超时，dump 一个字都没写出来**（症状离原因隔了三层，查了一轮）。以后给假 CLI 加分支，
       *   判据要用**工作目录**这种只有一个调用者会命中的东西，不要用身份里的记号。
       */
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
      /*
       * ★★ D536：与真机同构——**自带 subagent 定义**（`agents/*.toml`）与**脚本支持文件**
       *   （`skills/<名>/scripts/*.sh`，带 +x）。卡片上要看得见"带了几个定义、多少支持文件"，
       *   采纳时它们要真的落库（`agents/<id>/agents/`），不是只写在候选目录里。
       */
      `    mkdir -p "$PWD/agent-draft/会议纪要助理/agents" "$PWD/agent-draft/会议纪要助理/skills/meeting-notes-format/scripts"`,
      `    cat > "$PWD/agent-draft/会议纪要助理/agents/meeting-clerk.toml" <<'PROBE_MAKER_EOF'`,
      PROBE_AGENT_SUBAGENT_TOML,
      'PROBE_MAKER_EOF',
      `    cat > "$PWD/agent-draft/会议纪要助理/skills/meeting-notes-format/scripts/lint.sh" <<'PROBE_MAKER_EOF'`,
      PROBE_AGENT_SKILL_SCRIPT,
      'PROBE_MAKER_EOF',
      `    chmod +x "$PWD/agent-draft/会议纪要助理/skills/meeting-notes-format/scripts/lint.sh"`,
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
      /*
       * ★★ D355（使用者："哪些过程显示是必要的，我想尝试精简一些"）：这一支除了长回复，
       *   还要发**一次工具调用 + 一条工具输出**——探针要量"一次调用只占一行 / 一条输出只占
       *   一行"（默认收起时被压成首行摘要），以及点「展开全部」之后全文才出来。
       *
       *   · 命令故意写长（> 60 字）：短了量不出"截断成一行"这件事；
       *   · 输出故意写**多行**：这样"默认一行"与"展开后多行"才有区别。
       *   ⚠️ 两条都用 `printf '%s\\n' '<json>'`：JSON 里有双引号，用单引号包住最省事，
       *     反斜杠只出现在 printf 的格式串里。
       */
      `  *${PROBE_CHAT_LONG_MARKER}*)` +
        /*
         * ⚠️ D356（使用者："比如 command，只显示了一个 `{`"）：`input` 故意写成**和真机
         *   一样多键**（codex 的 `command` 有 13 个键，`command` 只是其中之一）——
         *   只写单键那种形状，"美化 JSON 之后首行是个 `{`"这个坑根本量不出来。
         */
        ` printf '%s\\n' '{"type":"tool_use","name":"command","input":{"type":"commandExecution","id":"call_probe","command":"/bin/zsh -lc echo 探针：这是一条故意写得很长的命令，用来确认它会被压成一行摘要而不是铺满整个宽度，超过六十个字就该截断","cwd":"/tmp","exitCode":0,"status":"completed"}}'` +
        ` '{"type":"tool_result","name":"command","output":"探针工具输出的第一行\\n第二行：这里是输出里的细节，默认不该出现\\n第三行：同上"}'` +
        ` '{"type":"text","text":"${PROBE_CHAT_LONG_HEAD}"}'; exit 0 ;;`,
      '  *) echo "agent-cli: 探针假 CLI 只服务起草那一屏（其余 run 保持"跑不起来"的原样）" >&2; exit 127 ;;',
      'esac',
      '',
    ].join('\n'),
    'utf8',
  )
  fs.chmodSync(script, 0o755)
}
/*
 * ⚠️ D333：这里原来是 `PROBE_STUB_DRAFT_LINE`（起草 run 里假 CLI 吐的那一行）与
 *   `PROBE_DRAFT_MARKER`（内置起草者身份里的记号）。沉淀退场、那条"挂住 1800s"的分支也删了
 *   ⇒ 两个常量没有读者，一起删（留着就是硬约束 5 说的死接口）。
 */
/**
 * ★ D263：把聊天流撑长的假回复（一段中文长文，**没有换行**——JSON 里换行要转义，
 * 而这一条只要"够高"就行）。
 */
const PROBE_CHAT_LONG_MARKER = 'PROBE-CHAT-LONG'
const PROBE_CHAT_LONG_HEAD =
  '探针夹具：这是一段用来把聊天流撑出滚动条的长回复，重复 ' +
  '一二三四五六七八九十'.repeat(90) +
  ' 结束。'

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
/**
 * ★★ D536：假 CLI 写的**自带 subagent 定义**与**脚本支持文件**（与真机候选同构）。
 * 定义用 `.toml`（codex 读的那一种）——扩展名分流是入库与注入两边共同的判据。
 */
const PROBE_AGENT_SUBAGENT_TOML = [
  'name = "meeting-clerk"',
  'description = "纪要整理：把一段会议记录收成一页（探针夹具）"',
  'developer_instructions = "只做纪要，不改原文。"',
].join('\n')

/** 带 +x 的脚本：落库后要保住可执行位（D536 与 D388 同一条口径）。 */
const PROBE_AGENT_SKILL_SCRIPT = ['#!/bin/sh', 'echo "lint 纪要格式"', ''].join('\n')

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
      /*
       * ★ D426：本机目录里的技能扫哪几个目录——夹具指到 SCRATCH（见上面那一组夹具）。
       *   真实 daemon 没有这个旗标，它看的是 `~/.claude/skills` 这些。
       */
      '--skill-scan-dirs',
      Object.entries(fixtureSkillDirs)
        .map(([id, dir]) => `${id}=${dir}`)
        .join(','),
      /*
       * ★★ D460：安装清单现在**缺省从 GitHub 取**（数据与主程序分离）。探针的 daemon
       *   是离线的一次性脚手架，让它去连网等于给整份检查加一个外部依赖（网络一抖
       *   这一页就红，而红的不是布局）。所以显式指到**仓库里那份真数据**：判据量到的
       *   仍是真清单，只是不走网络。
       */
      '--skills-catalog',
      path.join(ROOT, 'data', 'catalog', 'skills.json'),
      /*
       * ★★ D462：设置文件**必须指到临时目录**。缺省它在 `~/.agentdeck/settings.json`
       *   ——那是使用者的真实文件：探针读它会受"使用者配了什么"影响（判据飘），
       *   更糟的是有人会在那个文件里放 token。这条与 `--skill-scan-dirs` 同一个纪律。
       */
      '--settings',
      path.join(dataDir, 'settings.json'),
      '--allow-builtin-edits',
      /*
       * ★ 探针要先往 `workflow-runs/` 落一条 `waiting-human` 的夹具、再重启 daemon 让它
       *   读进来（`tasks.wfRunGateCard`）。而 D415 的启动对账会在那一刻把每条
       *   `waiting-human` 标成失败——夹具被**自己的重启**杀掉，那条判据自 D415 起就是红的
       *   （夹具文件里写着对账的理由："daemon 重启时这条编排正停在「等人确认」…"）。
       *   这个口子只给夹具 daemon：真实 daemon 不带，重启打断的运行照旧当失败收口。
       */
      '--keep-interrupted-workflows',
      // ★ D349：短 id（`#XXXXXXXX`）现在**默认不显示**，`--debug` 起 daemon 才显示。
      //   探针恰恰要量那一格（六页各一条判据：位置、可点、两处同一条），所以这里必须打开。
      //   顺带这也是"旗标真的通到界面"的端到端证据之一（接口在 `debug-view.test.ts`）。
      '--debug',
      /*
       * ★★ D382：**这个一次性 daemon 的全局默认 runtime 指向假 CLI**。
       *
       * 不写这一条时它落到 `options.runtimeKey ?? 'claude'` = **真的 claude**：
       * 任何 `runtimeKey: 'default'` 的智能体（夹具、内置那些）一旦起 run 就会真调
       * Claude Code。D377 已经把夹具智能体钉成 `generic` 了，但那靠的是"每个夹具都
       * 记得钉"——这一条从**根上**断掉：默认就是 `generic`（PATH 最前面垫着假 `agent-cli`）。
       * 于是即便将来有人写了一条用 `default` 夹具的判据，也只会落到假 CLI 上；
       * 真跑了真 CLI 的话，`probe.realCliRuns` 那条判据照样会红（双保险）。
       */
      '--runtime-key',
      'generic',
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

/*
 * ⚠️ 这三个路径必须**声明在 `startDaemon()` 之前**：`--skill-scan-dirs` 是在
 *    `startDaemon()` 里拼的，而 `const` 的暂时性死区会让"先调用、后声明"当场抛
 *    `ReferenceError: fixtureSkillDirs is not defined`（第一版就是这么炸的——
 *    与这个文件里 `issueFixtureId` 那次同一个坑）。目录**造**得晚一点没关系
 *    （探针页第一次扫目录远在 Chrome 起来之后），声明不能晚。
 */
const fixtureSkillDirRoot = path.join(SCRATCH, 'fixture-skill-dirs')
const fixtureSkillDirs = {
  claude: path.join(fixtureSkillDirRoot, 'claude'),
  codex: path.join(fixtureSkillDirRoot, 'codex'),
  /*
   * ★★ D434（使用者："觉得如果没有 ~/.agents/skills 也会有错误提示，是这样的吗"）：
   *   **这个目录故意不建**——它就是"一台机器上没有第三个候选目录"的那种情况
   *   （只用 Claude / Codex 的人常见）。判据要能看到：界面上**没有它的开关**、
   *   **也没有任何"读不了"的警告**，而接口里它 `exists: false`、`error: null`。
   */
  agents: path.join(fixtureSkillDirRoot, 'agents'),
}
/** 夹具里**故意不存在**的候选（`agents`）：谁要造东西进去就是在毁这条判据。 */
const MISSING_SKILL_DIR_ID = 'agents'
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
  } catch {
    // 没有残留进程时 `pkill` 返回 1：这不是失败
  }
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

  // ☎ 再造**一个执行者**（不造 run）：探针要测"换默认智能体"，而首启播种的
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
      // ★★ D377：**`runtimeKey` 必须钉成 `generic`**（假 CLI）。不钉的话它跟随
      //   这个一次性 daemon 的全局默认 = **真的 claude**：探针每跑一次就真调一次
      //   Claude Code（实测 4 次、每次 ~22k prompt token），而且因为配置隔离落在
      //   `.cache/layout-probe/data/claude-config/`（每次探针都重造）里，事后一点痕迹
      //   都查不到。使用者是在自己的网关监控里发现这批流量的。
      body: JSON.stringify({ name: '探针用的执行者', runtimeKey: 'generic' }),
    })
    if (!res.ok) log(yellow(`⚠ 造夹具 agent 失败（HTTP ${res.status}）——换默认那几条会空过`))
  } catch (err) {
    log(yellow(`⚠ 造夹具 agent 时出错：${err}`))
  }

  /*
   * ★★ D514（使用者："技能列表太长，导致显示超出界面"）：造一个**带很多条独有技能**的
   *   智能体，给"长列表不许把页面撑开"那条判据用。
   *
   * ⚠️ 必须在**这里**（Node 侧、真实时间）造：探针跑在 `--virtual-time-budget` 下，
   *   setTimeout 是虚拟的而网络是真的——在探针里"创建 → 等界面刷新"会看早（上面那段
   *   注释记的就是同一条教训）。
   */
  try {
    const made = await fetch(`${base}/api/agents`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '长列表智能体', runtimeKey: 'generic' }),
    }).then((r) => (r.ok ? r.json() : null))
    if (made?.id) {
      for (let i = 0; i < 30; i += 1) {
        const name = `zz-filler-${String(i).padStart(2, '0')}`
        await fetch(`${base}/api/agents/${encodeURIComponent(made.id)}/skills/${name}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            body: `---\nname: ${name}\ndescription: 长列表夹具\n---\n正文\n`,
          }),
        })
      }
      log(dim('  长列表夹具：智能体「长列表智能体」+ 30 条独有技能'))
    } else {
      log(yellow('⚠ 造「长列表智能体」失败——那条判据会红'))
    }
  } catch (err) {
    log(yellow(`⚠ 造长列表夹具时出错：${err}`))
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
          // ★★ D377：同「探针用的执行者」——不钉 runtimeKey 就会真调 claude。
          name: '探针用的技能执行者',
          runtimeKey: 'generic',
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
    /*
     * ★ D505：`结论.md` 里带一条**指向另一份夹具文件的相对链接**——查看器里点它
     *   应当就地打开 `notes/deep.txt`，并且出现「返回」。链接是相对**这份文档所在目录**
     *   写的（根目录 ⇒ 直接写 `notes/deep.txt`），与真文档里 `[bug-fix](skills/…)` 同形。
     */
    /*
     * ★ D507：末尾再放一条**不存在**的路径——查看器要把它渲染成"淡化、不可点"，
     *   而不是一条点开必然 404 的蓝链接（D466 的规矩）。
     */
    put(
      '结论.md',
      '# 结论\n\n夹具目录里的产出。见 [备注](notes/deep.txt)。\n\n还在正文里提到 `no-such.md`。\n' +
        // ★ D508：行内代码里的**命令**（使用者报的形态）——不能被当成文件
        '\n跑一下 `node scripts/no-such.mjs` 就行。\n' +
        '\n定位示例：[长文第 81 行](长文.md:81)。\n' +
        // ★ D509：作者**明写**的链接但目标不存在——这一条要淡化、不可点（与上面自动识别的那条不同）
        '\n作者写的：[缺失的链接](no-such-link.md)。\n',
    )
    put('notes/deep.txt', 'deep\n')
    /*
     * ★ D505：一份**够长**的 Markdown（要滚起来才谈得上"回到原处"）。
     *   底部长文那句话里带相对链接——探针先滚到中间再点它，返回后量滚动位置。
     */
    put(
      '长文.md',
      '# 长文\n\n' +
        Array.from({ length: 120 }, (_, i) => `第 ${i + 1} 段：读起来要往下滚很多屏才算数。\n`).join('\n') +
        '\n末尾：见 [备注](notes/deep.txt)。\n',
    )
    put('.claude/skills/probe-fixture/SKILL.md', '# 注入物\n')
    put('.agentdeck/context/probe.md', '上下文\n')
    /*
     * ★ D374：**这两样也是平台写的**，文件栏必须把它们标成注入物（弱化 + 排在产出后面），
     *   而不是显示成 "agent 做了什么"。使用者的原话是「attachments/ 显示得像 agent 的产出」。
     *   夹具里必须真的存在——只断言"清单里有这个名字"是空过的写法。
     */
    put('attachments/上一轮带的材料.md', '材料\n')
    put('material/agent-maker/api.md', '# 写法资料\n')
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
    /*
     * ★ 源码高亮与“渲染 / 原文同高”的夹具：
     *   · Makefile 没有扩展名，C / C++ / Python / Shell 各有自己的公共高亮模块；
     *   · `.py` / `.sh` 故意带执行位，验证它们仍然进入 FileViewer（而不是被当成
     *     “可执行文件”直接推出查看器）；
     *   · JSON 故意保留非标准缩进，渲染面必须逐字保持原有换行；
     *   · `long.c` 足够长，才能同时量“填满浮层”和“行号跟随滚动”。
     */
    put('Makefile', '# probe makefile\nCC ?= cc\n\nall: sample\n\t@echo "built"\n')
    put(
      'sample.c',
      '#include <stdio.h>\n\nint main(void) {\n  puts("hi");\n  return 0;\n}\n',
    )
    put(
      'sample.cpp',
      '#include <iostream>\n\nint main() {\n  std::cout << "hi" << std::endl;\n  return 0;\n}\n',
    )
    put(
      'report.py',
      '#!/usr/bin/env python3\n\ndef main():\n    print("hi")\n\nif __name__ == "__main__":\n    main()\n',
    )
    put(
      'run.sh',
      '#!/bin/sh\nset -eu\nif [ "$#" -gt 0 ]; then\n  echo "$1"\nfi\n',
    )
    put('config.json', '{\n  "name": "probe",\n  "count": 2,\n  "nested": {\n    "ok": true\n  }\n}\n')
    put(
      'table.csv',
      ['name,count,note', ...Array.from({ length: 20 }, (_, i) => `row-${i + 1},${i + 1},ok`)].join('\n') +
        '\n',
    )
    put(
      'tall.svg',
      '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="3000">' +
        '<rect width="100%" height="100%" fill="#234"/>' +
        '<text x="20" y="40" fill="white">tall fixture</text></svg>',
    )
    put(
      'long.c',
      Array.from({ length: 120 }, (_, i) => `int value_${i + 1} = ${i + 1};`).join('\n') + '\n',
    )
    if (process.platform !== 'win32') {
      fs.chmodSync(path.join(chatFilesDir, 'report.py'), 0o755)
      fs.chmodSync(path.join(chatFilesDir, 'run.sh'), 0o755)
    }
    put('blob.bin', Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x41, 0x42, 0x00, 0xff]))
    // 没有 NUL、但不是合法 UTF-8 的二进制：只看 NUL 的旧判据会把它交给文本面
    put('legacy-bytes.qqq', Buffer.from([0xd6, 0xd0, 0xce, 0xc4]))
    /*
     * ★ D503：一份**真 PDF**（最小可渲染的那种：一页 + 一个黑块）。
     *   判据量的是"PDF 的 iframe 不带 `sandbox` 属性 + 服务端那条 CSP 照旧"——
     *   就是实测能渲染的那一组。造不出 PDF 就读不出这条判据，所以夹具必须是**合法**
     *   PDF（带 xref 与 trailer），不能只放一个 `%PDF-` 头。
     */
    const pdfFixture = (() => {
      const content = '0.06 0.06 0.06 rg\n40 320 255 380 re\nf'
      const objs = [
        '',
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 420 595] /Contents 4 0 R /Resources << >> >>',
        `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
      ]
      let out = '%PDF-1.4\n'
      const offsets = []
      for (let i = 1; i < objs.length; i++) {
        offsets[i] = Buffer.byteLength(out)
        out += `${i} 0 obj\n${objs[i]}\nendobj\n`
      }
      const xref = Buffer.byteLength(out)
      out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`
      for (let i = 1; i < objs.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
      out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
      return out
    })()
    put('夹具.pdf', pdfFixture)
    put('big.py', Array.from({ length: 40000 }, (_, i) => `x${i} = ${i}`).join('\n') + '\n')
    put('large-lines.txt', '00000000\n'.repeat(1_100_000))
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
  /*
   * ══════════════════════════════════════════════════════════════════
   * 本机目录里的技能（D426）
   * ══════════════════════════════════════════════════════════════════
   *
   * ★ 使用者定的事（这一组夹具就是为它造的）：
   *   「技能列表可以看到 ~/.agents/skills 下的 skill」、
   *   「可以设定可以看到哪些目录」、
   *   「智能体选择到这 3 个目录的 skill 后，自动复制到 .agentdeck 目录中」。
   *
   * 所以这里造**两个**目录（claude / codex），每份夹具管一件判据：
   *
   *   ① `claude/probe-claude-skill`   —— 「装进来」要量的就是它（装完要落进库）；
   *   ② `codex/probe-codex-skill`   —— 智能体页勾选它、保存时**自动收编**要量的就是它；
   *   ③ `probe-dup-skill` **两个目录各一份**（claude 那份更旧、codex 那份更新）
   *      —— 同名合并成一行、装「最近改过的那一份」要量的就是它；
   *   ④ `claude/probe-no-skillmd/` —— 没有 SKILL.md 的空目录（"看到了但没列出来"要
   *      带原因说出来）；
   *   ⑤ `claude/probe-symlink-skill` —— 一条**符号链接**（不跟随、但接口要报，界面不说）。
   *
   * ★★ D434：第三个候选（`agents`）**故意不建**——"这台机器上没有 ~/.agents/skills"
   *   正是使用者问的那种情况：它不该画开关、也不该弹"读不了"。
   *
   * ⚠️ 目录写在 SCRATCH 里（`.cache/layout-probe/`），仓库外一个字节都不写；
   *   而它们**不是**真实家目录——daemon 由 `--skill-scan-dirs` 指过来（否则这一段
   *   只能依赖跑探针那台机器上恰好装了什么，那种判据迟早红，而且红得跟被测的东西无关）。
   */
  try {
    const writeSkill = (dir, slug, summary, mtimeIso = null) => {
      const target = path.join(dir, slug)
      fs.mkdirSync(target, { recursive: true })
      fs.writeFileSync(
        path.join(target, 'SKILL.md'),
        `---\nname: ${slug}\ndescription: ${summary}\n---\n\n# ${slug}\n\n${summary}\n`,
      )
      // ★ 判"装最近改过的那一份"必须让两个副本的 mtime **真的不同**——一次写出来的
      //   文件 mtime 可能同一毫秒，那时规则退化成按路径排序（确定性有了，"最近"没量到）。
      if (mtimeIso !== null) {
        const at = new Date(mtimeIso)
        fs.utimesSync(path.join(target, 'SKILL.md'), at, at)
      }
    }
    for (const [id, dir] of Object.entries(fixtureSkillDirs)) {
      // ⚠️ D434：`agents` 是**故意不存在**的那个候选，不建它（建了这条判据就白量了）
      if (id === MISSING_SKILL_DIR_ID) continue
      fs.mkdirSync(dir, { recursive: true })
    }
    writeSkill(fixtureSkillDirs.claude, 'probe-claude-skill', '探针夹具：本机目录里能收编的那一条。')
    writeSkill(fixtureSkillDirs.codex, 'probe-codex-skill', '探针夹具：要在智能体页勾选并自动收编的那一条。')
    // 同名两份：claude 那份更旧、codex 那份更新 ⇒ 界面该指 codex、装 codex 那份
    writeSkill(fixtureSkillDirs.claude, 'probe-dup-skill', '探针夹具：同名两份（旧的那份）。', '2024-01-01T00:00:00Z')
    writeSkill(fixtureSkillDirs.codex, 'probe-dup-skill', '探针夹具：同名两份（新的那份）。', '2025-06-01T00:00:00Z')
    // 没有 SKILL.md 的空目录：要出现在"跳过"那句话说的地方
    // ⚠️ D434：原来挂在 `agents` 下，现在那个候选**故意不存在**了 ⇒ 搬到 `claude`
    fs.mkdirSync(path.join(fixtureSkillDirs.claude, 'probe-no-skillmd'), { recursive: true })
    /*
     * ★★ D433（使用者："如下这样的错误不需要显示"）：**符号链接那一种界面上不显示**。
     * 所以夹具里要真的有一个链接——不然这条判据是在量空气（"没有链接 ⇒ 没显示"永远成立）。
     * 指向 claude 那份（`probe-claude-skill`）：这正是真实的用法（"两个工具共用一份"），
     * 也正是使用者机器上那条 `baoyu-markdown-to-html` 的形状。
     */
    try {
      // ⚠️ D434：同上——`agents` 不存在了，链接放在 `claude` 里（指向同一目录里的另一条技能）
      fs.symlinkSync(
        path.join(fixtureSkillDirs.claude, 'probe-claude-skill'),
        path.join(fixtureSkillDirs.claude, 'probe-symlink-skill'),
        'dir',
      )
    } catch (err) {
      // Windows 无权限时造不出链接：如实说一句，那两族判据会说"没量到"（不假绿）
      log(yellow(`⚠ 造符号链接夹具失败（${String(err)}）——符号链接那两条判据会量不到`))
    }
  } catch (err) {
    log(yellow(`⚠ 造本机技法目录夹具时出错：${err}`))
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

  /*
   * ⚠️ D333：这里原来是 `crystalFixture`——沉淀那一族夹具的九个 id（草稿 / 改版 / 源 run /
   *   已入库那份 / 真跑起来的起草 / 目标态源 / 兄妹草稿 / 人工改稿 / 没交产出）。
   *   沉淀整条退场 ⇒ 这个对象与所有赋值一起删。它上面那条注释里的教训仍然成立：
   *   **夹具之间不许互相消费**（入库会给 run 打 `crystallized`，下次找"进行中草稿"就跳过它）。
   */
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
        /*
         * ⚠️ D333：这里原来是**沉淀草稿**这一族夹具的全部写法——`makeSource` 造源 run、
         *   `makeDraft` 往 store 里直写一条起草 run（带 `skill/` 与 `material/`）、四条不同用途的源、
         *   五条草稿（第一版 / 兄妹 / 改版 / 人工改稿 / 没交产出），以及它们各自的 `appendRunMessage`。
         *   沉淀整条退场 ⇒ 全删（这一段当时是唯一让审阅页量得到东西的来源）。
         *   ⚠️ 这个 phase 本身**还活着**：下面「未通过 / 等人确认」两条编排夹具与聊天文件夹具
         *   仍靠它（停一次 daemon → 写 store → 再起），理由见那两段自己的注释。
         */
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
      /**
       * ☎ ⚠️ D333：**`probe-mine` 这条"我提炼的"技能要在这里写进 store。**
       *
       * 它原来是沉淀入库（`POST /api/crystallize/commit`）的产物；那条链退场之后，技能页
       * 那条判据（"提炼那条的来源行写成 `来源: mine:<名字>`"）就没有夹具可量了——而它量的
       * 是**技能页**（与沉淀无关，不能跟着删）。
       *
       * 为什么在这里写、而不是往 `skills-mine/` 扔一个目录：技能是**store 里的记录**
       * （正文从 `<mineRoot>/<名字>/SKILL.md` 读回，见 `FileStore#hydrate`），只放目录
       * 不会被列出来。走 `store.insertSkill` 就与 `skill-adopt.ts` 入库时做的那一下**同构**
       * （`source: 'mine'` + `sourceRef: mine:<名字>`）。两条路都要：记录 + 磁盘上的正文。
       */
      {
        const name = 'probe-mine'
        const body =
          '---\nname: probe-mine\ndescription: 探针夹具：一条"我提炼的"技能\n---\n\n# probe-mine\n\n夹具。'
        const dir = path.join(skillsMineRoot, name)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, 'SKILL.md'), body)
        const nowMs = Date.now()
        await store.insertSkill({
          id: ulid(),
          workspaceId,
          name,
          description: '探针夹具：一条"我提炼的"技能',
          body,
          verdictSchemaVersion: 1,
          source: 'mine',
          sourceRef: `mine:${name}`,
          version: null,
          createdAt: nowMs,
          updatedAt: nowMs,
        })
      }
    } finally {
      await store.close()
    }
  } catch (err) {
    log(yellow(`⚠ 造 store 级夹具时出错：${err}`))
  }
  daemon = startDaemon()
  if (!(await waitFor(base, 20_000))) {
    log(red('✗ 第二次 daemon 没起来。它的输出：'))
    for (const l of daemonLog.split('\n').slice(-12)) log('  ' + l)
    throw new DaemonDown()
  }

  /*
   * ⚠️ D333：这一段原来起一条**真的在跑**的起草 run（量“起草中”那一屏），外加只服务
   *   沉淀的三段夹具：改内置**起草者**的身份塞记号（`PROBE_DRAFT_MARKER`）、
   *   `POST /api/crystallize/draft`、`POST /api/crystallize/commit`（造“已入库那份草稿”）。
   *   沉淀整条退场 ⇒ 全删。
   *
   *   ⚠️ 上面那段「记忆整理者改挂假 CLI」**留着**（它是记忆那条链的，与沉淀无关）；
   *   起草者（技能生成者）本身也还活着——探针“技能生成者”那一节自己会把它改挂到假 CLI，
   *   不要因为这段被删就在别处再改它一次。
   *
   *   ★ 这段注释里记着的坑仍然有效：写一条 `running` 的夹具 run 会**假绿**——daemon 起时
   *   `reconcileInterruptedRuns`（FR-RUNTIME-11）把非终态 run 收成 `failed`，量到的是另一屏。
   */
  /*
   * ☎ ★ 分批第 244 批（**与沉淀无关，D333 时特意留下**）：**内置「记忆整理者」也要指向假 CLI**。
   *
   * 它的默认 runtimeKey 是 `'default'`（跟随全局默认），而这个一次性 daemon 的全局默认是
   * **真的 claude**——不拦下来的话，「整理成记忆」那条分析 run 会在探针里**真跑一次真 CLI**：
   * 既花额度（NFR-T-01，实测一次约 0.11 美元），也让那条判据永远量不到候选（界面停在那句
   * "它没挑出值得长期记住的东西"）。假 CLI 按**工作目录**（`memory-tidy-<id>`）认出它，
   * 于是只要把 runtime 改成 `generic`（PATH 最前面垫着假 `agent-cli`）就够了。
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
        /*
         * ★★ D377：夹具智能体钉假 CLI（它们只用来量列表行高，不该起任何 run；
         *   钉上之后即便将来某条判据真的发了一句话，也不会调到真 CLI）。
         * ⚠️ 但**「短名」要留 `default`**：`agents.runtimeOptionsNoDefault` 那条判据
         *   就是选它来量"runtime 选择器的选项与身份接口一致"——它若挂一个不在身份接口
         *   里的 runtime（`generic`），界面会按"当前值"多画一个选项（界面是对的），
         *   那条判据就红。它同样只被列出/被打开，不发任何一句话。
         */
        body: JSON.stringify({
          name,
          instructions: '由 tools/layout-probe 造的夹具。',
          runtimeKey: name === '短名' ? 'default' : 'generic',
        }),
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
        // ⚠️ D333：这里原来还有八个 `&crystal*=` 夹具 id（沉淀审阅页的草稿 / 素材源 /
        //    兄妹草稿 / 人工改稿 / 没交产出 / 目标态 / 改版），沉淀退场 ⇒ 一起删。
        `&verdictRun=${encodeURIComponent(verdictRunId)}` +
        `&gateRun=${encodeURIComponent(gateRunId)}` +
        // ★ D426：本机目录夹具的根（探针在 URL 上收到它，才可能说出"是不是那三个目录里的"）
        `&localSkillsRoot=${encodeURIComponent(fixtureSkillDirRoot)}` +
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
    /*
     * ★★ D377：**探针里一次真 CLI 都不许跑**（NFR-T-01）。
     *
     * 原来这条纪律只靠"夹具智能体记得把 runtimeKey 改成 generic"来维持，而
     * `探针用的执行者` / `探针用的技能执行者` 都没钉 ⇒ 它们跟随这个一次性 daemon 的
     * 全局默认（**真的 claude**）⇒ 每次 `pnpm run probe:layout` 都会真调 Claude Code
     * 4 次左右（每次 ~22k prompt token），而且配置隔离落在 `.cache/layout-probe/data/` 里、
     * 下一次探针就被整个重造，**事后查不到任何痕迹**。使用者是在自己网关的监控里
     * 发现这批 `claude_code` 流量的（2026-11-29）。
     *
     * 所以这里不靠"记得"：跑完之后**读 daemon 的审计流水**，只要有一条 run 的
     * `runtimeDescriptorKey` 不是 `generic`，这条就红，并且把 runId 点出来。
     */
    facts['probe.realCliRuns'] = (() => {
      const out = { counted: 0, runs: [] }
      const auditDir = path.join(dataDir, 'logs', 'workspaces')
      let workspaces = []
      try {
        workspaces = fs.readdirSync(auditDir)
      } catch {
        return { counted: null, runs: [], reason: '读不到 audir 目录' }
      }
      for (const ws of workspaces) {
        const file = path.join(auditDir, ws, 'audit', 'audit.jsonl')
        if (!fs.existsSync(file)) continue
        const latest = new Map()
        for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
          if (line.trim() === '') continue
          let row
          try {
            row = JSON.parse(line)
          } catch {
            continue
          }
          if (row.op === 'put') latest.set(row.id, row.value)
        }
        for (const v of latest.values()) {
          out.counted += 1
          if (v.runtimeDescriptorKey !== 'generic') {
            out.runs.push({ runId: v.runId, runtime: v.runtimeDescriptorKey })
          }
        }
      }
      return out
    })()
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
    } catch {
      // SIGTERM 之后它通常已经退了：打不到的 SIGKILL 不算失败
    }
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
