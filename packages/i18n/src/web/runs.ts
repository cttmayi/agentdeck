import type { TextCatalog } from '../text.ts'

/**
 * ⚠️ 这份词表由**它负责的那几个文件**填充（见 web/index.ts 的注释）。
 *
 * 负责：`components/RunLog.svelte`（`runs.*`）、`components/Drawer.svelte`（`drawer.*`）。
 * `App.svelte` 的外壳里没有直接写死的中文（见文件末尾的说明），所以没有 `app.*`。
 *
 * ⚠️ zh 的值改之前先看一眼**有没有东西钉着它**：中文是默认语言，既有测试、布局
 *    探针与文档都引用它。⚠️ 但"与迁移之前逐字一致"**不再是判据**（2026-09 的文案
 *    改写把那批文字按"这句话是给谁看的"重写了一遍：去掉开发口径、机器取值与
 *    markdown 残留）。有引用就一起改，没有就按读者改。
 */
export const runsText = {
  // ── RunLog.svelte：工具条（思考过程的显示开关与说明）───────────────
  // 原来是一个三元表达式拼出来的：`'隐藏' / '显示'` + `思考过程（N 段）`。
  // 拆成两条**完整句子**而不是"一个动词 + 一个名词"——英文里动词和名词的
  // 组合不像中文那样能直接拼（Hide thinking / Show thinking 才是对的）。
  'runs.hideThinking': { zh: '隐藏思考过程（{count} 段）', en: 'Hide thinking ({count} blocks)' },
  'runs.showThinking': { zh: '显示思考过程（{count} 段）', en: 'Show thinking ({count} blocks)' },
  // ⚠️ 这条原来带着 `**`（markdown 的粗体记号），注释还写着"逐字保留"——而这句话
  //    在界面上是**纯文本**（RunLog 没有 markdown 渲染），所以那个记号就是使用者
  //    看到的两个星号。2026-09 连同全库其余 17 处一起清掉了。现在有测试钉着：
  //    词条里再出现 `**` 会直接变红（`i18n.test.ts`）。
  'runs.thinkingNote': {
    zh: '思考过程是模型的内部推理，不是它给你的回答——两者在下面用样式区分',
    en: "Thinking is the model's internal reasoning, not its answer to you — the two are styled differently below.",
  },
  'runs.thinkingTag': { zh: '思考', en: 'Thinking' },
  // ★ D355：平台记录（工作目录 / 平台配置 / CLI 起法 / 第一句话回显）默认收起——
  //   真机上一轮聊天 65% 的行都是它，而事后回看基本不需要。要查时打开。
  'runs.showPlatform': { zh: '显示平台记录（{count} 条）', en: 'Show platform notes ({count})' },
  'runs.hidePlatform': { zh: '隐藏平台记录', en: 'Hide platform notes' },
  // ★ D355：这条原来只说"只隐藏了思考过程"。现在**平台记录**也会默认收起，
  //   所以换成一条能覆盖两者的（否则要么说谎，要么再写一条几乎一样的）。
  'runs.hiddenByToggles': {
    zh: '（{count} 条被开关收起了：平台记录 / 思考过程）',
    en: '({count} lines hidden: platform notes / thinking)',
  },
  'runs.waitingOutput': { zh: '等待输出…', en: 'Waiting for output…' },
  // ★ D351：**已经结束却一条记录都没有**——如实说，而不是继续显示「等待输出…」。
  //   真会发生的形态：这一轮跑过（结果摘要还在 `db/` 里），但 `logs/` 被清过
  //   （那份目录按 D281 是「只为排查、可随时删」）。
  'runs.logGone': { zh: '这一轮的记录不在了（日志目录被清理过）', en: 'The record of this run is gone (the log directory was cleared)' },

  // ── RunLog.svelte：长输入 / 输出的折叠 ────────────────────────────
  'runs.collapsePayload': { zh: '收起', en: 'Collapse' },
  'runs.expandPayload': { zh: '展开全部（{count} 字符）', en: 'Expand all ({count} chars)' },
  // ★ D364：agent 的**正文**很长时也折叠（过程要的是骨架，正文是结论）
  'runs.expandText': { zh: '展开全文（{count} 字符）', en: 'Show full text ({count} chars)' },
  'runs.outputTruncated': {
    zh: '（这段输出在采集时已被截断，原文更长）',
    en: '(this output was truncated during collection; the original is longer)',
  },

  // ── RunLog.svelte：日志行（这些是**命令式**写进去的，用 `tx`）──────
  // 每一行都是"标签 + 接口给的值"：标签翻译，**值原样**（`completed`、run kind
  // 那些是契约值，翻了会让日志和库里对不上）。
  'runs.logDisconnected': {
    zh: '连接中断，正在重连…（若一直重连，多半是 daemon 停了）',
    en: 'Connection lost, reconnecting… (if it keeps reconnecting, the daemon is probably stopped)',
  },
  'runs.logStatus': { zh: '状态：{status}', en: 'Status: {status}' },
  'runs.logProgress': { zh: '{summary}（{step}/{total}）', en: '{summary} ({step}/{total})' },
  'runs.logUsage': {
    zh: '用量：输入 {input} / 输出 {output} / 成本 ${cost}（{source}）',
    en: 'Usage: input {input} / output {output} / cost ${cost} ({source})',
  },
  'runs.costSourceProvider': { zh: 'provider 上报', en: 'reported by provider' },
  'runs.costSourceEstimated': { zh: '估算', en: 'estimated' },
  'runs.logFinished': { zh: '结束：{status}', en: 'Finished: {status}' },
} as const satisfies TextCatalog
