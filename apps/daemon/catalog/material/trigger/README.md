# 触发器写法（material/trigger）

平台管理者用这一包生成触发器候选。先读本页，再按需要核对 `available.md` 里已有的智能体、编排和触发器。

候选固定放在 `trigger-draft/<目录名>/trigger.json`。目录名用于候选卡片和打开文件夹，建议用简短、稳定的英文或业务名；触发器展示名称写在 JSON 的 `name` 中。

## 触发器草稿

一条草稿的核心字段如下：

```json
{
  "name": "Bug 日志分析",
  "source": {
    "kind": "directory",
    "root": "~/inbox/bugs",
    "include": [],
    "actions": ["added", "changed", "removed"],
    "groupBy": "top-subdirectory",
    "settleMs": 30000
  },
  "executorType": "agent",
  "executorId": "agent-id",
  "taskText": "处理当前组的文件变化：{{changes}}",
  "continueTaskText": "继续处理本组新增变化：{{changes}}",
  "workDirMode": "trigger-directory",
  "workDir": null,
  "resumeMode": "fresh",
  "correlationKey": "{{relativeDirectory}}",
  "whenBusy": "queue",
  "titleTemplate": null
}
```

- `name`：必填，最长 100 字。
- `executorType`：`agent` 或 `workflow`，不接受已退场的 `group`。
- `executorId`：对应对象已存在的 id。智能体必须勾选「任务」接入点；编排必须存在。优先从 `available.md` 选择。
- `taskText`：新建任务模板。留空时平台回退到 `{{name}}`。
- `continueTaskText`：延续任务模板；留空时沿用新建任务模板。
- `workDirMode`：`fixed`、`auto` 或 `trigger-directory`。`fixed` 必须有 `workDir`；非目录来源不能使用 `trigger-directory`。
- `resumeMode`：`fresh` 每次新建任务，`resume` 按关联键延续同一个任务。
- `whenBusy`：同组已有任务在跑时，`queue` 排队，`skip` 跳过本次。
- `correlationKey`：同一组事件关联到同一条任务线所用的键，详情见下面的“怎样算一组”。
- `titleTemplate`：新任务标题模板；留空时使用平台按来源、分组和 `resumeMode` 算出的默认值。
- `enabled`：即使草稿写了 `true` 也会被忽略；采纳后固定为停用。

## 三种来源

### 定时：`source.kind = "schedule"`

```json
{
  "kind": "schedule",
  "cron": "0 9 * * 1-5",
  "collector": null
}
```

`cron` 为五段表达式（分、时、日、月、周）。到点后直接触发任务时，当前定时器就是一个组。

需要先抓取或筛选事件时，给定时来源加 `collector`：

```json
{
  "kind": "schedule",
  "cron": "0 9 * * *",
  "collector": {
    "command": "node",
    "args": ["collector.mjs"],
    "timeoutMs": 30000,
    "cwd": "~/scripts"
  }
}
```

采集器到点运行，stdout 可以输出一个 JSON 数组，也可以每行输出一个 JSON 对象（NDJSON）。每条事件至少要有 `type`；可带 `eventId`、`dedupeKey`、`correlationKey`、`contentFingerprint`、`occurredAt` 和 `payload`。没有变化时不输出即可。一次最多 1000 条事件、stdout 最多 4 MiB；非零退出或超时会记为失败。采集器只提供事件，不能自行指定执行者、工作目录或任务模板。

### 目录：`source.kind = "directory"`

```json
{
  "kind": "directory",
  "root": "~/inbox/reports",
  "include": [],
  "actions": ["added", "changed", "removed"],
  "groupBy": "top-subdirectory",
  "settleMs": 30000
}
```

- `root`：监听的目录根。
- `include`：文件匹配 glob 数组；空数组表示任意文件。
- `actions`：至少一项，可用 `added`、`changed`、`removed`。
- `groupBy`：`all`、`top-subdirectory` 或 `file`。
- `settleMs`：组稳定等待窗口，JSON 单位是毫秒；默认 30000，界面按秒显示。

目录监听优先使用系统文件监听，不靠长期高频轮询。稳定确认按组进行：组内任意匹配文件发生变化，都会重置该组的稳定窗口；持续复制的大文件不会因为另一个文件安静就提前触发。窗口到期且组内没有新的有效变化后，才一次性计算 `added`、`changed`、`removed` 并产生事件。

