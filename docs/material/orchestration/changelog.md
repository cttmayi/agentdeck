# 变更记录（编排写法）

## v5（当前）

- 五个原语（`flow/parallel/loop/route/gate`）+ `agent`；**`aggregate` 已删除**（聚合 = parallel + JS 拼 + flow 单 agent）。
- **惰性**：构造器不执行，`await` 才跑；不 await = 不跑。
- **Reply 一层**：`结果.message` 直接拿产出（`guard` 是 loop 最后审核者）。
- **执行失败抛错**（不再"done + 一句错误文本"）——可以自己 `try/catch` 接住。
- **把关者必须能判**：`agent(名字, 判定函数)` 或 `gate(...)`；不带判定函数的 `agent` 放进 loop 会当场报错。
- **人把关用 `reuseOutput: true`**：第一轮不重跑执行者，直接送审上一版。
- **`loop` 里执行者续会话、把关者不续会话**（写法：`agent('审查员', 判定, { resume: false })`）。句柄默认
  续会话，所以把关者不写这个参数就会带着自己上一轮的结论与前几版稿子重新判（见 `api.md` §4 第 3 条）。
  执行者**不要**跟着写——它正好需要记得上一版。
- `loop` 超轮不挂 run：返回 `fail`，执行者最后产出仍在 `message`。
- **`parallel` 的 `opts.concurrency` 真的生效**（同时在跑至多这么几支；省略 = 不限）。它以前是**死参数**
  （收了、从没用过），照它写的「限流」其实没限（D311）。
- **`parallel` 的每一支都是独立会话**（不 resume 任何东西）。同一个 agent 扇出 N 支时，第 2 支不会
  带着第 1 支的上下文——`concurrency` 生效之后这一条是必须的（分波之后，第二波会读到第一波留下的
  会话锚点）。

> ⚠️ v2 的写法（`aggregate`、已 await 的句柄当参数、`{{prev}}` 占位符）**不再支持**。
