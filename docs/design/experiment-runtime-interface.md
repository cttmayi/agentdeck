# 实验程序运行时接口

实验与对话、资料分层和用户确认边界见[实验台工作方式](experiment-workspace.md)。

## 职责边界

实验围绕一个目标持续执行。实验程序决定目标、步骤、分支、重试和何时结束；AgentDeck 不解释训练、验证、轮次、阶段或目标。

| 由实验程序决定 | 由平台决定 |
| --- | --- |
| 流程命令、配置、步骤和结束条件 | 启动和停止托管进程、保存退出结果 |
| 何时请求智能体、给什么任务、是否并行 | 校验智能体、调度运行、提供运行设施 |
| 记录的类型、标题和内容 | 记录身份、顺序、时间、流程版本和执行归属 |
| 结果文件的路径和格式 | 校验路径、提供文件打开入口和固定列表布局 |
| 是否达到目标 | 执行状态、进程存活和平台生命周期 |

流程只引用实验工作目录内的文件。平台不根据配置生成表单，也不提供固定轮次、阶段或总进度。

## 流程定义

平台保存不透明的流程定义：

```ts
interface ExperimentFlow {
  command: string[]
  config?: Record<string, unknown>
}
```

`config.schema.json` 不是接口的一部分。流程启动后从平台注入的配置文件读取配置。用户通过对话让实验研究员修改流程和配置；平台只校验并保存它们。

平台为每次执行生成新的流程版本；未修改流程的继续执行沿用原版本。程序不能自报版本。记录永久引用生成它时的版本。

## 平台管理入口

本地界面使用 daemon 的实验管理接口创建实验、保存流程、启动或停止执行，并读取执行日志：

```text
GET  {control}/api/experiments
POST {control}/api/experiments
GET  {control}/api/experiments/:experimentId
PUT  {control}/api/experiments/:experimentId/flow
POST {control}/api/experiments/:experimentId/start
POST {control}/api/experiments/:experimentId/stop
GET  {control}/api/experiments/:experimentId/executions/:executionId/log
```

这些接口只接受回环地址和本机页面来源，不下发给实验程序。实验程序不能创建、修改或停止实验，只能通过自己执行令牌收到的那组运行时接口报告上下文、记录、智能体运行和正常结束。没有运行中的执行时，编辑流程只形成下一版，不会启动进程。

## 启动环境

平台启动实验命令时注入：

```text
AGENTDECK_CONTROL_URL
AGENTDECK_RUNTIME_TOKEN
AGENTDECK_EXPERIMENT_ID
AGENTDECK_EXECUTION_ID
AGENTDECK_FLOW_VERSION
AGENTDECK_RESUME=0|1
AGENTDECK_CONFIG={absolute-config-path}
```

token 只允许当前执行访问自己的实验。程序用 `Authorization: Bearer <token>` 调用控制接口。`AGENTDECK_RESUME` 表示这是继续已有实验，不表示进程内存或活动记录可以恢复。

`stdout` 和 `stderr` 只保存并显示为日志，不承担控制协议。实验不另设心跳；平台直接管理进程。进程存活不等于目标仍在推进，目标是否完成由程序调用结束接口明确表示。

## 运行时接口

下文用 `{control}` 表示 `AGENTDECK_CONTROL_URL`。所有接口都使用 JSON。平台拒绝未知字段，并拒绝程序试图提供的平台字段。

### 读取上下文

```http
GET {control}/runtime/context
```

返回当前实验、执行和流程版本，以及已有记录、输出路径和可继续执行的流程。继续执行时，程序由此读取先前结果，再结合自己保存的 checkpoint 决定下一步。平台不重建进程内存或把上一条活动记录变成新的执行。

### 请求智能体运行

```http
POST {control}/runtime/agent-runs
{
  "agentId": "agent-id",
  "task": "实现候选方案 A，并运行验证",
  "cwd": "candidates/a"
}
```