稳定窗口不能识别“写入方已经停止一段时间、之后还准备继续”的批次。需要严格按整批处理时，让写入方先写临时文件或临时目录，完成后再原子重命名/移动，或最后写入完成标记。

### Webhook：`source.kind = "webhook"`

```json
{
  "kind": "webhook",
  "eventHeader": "x-event-type",
  "deliveryHeader": "x-delivery-id",
  "signatureHeader": "x-hub-signature-256",
  "secretEnv": "WEBHOOK_SECRET"
}
```

- `eventHeader` 指定事件类型请求头；缺失时平台依次尝试请求体的 `type`、`action`，最后使用 `webhook.received`。
- `deliveryHeader` 用于重复投递去重，不会拆分任务线。
- `signatureHeader` 是签名请求头；`secretEnv` 只填环境变量名，绝不能填密钥正文。
- 请求体必须是 JSON 对象。顶层字段可直接用于模板，完整请求体同时放在 `payload` 和 `body` 下，例如 `{{repo}}`、`{{payload.commit.sha}}`。
- 一个 Webhook 触发器固定为一个组。需要平行处理不同业务时，创建不同触发器。

## 怎样算一组

分组决定哪些事件共享同一条任务线，也决定新建任务、延续任务和忙时策略的作用范围。

- 直接定时：当前定时器是一组。
- 定时加采集器：每条事件按 `correlationKey` 分组。
- 目录：按 `groupBy` 分组，见下表。
- Webhook：当前 Webhook 触发器是一组。

| `groupBy` | 哪些文件同组 | 关联键 | `{sub}` | `trigger-directory` 工作目录 |
|---|---|---|---|---|
| `all` | 监听根下全部匹配文件 | `.` | 无值 | 监听根 |
| `top-subdirectory` | 每个第一级子目录一组；根下直接文件属于根组 | 第一级目录名或 `.` | 子目录名；根组无值 | 该组对应目录 |
| `file` | 每个匹配文件一组 | 相对文件路径 | 相对文件路径 | 文件所在目录 |

目录触发器的 `correlationKey` 默认是 `{{relativeDirectory}}`。非目录来源默认不随事件改变：直接定时为 `schedule`，Webhook 为 `webhook`；采集器可在每条事件里提供 `correlationKey`。

## 工作目录与任务续接

| `workDirMode` | 新建任务目录 | 延续任务 |
|---|---|---|
| `fixed` | 使用显式 `workDir` | 沿用原任务已绑定的目录 |
| `auto` | 第一次执行时自动分配独立目录 | 沿用原任务已绑定的目录 |
| `trigger-directory` | 跟随当前组对应的事件目录，仅目录来源可用 | 沿用原任务已绑定的目录 |

`resumeMode: "fresh"` 时每次触发都创建新任务；`resumeMode: "resume"` 时，同一关联键已有任务就继续该任务，没有才创建。切换工作目录模式不会移动已有任务。`trigger-directory` 适合只读收件箱；如果任务会把命中监听规则的输出写回监听树，会再次触发，应改用 `fixed` 或 `auto`。

## 模板变量

标题模板与任务模板使用不同的变量集，不要混用：

- 新任务标题只供 `{{name}}`、`{{sub}}`、`{{time}}`。`titleTemplate` 留空时，平台按来源、分组和 `resumeMode` 生成默认值；`{{sub}}` 只在目录分组当前组确实有子名称时出现，定时、Webhook、目录根组和 `groupBy: "all"` 都没有子名称。
- 新建/延续任务模板可使用通用变量 `{{date}}`、`{{time}}`、`{{weekday}}`。
- 目录事件还提供 `{{relativeDirectory}}`、`{{changes}}`、`{{added}}`、`{{changed}}`、`{{removed}}`、`{{files}}`。
- Webhook 和采集器提供 `{{eventType}}`、`{{eventId}}`；Webhook 与采集器的 payload 字段也可直接用顶层名或 `{{payload.字段}}` 引用。

变量缺值时替换为空，不会阻塞触发。不要把用户输入或事件内容拼成执行者、工作目录或系统规则。

## 采纳边界

候选由用户在聊天中采纳。采纳时平台重新读取并校验草稿，不信任界面上一次预检的结果。采纳会创建触发器并启动对应监听，但 `enabled` 始终为 `false`；用户之后在触发器页明确启用。草稿不写 id、创建时间、运行记录或监听运行态。

版本：见 `api-version.json`。本页与仓库里的 `docs/material/trigger/README.md` 是同一份资料。
