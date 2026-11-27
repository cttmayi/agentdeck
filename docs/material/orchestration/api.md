# 编排代码怎么写（给「编排生成者」的 playbook）

> **先读这一份再动笔。** 这里是"现在这一版的写法"，与 `packages/orchestration/src/primitives.ts`
> 同源；设计细节与契约见仓库里的 `docs/reference/orchestration-api.md`。
> 版本：**v5**（`api-version.json` 里是同一条事实）。

## 0. 你要产出的东西（存储形状）

```
workflow-draft/<编排名>/
  workflow.json        { "name": "周报流水线", "summary": "取数→成稿→你过目" }
  main.js              编排代码（就是一个 async 函数体）
  agents/<名字>/       这一步用到的人——**你自己写**，不用先去库里找
    agent.json         { "name": "写作员", "runtimeKey": "default" }
    instructions.md    这个人的指令（他是谁、怎么干、按什么标准）
    skills/<技能>/SKILL.md   可选：给这个人写一份只属于他的技能
```

- `id` / `source` / 时间戳由平台在你点「收进编排库」时补，**你不要写**。
- 名字可以用中文（`写作员`、`周报流水线`）。
- 代码里 `agent('名字')` 只能引用**两池里的名字**：`agents/` 下你自己写的人，或**库里勾了「编排」接入点
  的智能体**（见 `../available.md`）。写错名字，入库会被拒并点名。
- **人怎么写、技能怎么写，不在这份里**：同一个工作目录里有 `material/agent/`（`agent.json`
  字段、岗位卡五字段、边界清单）与 `material/skill/`（`SKILL.md` 的 frontmatter 硬要求）。
  上面的目录树只告诉你"放哪"，写字进去之前读那两份。
- **编排要满足的七条硬原则在 `principles.md`**（交付物必须落成工作目录里的文件、不许靠
  `return` 交付、失败可见、跨次状态不能想当然、把关判事实）。这一份（api.md）讲"怎么写得能跑"，
  那一份讲"怎么写才算交付了"——**两份都读完再动笔**。

## 1. 代码的形状

`main.js` 是**一个 async 函数体**：可以直接 `await`、可以用 `const` / `if` / 模板字符串 / 数组方法。

**作用域里只有六个名字**（没有 `import`、没有 `require`、没有文件读写、没有网络、没有定时器）：

```js
agent      // 引用一个人：agent('名字') 或 agent('名字', 判定函数)
gate       // 人拍板：gate('请过目…')
flow       // 接力流水线：flow([甲, 乙], '{{task}}')
parallel   // 并行：parallel([甲, 乙], '{{task}}') 或 parallel(甲, ['任务1','任务2'])
loop       // 把关循环：loop(执行者, 把关者, { maxRounds, reuseOutput })
route      // 按关键字路由：route({ 关键词: 人, … }, '{{task}}')
```

`{{task}}` 是**这次运行**填的任务描述（唯一占位符）；不传 prompt 时默认就是它。
它填的是**发起运行时填的那段描述**（gate 否决的意见会附在后面）。

**告诉用户"发起时要填什么"**：界面靠 `workflow.json` 的 `input` 决定要不要显示「任务描述」：

```jsonc
// workflow.json
"input": { "task": "auto" }        // 缺省就是这个：代码里有 {{task}} ⇒ 要填（必填），没有 ⇒ 不显示
"input": { "task": "required" }    // 一定有输入，非空才能发起（代码没用到也算）
"input": { "task": "optional" }    // 显示但可留空
"input": { "task": "none" }        // 不显示 —— 代码里就不许再用 {{task}}（否则入库被拒）
                                   //   注：多传的那段字仍会成为这条任务的标题/描述（只是不进流程）
"input": { "hint": "这次要写成什么样的周报…" }   // 可选：对话框里那句说明
```

绝大多数情况**不用写** `input`：用了 `{{task}}` 就是要填、没用就是不填，平台自己看得出来。
真需要写的时候（比如固定流程但你要让人每次都填一句），编排编辑页上就有这两格可以选
（「任务输入」= 自动 / 必填 / 可选 / 不显示，旁边一格是可选的说明），不用手改 `workflow.json`。

**惰性**：构造器只造句柄、不执行；`await` 才跑。**不 await = 不跑。**

## 2. 结果形状（Reply）

`await` 任何原语都得到一个 Reply：

```ts
{ result: 'done' | 'pass' | 'fail', message?: string | string[], guard?: Reply, … }
```

- 执行者是 `done`，把关者是 `pass` / `fail`；
- **产出在 `结果.message`**（一层访问，`message` 可能是数组）；
- `loop` 失败（超轮）时 `结果.message` 仍是执行者最后一版产出，**打回意见在 `结果.guard?.message`**。

### 2.1 返回值：`return` 没人看

`main.js` 是一个 async 函数体，**但它的返回值平台不展示**（执行完就丢掉）。运行画面上看到的是
**每一步 run 的产出**。所以：

