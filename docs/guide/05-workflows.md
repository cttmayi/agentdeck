# 编排：把流程写成代码

> 需要"多个 agent 按顺序 / 按条件 / 互相把关"时用它。**编排是代码**：可读、可测、可版本管理。

## 长什么样

```js
// 一个最小的编排：写完 → 另一个人审 → 不过就再来一轮
const draft = await agent('写作员', '写一篇《' + topic + '》的短文')

let round = 0
for (;;) {
  round += 1
  const review = await agent('审查员', `审这篇稿子，不合格就列出问题：\n\n${draft}`)
  if (review.includes('通过')) break
  if (round >= 3) break            // ★ 一定要有上限：否则它会一直转
  draft = await agent('写作员', `按这些意见改：\n${review}\n\n原稿：\n${draft}`)
}

return draft
```

三个要点：

1. **`.js` 文件里写 `agent(...)`** —— 平台负责起 CLI、喂第一句话、收产出；你只管"谁、什么时候、拿到什么"；
2. **把关就是再派一次** —— 没有"审核 run"这种特殊形状，审查员就是另一个普通智能体；
3. **循环必须有上限**（`round >= 3`）—— 写死在代码里，比写在提示词里可靠。

## 三种结构

| 结构 | 写法 | 用在 |
|---|---|---|
| 顺序 | `await agent(a)` → `await agent(b)` | 后一步要前一步的产出 |
| 循环 | `for` / `while` + 上限 | 打回重做（评审、修 bug） |
| 并行 | `parallel([...])` | 互不依赖的几件事同时做（各自独立目录时最省心） |

## 在界面里

侧栏 **编排**：新建一个 → 写代码 → **发起运行**；运行画面按步骤展开，每一步都能看到它的 run 日志。
跑起来的编排可以**暂停 / 继续 / 确认**（等你拍板的 gate）。

## 几条实战纪律

- **并行分支别写同一个文件**（同一 agent 并行也一样）——文件名带分支标识，或让每支写自己的目录；
- **打回要定点**（指出哪一节哪一句），别整篇重写：整篇重写最费额度、还容易把好的部分改坏；
- **轮数与改动面配套**：小改 1 轮就够，整篇重写至少留 2–3 轮；
- 编排里**不要**指望"模型自己记得上一轮"——每一轮都是一次新的 run，要带什么就显式塞进提示词。

---

**深水区**：[`docs/reference/orchestration-api.md`](../reference/orchestration-api.md)（`agent` / `parallel` / `loop` / `gate` 的完整签名与返回值）、[`docs/material/orchestration/principles.md`](../material/orchestration/principles.md)（写编排的原则，也是喂给生成者的资料）。
