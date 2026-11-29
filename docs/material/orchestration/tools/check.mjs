#!/usr/bin/env node
/**
 * **编排候选自查工具**（D397）：生成完跑它，按 ❌ 改，改完再跑。
 *
 *   node material/orchestration/tools/check.mjs workflow-draft/<编排名>
 *   node material/orchestration/tools/check.mjs --all          # 把这个目录下所有候选都查一遍
 *
 * 做两件事，都不要 CLI、不要额度：
 *   ① **静态检查**：语法、引用了不存在的人、调了不是原语的东西、顶层 return、
 *      没人写 `落盘：`、绝对路径、承诺跨期却没状态文件、多人交付名不一致；
 *   ② **预演**：用假的 `agent/gate/flow/loop/parallel/route` 把 `main.js` 真的跑一遍，
 *      看"跑得完跑不完"——代码自己抛错、`agent()` 构造了却没 await（那一步等于不存在）、
 *      `await` 型死循环（超过步数上限就中断）。
 *
 * ## 预演怎么"模拟 agent 的返回"（D399）
 *
 * 假 agent 不是只有一种回复——同一份代码在不同回复下会走不同的路（返工轮、失败分支、
 * 按回复内容分支）。所以预演默认跑**两个情景**：
 *   · **通过情景**：每个 agent 都回"结论：通过"（一把过）；
 *   · **打回情景**：把关者回"不通过"（撞满 maxRounds）——看**失败那条路**有没有落点
 *     （原则 3：要么有人把"未通过"写成文件，要么 throw 让整条 failed）。
 *
 * 还可以在候选目录里放一份 `mock.json` 自己控制（相当于给这条编排写的测试夹具）：
 *
 *   { "replies": { "审校员": ["不通过：第 1 轮的打回意见", "结论：通过"] } }
 *
 * 每个名字给一串回复，按调用顺序取；用完了就重复最后一个。这样返工后通过、
 * 某一步产出特定文本才走的分支，都能真的被走到。
 *
 * 退出码：0 = 没发现 ❌；1 = 有 ❌（改完再跑）；2 = 用法/读文件错误。
 *
 * ⚠️ 预演**不验证真实产出**（假回复不写文件）：工作目录里有没有文件，要真跑一次才知道。
 * ⚠️ 纯同步死循环（`while(true){}`，中间没有 await）预演也拦不住——与真跑时的暴露面相同。
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

const USAGE = `用法：
  node material/orchestration/tools/check.mjs <候选目录>      # 例如 workflow-draft/周报流水线
  node material/orchestration/tools/check.mjs --all           # 默认 workflow-draft/ 下所有候选

退出码：0 没发现 ❌ · 1 有 ❌（改完再跑）· 2 用法或读文件错误`

/** 假执行最多跑多少步（防 `await` 型死循环）。 */
const MAX_STEPS = 200
/** 预演最多跑多久（毫秒）。 */
const TIMEOUT_MS = 2000
const CANNED = '结论：通过\n\n（预演：这一步的产出由假执行给出，不代表真实内容）'

const out = { errors: [], warns: [], notes: [] }
function addError(message) {
  out.errors.push(message)
}
function addWarn(message) {
  out.warns.push(message)
}

/* ────────────────────────── 静态检查 ────────────────────────── */