```js
// ❌ 死代码：这段字谁也不会看到（两个分支都只是拼一句话，然后被丢掉）
if (结果.result === 'fail') {
  return '⚠️ 两轮审核未通过，以下为最后一版…' + 正文
}
return 正文

// ✅ 要让"没通过"被人看到：让它成为某一步的产出——loop 之后挂一个人把结论写出来
const 汇总 = agent('收尾员')
await 汇总.run(`把结论写成一段话交给使用者。审校结果：${结果.result}。` +
  `最后一版产出：\n${正文}\n审校意见：${结果.guard?.message ?? '（无）'}`)
```

- `return` 本身**不会报错**（写法合法），只是**什么也不会发生**——这正是它难被发现的原因。
- 失败分支里**只有** `return` 那段话给出"未通过"的提醒时，运行画面上的最后一步是**审校 run**：
  人看到的是审校意见，看不出"这条编排其实没通过"。

## 3. 四种常见写法（照抄再改）

### 3.1 接力

```js
const 取数 = agent('数据员')
const 成稿 = agent('写作员')
const 终稿 = await flow([取数, 成稿], '{{task}}')
return 终稿.message
```

### 3.2 机器把关（把关者**必须能判**）

```js
const 写作 = agent('写作员')
const 审查 = agent('审查员', (意见) => ({
  result: /通过|没问题/.test(意见) ? 'pass' : 'fail',
}))
const 结果 = await loop(写作, 审查, '{{task}}', { maxRounds: 2 })
if (结果.result === 'fail') return '两轮都没过：' + (结果.guard?.message ?? '')
return 结果.message
```

⚠️ `agent('审查员')` **不带判定函数**放进 `loop`，运行时会当场报错——把关者"不会判"这件事平台不猜。

### 3.3 人拍板（不让他刚审过的版本被悄悄换掉）

```js
const 写作 = agent('写作员')
const 机器审 = agent('审查员', 判定)
await loop(写作, 机器审, '{{task}}')
// 人把关：第一轮**不重跑写作**，直接把他刚审过的那版摆上来
const 人审 = await loop(写作, gate('文章已完成，请过目；不满意就写意见'), {
  maxRounds: 3,
  reuseOutput: true,
})
```

### 3.4 并行调研（**多源就展开**）

```js
// 两三个人各查一块
const 甲 = agent('调研员甲')
const 乙 = agent('调研员乙')
const [a, b] = await parallel([甲, 乙], '{{task}}')   // 返回值是 Reply 数组
```

**同一个人的多源扇出**（「16 个机构各查一遍」就写成这样——**不要**写成一个人拿清单逐项跑，
理由见 `principles.md` 原则 3.5）：

```js
const 调研 = agent('调研员')
const 机构 = ['机构A', '机构B', '机构C', '机构D']
const 各 = await parallel(调研, 机构.map((m) => `查这个机构：${m}`), { concurrency: 2 })

const 汇总 = agent('主编')      // 扇出的分支之间看不到彼此 ⇒ 汇总必须另排一步
await 汇总.run(`把这些查到的合成一份：\n\n${各.map((r) => r.message).join('\n\n')}`)
```

- `各` 是**按你给的顺序**回来的数组（不是完成顺序）。
- `opts.concurrency`（可选）：同时在跑的**至多**几支，省略 = 不限。来源多、每个人跑起来又贵，
  就填 2～4。

## 4. 六条最容易踩的坑

1. **执行失败会抛错**，不会给你一个"失败但看起来像产出"的 Reply。
   想"这步失败也继续"就自己 `try { … } catch (e) { … }`；不接 ⇒ 整条编排 `failed`。
2. **`parallel` 返回数组**，`flow` 返回最后一个的 Reply——`await` 之后取 `message` 前先想清楚是哪种。
3. **同一个 Handle 可以反复用**（`loop` 的每一轮都是它）；想"新会话重来"用 `agent('X', { resume: false })`。
   ⚠️ 但 **`parallel` 的分支不续会话**（引擎保证）：扇出的每一支都是新会话。想「带着上一版继续」用
   `flow` / `loop`，不要在 `parallel` 里等它自己接上——它不会，而且这是**有意的**（否则 N×1 的第 2 支
   会串到第 1 支的上下文）。这一条在 `concurrency` 生效之后是必须的：限流会分波，波与波之间必然有等待。
4. **把关者不能是复合 Handle**（flow/parallel/loop/route）——它们的结果不是 pass/fail。
5. **不要写 `inline()`**：没有这个原语。要新的人就写进 `agents/`，然后在代码里 `agent('名字')`。
6. **`return` 没人看**（§2.1）：返回值平台不展示。要靠"某一步把话说出来"，不要靠 `return`。

## 5. 写完之后

在聊天里说清楚三件事：**几步**、**每步谁干**、**哪一步要人确认**；然后请用户点「**收进编排库**」。
你**不**入库——入库只有人那一按。