返回 `runId` 和状态。创建成功只表示平台已经接管，不表示智能体完成。程序可以并行创建多个运行，再分别读取结果：

```http
GET {control}/runtime/agent-runs/:runId
```

返回状态 `queued`、`running`、`completed` 或 `failed`，完成时带 `output`，失败时带 `error`。平台复用现有智能体运行和并发设施。运行属于当前实验，不需要触发器使用的 `taskKey`。

`cwd` 省略时使用实验工作目录；提供时必须是其内部相对路径。平台不把不同候选的目录约定写进调度器，包含校验由平台负责。

### 写入实验记录

```http
POST {control}/runtime/records
{
  "key": "validation:1",
  "kind": "验证 #1",
  "title": "开发集 v3 + 策略集 v1",
  "summary": "运行中"
}
```

`kind` 和 `title` 是任意文本，`kind` 不是平台枚举。`key` 可选，用于创建幂等；同一实验内相同 key 的重复请求返回已有记录。平台填写记录 ID、顺序、开始和结束时间、流程版本、执行归属及平台生命周期。

```http
PATCH {control}/runtime/records/:recordId
{
  "summary": "三个数据集的宏平均提升 2.1%"
}
```

```http
POST {control}/runtime/records/:recordId/finish
{
  "outcome": {
    "label": "通过",
    "tone": "positive"
  },
  "outputs": [
    {
      "path": "reports/validation-1.html",
      "label": "验证报告"
    }
  ]
}
```

`outcome.label` 是任意外观文案；`tone` 只能是 `neutral`、`positive`、`warning` 或 `negative`，只控制平台已有的视觉语义。`outputs.path` 是实验工作目录内的相对路径。结果详情写进文件，由文件查看器打开；记录列表布局固定，流程不能注入 HTML、CSS 或自定义卡片。

活动记录由尚未结束的记录形成，没有独立的活动或阶段接口。同一个执行同时只能有一条活动记录；需要并行工作时，程序可以并行运行智能体，再按顺序写入完成的实验记录。

### 结束实验

```http
POST {control}/runtime/finish
{
  "outcome": { "label": "目标达到", "tone": "positive" },
  "summary": "最终模型和评估报告已保存"
}
```

这是流程正常结束的唯一信号。平台区分以下情况：

- 调用结束接口：响应写出后，平台终止仍存活的流程进程；流程正常结束，之后不再接受记录和运行请求。
- 非零退出或崩溃：执行失败，活动记录保留并标为中断。
- 用户停止：执行中断，活动记录标为中断。
- 退出码为零但没有调用结束接口：执行失败，平台不能据此判断目标已经达到。

## 停止与继续

停止只终止程序进程。工作目录、结果文件和已完成记录保留。平台把未收尾的活动记录标为 `interrupted`，不替程序猜测失败原因或完成结果。

继续会启动新执行，使用同一实验和工作目录。流程未修改时沿用原版本；流程修改后创建新版本。平台不恢复进程内存，也不自动重新运行记录对应的操作。程序通过上下文读取旧记录，并用自己写入的 checkpoint 和幂等 key 恢复。跨执行使用时，旧记录和旧版流程仍可读取，但不能由新执行修改。

## 与触发器的区别

触发器表达：

> 外部事件值得处理，请平台创建任务，并启动一次智能体运行。

实验程序表达：

> 我正在围绕一个目标执行；这些是运行请求和已经发生的记录，我决定下一步或结束。

两者可以复用控制地址、token 校验、幂等和智能体运行设施，但实验不是触发器请求。触发器的一次触发主要描述一次任务，实验本身是保存流程、记录和执行历史的长期容器；实验也不需要把自身身份伪装成触发器的 `taskKey`。

## 首版不做

- 平台不维护进度百分比、固定阶段、轮次或目标完成判定。
- 平台不生成配置表单或执行结果报告。
- 平台不提供活动/阶段专用对象、心跳协议或通用工作流 DSL。
- 不自动恢复进程内存，不自动重试程序步骤，不把退出码零当作成功。