/** 绝对路径的三种形状（POSIX 系统根 / Windows 盘符 / `~/`）。 */
const ABS_PATTERNS = [
  /(?:^|[^\\w:/])(\/(?:Users|home|root|Volumes|mnt|opt|var|private|tmp)\/[^\s'"`)\]]*)/g,
  /(?:^|[^\\w])[A-Za-z]:\\[^\s'"`)]+/g,
  /(?:^|[^A-Za-z0-9_.])~\/[^\s'"`)]+/g,
]

function findAbsolutePaths(text) {
  const withoutUrls = text.replace(/https?:\/\/[^\s'"`)]+/g, '')
  const hits = []
  for (const re of ABS_PATTERNS) {
    re.lastIndex = 0
    for (const m of withoutUrls.matchAll(re)) {
      const hit = (m[1] ?? m[0]).trim()
      if (hit !== '' && !hits.includes(hit)) hits.push(hit)
    }
  }
  return hits
}

/**
 * 数"顶层 return"：不在嵌套函数（箭头 / function）里的那些。
 *
 * ⚠️ 与 `apps/daemon/src/workflow-candidate.ts` 的 `countTopLevelReturns` **同一套算法**
 * （那份是 D261 定的口径：判定函数里的 return 是它自己的返回值，不能算编排的死代码）。
 * 改一处就要改另一处——`material-check-tool.test.ts` 有"两边不许漂"那条判据盯着。
 */
function countTopLevelReturns(cleaned) {
  const fnDepth = []
  let count = 0
  let pendingArrow = false
  let pendingFunction = false
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]
    const prev = cleaned[i - 1] ?? ''
    if (ch === '=' && cleaned[i + 1] === '>') {
      pendingArrow = true
      i += 1
      continue
    }
    if (ch === '{') {
      fnDepth.push(pendingArrow || pendingFunction)
      pendingArrow = false
      pendingFunction = false
      continue
    }
    if (ch === '}') {
      fnDepth.pop()
      continue
    }
    if (/[\w$]/.test(prev)) continue
    if (ch === 'r' && /^return\b/.test(cleaned.slice(i, i + 6))) {
      if (!fnDepth.some(Boolean)) count += 1
      i += 5
      continue
    }
    if (ch === 'f' && /^function\b/.test(cleaned.slice(i, i + 8))) {
      pendingFunction = true
      i += 7
    }
  }
  return count
}

async function readText(path) {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

/** 读一个候选目录，做静态检查（返回用于预演的代码 + 已知人名）。 */
async function staticCheck(absDir) {
  const codeText = await readText(join(absDir, 'main.js'))
  const code = codeText ?? ''
  const agents = []
  let hasDeliverableLine = false
  const deliverableNames = []

  let agentDirs = []
  try {
    agentDirs = (await readdir(join(absDir, 'agents'))).filter((d) => !d.startsWith('.'))
  } catch {
    agentDirs = []
  }
  for (const dir of agentDirs) {
    const instructions = (await readText(join(absDir, 'agents', dir, 'instructions.md'))) ?? ''
    agents.push({ name: dir, instructions })
    if (/^\s*(?:[-*+]|\d+\.)?\s*落盘[:：]\s*\S/m.test(instructions)) hasDeliverableLine = true
    for (const m of instructions.matchAll(/^\s*(?:[-*+]|\d+\.)?\s*落盘[:：]\s*(\S+)/gm)) {
      const name = m[1].replace(/[`，。；,;]+$/u, '')
      if (name !== '' && !deliverableNames.includes(name)) deliverableNames.push(name)
    }
  }

  // ① 语法：只构造不调用（与引擎同一条路）
  const known = agents.map((a) => a.name)
  if (code.trim() !== '') {
    try {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
      // eslint-disable-next-line no-new
      new AsyncFunction('agent', 'gate', 'flow', 'parallel', 'loop', 'route', code)
    } catch (err) {
      addError(`main.js 有语法错误：${err instanceof Error ? err.message : String(err)}`)
    }
    // ② 人名 / 原语
    const knownSet = new Set(known)
    const literals = new Set()
    for (const m of code.matchAll(/agent\s*\(\s*(['"])([^'"]*)\1/g)) {
      const nm = (m[2] ?? '').trim()
      if (nm !== '') literals.add(nm)
    }
    for (const nm of literals) {
      if (!knownSet.has(nm)) {
        addError(
          `\`agent('${nm}')\` 在 agents/ 里没有这个人（要么名字写错，要么给他补一份 agents/${nm}/instructions.md）`,
        )
      }
    }
    const PRIMITIVES = ['agent', 'gate', 'flow', 'parallel', 'loop', 'route']
    const JS_GLOBALS = [
      'await', 'console', 'Promise', 'Object', 'Array', 'JSON', 'Math', 'String', 'Number',
      'Boolean', 'Set', 'Map', 'Error', 'Date', 'RegExp', 'if', 'for', 'while', 'switch',
      'function', 'catch', 'return', 'typeof', 'new', 'do', 'try', 'finally', 'throw',
    ]
    const declared = new Set()
    for (const m of code.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1])
    for (const m of code.matchAll(/function\s+([A-Za-z_$][\w$]*)/g)) declared.add(m[1])
    const cleaned = code
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\/\/[^\n]*/g, ' ')
      .replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""')
    for (const m of cleaned.matchAll(/(^|[^.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const nm = m[2]
      if (PRIMITIVES.includes(nm) || JS_GLOBALS.includes(nm) || declared.has(nm)) continue
      addError(`\`${nm}(…)\` 不是编排原语（只有：agent / gate / flow / parallel / loop / route）`)
    }
    // ③ 顶层 return（死代码：返回值没人用）
    //    ⚠️ 只数**不在嵌套函数里**的 return——判定函数体 `(意见) => { return … }` 是正常的，
    //    不能误伤（与平台 `workflow-candidate.ts` 的 `countTopLevelReturns` 同一条口径）。
    const topReturns = countTopLevelReturns(cleaned)
    if (topReturns > 0) {
      addWarn(
        `代码里有 ${topReturns} 处**顶层** \`return\`：返回值不会出现在任何地方（平台执行完就丢）。` +
          '要么删掉那段拼出来的字，要么让结论成为某一步的产出（写文件）。' +
          '（判定函数体里的 return 是正常的，不算。）',
      )
    }
  } else {
    addError('缺 main.js（编排代码）')
  }

  // ④ 交付物
  if (agents.length > 0 && !hasDeliverableLine) {
    addWarn(
      '没有任何人写 `落盘：<文件名>`：跑完之后正文只会停在 run 日志里，工作目录里不会有文件。',
    )
  }
  if (deliverableNames.length > 1) {
    addWarn(
      `有 ${deliverableNames.length} 个人各自写了不同的交付物（${deliverableNames.join('、')}）：` +
        '先确认到底哪份是"最终交付物"。',
    )
  }

  // ⑤ 绝对路径 / 承诺跨期没落地
  const texts = [{ where: 'main.js', text: code }, ...agents.map((a) => ({ where: `「${a.name}」的指令`, text: a.instructions }))]
  for (const { where, text } of texts) {
    const hits = findAbsolutePaths(text)
    if (hits.length > 0) {
      addError(
        `${where} 里出现了绝对路径（${hits.join('、')}）：每次运行的工作目录由定时任务/运行参数给，` +
          '代码只能写相对路径（`_seen/seen.txt`、`reports/…`）。改成相对路径，或删掉这条路径。',
      )
    }
  }
  const all = texts.map((t) => t.text).join('\n')
  if (/(不重复|去重|查重|跨期)/.test(all) && !/(_seen\/|seen\.(?:txt|jsonl|md)|已处理|已用)/i.test(all)) {
    addWarn(
      '指令里说了"每次不重复 / 去重 / 跨期"，但看不到任何状态文件（`_seen/…`）。' +
        '没有状态就记不住上次做过什么，跨天去重会静默失效——要么落到固定工作目录，要么别写这句。',
    )
  }

  return { code, known }
}

/* ────────────────────────── 预演（假原语） ────────────────────────── */

/** 造一副假的可执行单元：构造不执行（与引擎同一套惰性语义），await / run 才执行。 */
function makeFakes(record, replies) {
  const executed = []
  const used = new Map()
  const makeHandle = (label, run) => {
    const handle = {
      label,
      run: async (input) => {
        executed.push(label)
        record.steps += 1
        if (record.steps > MAX_STEPS) throw new Error(`预演超过 ${MAX_STEPS} 步还没完——很可能是死循环`)
        return run(input)
      },
      then: (resolve) => resolve(handle.run('')),
    }
    return handle
  }
  /** 这个 agent 这一次的回复：mock 里有就按下标取（用完重复最后一个），否则用默认。 */
  const replyOf = (name) => {
    const list = replies?.[name]
    if (!Array.isArray(list) || list.length === 0) return CANNED
    const n = used.get(name) ?? 0
    used.set(name, n + 1)
    return String(list[Math.min(n, list.length - 1)])
  }
  const agent = (name, parser) =>
    makeHandle(`执行·${name}`, async () => {
      const text = replyOf(name)
      if (typeof parser === 'function') {
        const verdict = parser(text)
        return typeof verdict === 'string' ? { result: 'pass', message: verdict } : (verdict ?? { result: 'done', message: text })
      }
      return { result: 'done', message: text }
    })
  const gate = (text) =>
    makeHandle(`等人确认·${String(text).slice(0, 20)}`, async () => {
      record.gates += 1
      return { result: 'pass', message: CANNED }
    })
  const flow = (list, prompt) => {
    const handles = Array.isArray(list) ? list : [list]
    return makeHandle(`流水线·${handles.map((h) => h.label).join(' → ')}`, async (input) => {
      let last = { result: 'done', message: String(input ?? '') }
      for (const h of handles) last = await h.run(last.message)
      return last
    })
  }
  const parallel = (agents, prompts) => {
    const agentList = Array.isArray(agents) ? agents : [agents]
    const promptList = prompts === undefined ? [] : typeof prompts === 'string' ? [prompts] : prompts
    let pairs
    if (promptList.length === 0) pairs = agentList.map((a) => ({ a, p: '{{task}}' }))
    else if (promptList.length === 1) pairs = agentList.map((a) => ({ a, p: promptList[0] }))
    else if (agentList.length === 1) pairs = promptList.map((p) => ({ a: agentList[0], p }))
    else if (promptList.length === agentList.length) pairs = agentList.map((a, i) => ({ a, p: promptList[i] }))
    else throw new Error(`parallel 的 agents（${agentList.length}）与 prompts（${promptList.length}）数量不匹配——支持 1×N / N×N / N×1`)
    const handles = pairs.map(({ a, p }) => makeHandle(`并行·${a.label ?? '?'}`, async () => a.run(p)))
    // ★ 与引擎一致：返回**带 then 的数组**——`await parallel(...)` 会跑所有分支；
    //   不 await 就一个都不跑（这是正文里最容易漏的一步，预演正是为它准备的）
    const thenable = handles
    thenable.then = (resolve, reject) =>
      Promise.all(handles.map((h) => h.run(''))).then(resolve, reject ?? ((e) => { throw e }))
    return thenable
  }
  const loop = (executor, guard, promptOrOpts, optsIn) => {
    const opts = typeof promptOrOpts === 'object' && promptOrOpts !== null ? promptOrOpts : optsIn
    const maxRounds = Math.max(0, opts?.maxRounds ?? 1)
    return makeHandle(`把关循环·${executor.label ?? '?'}`, async (input) => {
      let attempt = 0
      for (;;) {
        const exec = await executor.run(String(input ?? ''))
        const verdict = await guard.run(exec.message)
        if (verdict.result === 'pass') {
          record.loopVerdicts.push('pass')
          return { result: 'done', message: exec.message }
        }
        if (verdict.result !== 'fail') throw new Error(`把关者输出了不认识的结果 result=${String(verdict.result)}`)
        attempt += 1
        if (attempt > maxRounds) {
          record.loopVerdicts.push('fail')
          return { result: 'fail', message: exec.message }
        }
      }
    })
  }
  const route = (map, prompt) => {
    const keys = Object.keys(map)
    return makeHandle(`路由·${keys[0] ?? '?'}`, async (input) => {
      const hit = keys.find((k) => String(input ?? '').includes(k)) ?? keys[0]
      return map[hit].run(String(input ?? ''))
    })
  }
  return { agent, gate, flow, parallel, loop, route, executed }
}

/**
 * 跑一遍（`replies` = 每个 agent 的回复序列；不给就用默认的"通过"文本）。
 *
 * 返回 `{ steps, gates, loopVerdicts, neverRan, error }`——`error` 只在"跑不完"时有值。
 */
async function rehearse(code, replies) {
  const record = { steps: 0, gates: 0, loopVerdicts: [], executed: [], error: null }
  if (code.trim() === '') return record
  const fakes = makeFakes(record, replies)
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  let fn
  try {
    fn = new AsyncFunction('agent', 'gate', 'flow', 'parallel', 'loop', 'route', code)
  } catch (err) {
    // 语法错在静态检查里已经报过一条；预演这里只说"跑不了"，不重复报同一件事
    record.syntaxError = err instanceof Error ? err.message : String(err)
    record.error = record.syntaxError
    return record
  }
  let timer = null
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), TIMEOUT_MS)
  })
  try {
    const outcome = await Promise.race([
      fn(fakes.agent, fakes.gate, fakes.flow, fakes.parallel, fakes.loop, fakes.route).then(() => 'done'),
      timeout,
    ])
    if (outcome === 'timeout') {
      record.error = `预演超时（${TIMEOUT_MS}ms）没跑完：多半是死循环或某一步永远在等。检查 while / loop 的出口。`
    }
  } catch (err) {
    record.error = `预演跑不完：${err instanceof Error ? err.message : String(err)}`
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
  // 哪些人真的跑过（后面按**所有情景的并集**判断"出现了但一次都没跑"）
  record.executed = fakes.executed.map((label) => label.replace(/^执行·/, ''))
  return record
}

/* ────────────────────────── 主流程 ────────────────────────── */

/**
 * 读候选目录里的 `mock.json`（可选）：`{ "replies": { "<agent 名>": ["回复1", "回复2"] } }`。
 *
 * 这是生成者自己写的"测试夹具"——预演据此模拟 agent 的返回，好走到返工轮 / 失败分支 /
 * 按回复内容分支的路。**写坏了不算错**：忽略并提示一句（预演是辅助，不该因为它停）。
 */
async function readMock(absDir) {
  const raw = await readText(join(absDir, 'mock.json'))
  if (raw === null) return { replies: undefined, problem: null }
  try {
    const json = JSON.parse(raw)
    const replies = json?.replies
    if (replies === undefined || typeof replies !== 'object' || replies === null || Array.isArray(replies)) {
      return { replies: undefined, problem: 'mock.json 里要有一个 `replies` 对象（{ "审校员": ["不通过", "通过"] }），已忽略' }
    }
    const clean = {}
    for (const [name, list] of Object.entries(replies)) {
      if (Array.isArray(list)) clean[name] = list.map((x) => String(x))
      else if (typeof list === 'string') clean[name] = [list]
      else return { replies: undefined, problem: `mock.json 里「${name}」的值要是字符串或字符串数组，已忽略` }
    }
    return { replies: clean, problem: null }
  } catch (err) {
    return { replies: undefined, problem: `mock.json 不是合法 JSON：${err instanceof Error ? err.message : String(err)}，已忽略` }
  }
}

/** 打回情景的回复：把关者一律回「不通过」（非把关者不受影响，它们只看自己的 mock）。 */
function failRepliesOf(agentNames) {
  const out = {}
  for (const n of agentNames) out[n] = ['不通过：预演模拟打回']
  return out
}

async function checkOne(absDir, label) {
  out.errors = []
  out.warns = []
  out.notes = []
  const parsed = await staticCheck(absDir)
  const mock = await readMock(absDir)
  if (mock.problem !== null) addWarn(mock.problem)

  // ① 通过情景（**纯默认回复**，不受 mock 影响）——这一条才是"跑得完跑不完"的结论
  const passRun = await rehearse(parsed.code, undefined)
  if (passRun.syntaxError !== undefined) {
    addWarn(`预演跑不了：${passRun.syntaxError}（语法错在 ❌ 里已经说过）`)
  }
  if (passRun.error !== null) addError(passRun.error)
  out.notes.push(
    `预演（通过情景）：跑了 ${passRun.steps} 步${passRun.gates > 0 ? `，等人确认 ${passRun.gates} 次` : ''}` +
      (passRun.loopVerdicts.length > 0
        ? `；把关循环 ${passRun.loopVerdicts.filter((v) => v === 'pass').length}/${passRun.loopVerdicts.length} 通过`
        : ''),
  )

  // ② 打回情景：把把关者一律弄成「不通过」，看失败那条路有没有落点（原则 3）
  let failRun
  if (parsed.code.trim() !== '' && passRun.error === null) {
    failRun = await rehearse(parsed.code, failRepliesOf(parsed.known))
    if (failRun.error !== null) {
      out.notes.push(
        `预演（打回情景）：最终抛错——如果这是有意的（让整条 failed、运行画面看得见）就没问题；` +
          `否则让失败分支落到某一步（原则 3）。原话：${failRun.error}`,
      )
    } else {
      const failed = failRun.loopVerdicts.filter((v) => v === 'fail').length
      out.notes.push(
        `预演（打回情景）：跑完了，${failRun.steps} 步，把关循环 ${failed} 个没通过` +
          (failRun.steps > 0 ? '（确认"未通过 + 意见"真的有人写出来或交给人看，原则 3）' : ''),
      )
    }
  }

  // ③ 自定义 mock：有就再跑一遍（这是生成者自己定义的路）
  let customRun
  if (mock.replies !== undefined && parsed.code.trim() !== '' && passRun.error === null) {
    customRun = await rehearse(parsed.code, mock.replies)
    if (customRun.error !== null) {
      out.notes.push(`预演（mock.json 情景）：跑不完——${customRun.error}`)
    } else {
      out.notes.push(
        `预演（mock.json 情景）：跑完了，${customRun.steps} 步` +
          (customRun.loopVerdicts.length > 0
            ? `；把关循环 ${customRun.loopVerdicts.filter((v) => v === 'pass').length}/${customRun.loopVerdicts.length} 通过`
            : ''),
      )
    }
  }

  /*
   * "出现了但一次都没跑"按**所有情景的并集**判断：只在失败分支/某个 mock 分支里跑的人
   * 是正常的（第一版只看"通过情景"，把收尾员误判成死代码——那样会教坏生成者）。
   */
  const ran = new Set([...passRun.executed, ...(typeof failRun !== 'undefined' ? failRun.executed : []), ...(typeof customRun !== 'undefined' ? customRun.executed : [])])
  for (const nm of parsed.known) {
    if (ran.has(nm)) continue
    addWarn(
      `\`agent('${nm}')\` 在代码里出现过，但**所有情景的预演里一次都没被执行**——句柄是惰性的：` +
        '单次要 `await agent(...)` 或 `.run(...)`；放进 `flow` / `parallel` / `loop` 里时，' +
        '**那个容器本身要被 await**（`await parallel(...)` 才会跑所有分支；`parallel(...)` 不 await 就一个都不跑）。',
    )
  }
  out.notes.push('预演不验证真实产出（假回复不写文件）；工作目录里有没有文件，要真跑一次才知道。')
}

const args = process.argv.slice(2)
if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
  console.log(USAGE)
  process.exit(args.length === 0 ? 2 : 0)
}

const targets = []
if (args[0] === '--all') {
  let names = []
  try {
    names = (await readdir('workflow-draft')).filter((d) => !d.startsWith('.'))
  } catch {
    names = []
  }
  if (names.length === 0) {
    console.error('workflow-draft/ 下没有候选可查（先按资料写出来）')
    process.exit(2)
  }
  for (const n of names.sort()) targets.push({ absDir: join('workflow-draft', n), label: n })
} else {
  targets.push({ absDir: args[0], label: args[0].split('/').filter(Boolean).pop() ?? args[0] })
}

let anyError = false
let anyWarn = false
for (const t of targets) {
  try {
    await stat(t.absDir)
  } catch {
    console.error(`候选目录不存在：${t.absDir}`)
    process.exit(2)
  }
  await checkOne(t.absDir, t.label)
  console.log(`\n## ${t.absDir}/`)
  for (const e of out.errors) console.log(`- ❌ ${e}`)
  for (const w of out.warns) console.log(`- ⚠️ ${w}`)
  for (const n of out.notes) console.log(`- · ${n}`)
  if (out.errors.length === 0 && out.warns.length === 0) console.log('- ✅ 没查出问题')
  if (out.errors.length > 0) anyError = true
  if (out.warns.length > 0) anyWarn = true
}
console.log('')
if (anyError) {
  console.log('有 ❌：先改这些再交付（改完重跑一次这个命令）。')
  process.exit(1)
}
console.log(anyWarn ? '没有 ❌，有几条 ⚠️ 可以看一眼。' : '全部通过。')
process.exit(0)
