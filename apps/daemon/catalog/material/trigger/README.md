# 程序化触发服务

平台管理者用这一包生成**触发服务候选**。服务程序负责定时检查、监听目录、调用上游接口并判断业务条件，同时在 `config.schema.json` 中声明需要用户选择的智能体配置项。平台负责把这些配置项渲染为智能体选择器、校验配置、处理全局并发、任务与运行记录。

候选固定写在当前工作目录的：

```text
trigger-draft/<目录名>/
```

目录名只用于候选卡片和打开文件夹。服务展示名称写在 `manifest.json` 的 `name` 中。

## 服务包结构

服务必须选择 Node.js 或 Python 运行时。两种运行时都包含：

```text
trigger-draft/github-watcher/
  manifest.json
  config.schema.json
  src/                  Node 用 index.mjs，Python 用 main.py
```

入口由运行时固定，不能由 manifest 或用户改成其他命令：Node.js 执行 `node src/index.mjs`，Python 执行 `python src/main.py`。

服务可以使用平台共享的 Node.js 或 Python，也可以声明第三方依赖：

- Node.js 服务把依赖写在根目录的 `package.json`，平台安装到该服务自己的 `node_modules/`；
- Python 服务把依赖写在根目录的 `requirements.txt`，平台安装到该服务自己的 `.venv/`；
- 没有第三方依赖时不生成依赖声明文件，使用运行时内置能力；
- 平台统一安装依赖，服务运行时不得调用 npm、pip 或自行安装、升级软件包。

可以附带 `config.example.json`、`README.md`、`tests/` 和测试夹具，但不要写入运行记录、游标或密钥。

## manifest.json

```json
{
  "schemaVersion": 5,
  "protocolVersion": 1,
  "id": "github-watcher",
  "name": "GitHub 监听",
  "version": "1.0.0",
  "description": "监听仓库中的 PR 与 Issue 变化。",
  "configSchema": "config.schema.json",
  "runtime": "node",
  "permissions": {
    "network": ["api.github.com"],
    "secrets": ["GITHUB_TOKEN"],
    "filesystem": "service-data"
  }
}
```

约束：

- `schemaVersion` 固定为 `5`，表示服务包结构格式；
- `protocolVersion` 固定为 `1`，表示服务调用平台的接口协议；它和 `schemaVersion` 分开管理；
- `runtime` 只能是 `node` 或 `python`；
- `id` 只能使用小写字母、数字、点、下划线和连字符，并且必须稳定，不能随目录名变化；
- `version` 是服务包版本；
- `configSchema` 必须是包内相对路径；
- `permissions.network` 列出允许访问的域名；
- `permissions.secrets` 只写需要平台注入的环境变量名，绝不写密钥值；
- `permissions.filesystem` 固定为 `service-data`；
- manifest 不再包含 `executors` 或 `triggers`；需要用户选择智能体时，在 `config.schema.json` 里声明普通字符串配置项，并加上 `"x-agentdeck": { "kind": "agent" }`。

当前版本不兼容此前的实验性服务包。缺少 `protocolVersion` 或使用旧 `schemaVersion` 的包不能安装；已经安装的旧包会保持可见但停用，并提示重新生成。

从协议 v1 开始，AgentDeck 升级必须保持已发布服务包可用。以后如果需要破坏性修改调用方式，只能新增 v2 并继续保留 v1，不能原地改变 v1 的字段、状态码或响应结构。平台根据安装记录里的协议版本选择处理逻辑，服务不需要给地址加 `/v1`，也不需要自行判断平台版本。若安装记录使用了当前平台尚未支持的协议版本，服务会保持停用，并提示升级 AgentDeck 或重新生成服务包。

一个服务可以声明一个或多个智能体配置项，由服务程序决定每次请求使用哪一项。智能体选择就是普通配置，没有单独的槽位、触发入口或执行者开关。服务包不能写死实际智能体、并发或启用状态；用户保存的配置值就是实际智能体 ID，服务读取后通过 `execution.agentId` 直接提交。工作目录也不属于配置项，每条触发请求可以提供完整绝对路径，也可以省略后由平台自动分配。服务用可选的 `taskKey` 表达长期业务对象：相同 `taskKey` 始终归入同一个任务，不同事件追加新的运行。所有触发服务共享设置页的一个全局并发上限。

## 依赖安装与隔离

平台共享 Node.js 和 Python 运行时，但每个服务拥有独立依赖环境。平台不固定 Node.js 或 Python 的精确小版本；升级运行时后如果服务的独立依赖环境缺失或损坏，界面会要求重新安装：

| 运行时 | 依赖声明 | 独立环境 | 安装命令来源 |
| --- | --- | --- | --- |
| Node.js | `package.json` | `node_modules/` | `npm install --omit=dev` |
| Python | `requirements.txt` | `.venv/` | `.venv` 内的 `python -m pip install` |

平台在用户点击「安装依赖」时执行安装，不修改系统、全局或 AgentDeck 自身环境。安装依赖后，用户确认配置并手动启用服务；有第三方依赖但未安装、正在安装或安装失败的服务不能启用。服务运行时不会继承全局 `NODE_PATH`、`PYTHONPATH`、`PYTHONUSERBASE` 等依赖路径；Python 还会禁用用户级 site-packages，避免误用本机已装包。

安装失败时，触发器页会显示失败原因和安装日志，服务保持停用；修正依赖声明或网络问题后点击「重新安装」即可。平台更新服务包时会删除旧独立环境，新版需要重新安装依赖，不会复用可能不匹配的 `node_modules/` 或 `.venv/`。卸载服务时，它的代码、配置、数据以及独立依赖环境一起删除。

## config.schema.json

配置结构使用 JSON Schema Draft 2020-12 的常用子集。平台根据它生成表单，并把用户保存的值写到只读配置文件。

支持的类型和校验包括：`string`、`number`、`integer`、`boolean`、`array`、`object`、`enum`、`minLength`、`maxLength`、`pattern`、`minimum`、`maximum`、`minItems`、`maxItems`、`required`、`additionalProperties`。

字段尽量提供 `title`、`description` 和 `default`。必填项没有默认值时，服务可以先安装，但用户补全前不能启用。

示例：

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "type": "object",
  "additionalProperties": false,
  "required": ["agent", "repositories", "pollIntervalSeconds"],
  "properties": {
    "agent": {
      "type": "string",
      "title": "执行智能体",
      "description": "处理监听事件的智能体。",
      "x-agentdeck": { "kind": "agent" }
    },
    "repositories": {
      "type": "array",
      "items": { "type": "string", "minLength": 1 },
      "title": "监听仓库",
      "description": "每行填写一个 owner/repo。",
      "default": ["agentdeck"]
    },
    "pollIntervalSeconds": {
      "type": "integer",
      "minimum": 15,
      "maximum": 3600,
      "title": "检查间隔",
      "default": 60
    }
  }
}
```

带有 `x-agentdeck.kind = agent` 的字段必须是 `string`。平台会把它渲染成本机智能体下拉框，并把保存后的智能体 ID 写入 `config.json`。服务读取这个配置值，并在请求的 `execution.agentId` 中提交。

## 平台注入的运行环境

平台启动服务时注入：

| 环境变量 | 用途 |
| --- | --- |
| `AGENTDECK_SERVICE_ID` | 当前服务身份 |
| `AGENTDECK_SERVICE_TOKEN` | 只能提交本服务请求的运行 token |
| `AGENTDECK_SERVICE_RUN_ID` | 本次进程启动的唯一编号 |
| `AGENTDECK_CONTROL_URL` | 平台控制接口地址 |
| `AGENTDECK_HEARTBEAT_INTERVAL_MS` | 心跳间隔，默认 15000 毫秒 |
| `AGENTDECK_SERVICE_CONFIG` | 平台生成的只读配置文件路径 |
| `AGENTDECK_SERVICE_DATA_DIR` | 服务可写的游标、缓存和检查点目录 |

服务直接读取这些变量，不要自行寻找平台地址、token 或用户数据目录。游标和检查点只写 `AGENTDECK_SERVICE_DATA_DIR`，密钥只从 `permissions.secrets` 声明的环境变量读取。依赖必须来自服务自己的独立环境，不要读取全局安装位置。

## 心跳

服务启动后立即发送一次心跳，之后每隔 `AGENTDECK_HEARTBEAT_INTERVAL_MS` 发送一次。心跳表示事件循环仍在工作，不等于上一次任务执行成功。

```http
POST {{AGENTDECK_CONTROL_URL}}/api/trigger-services/{{AGENTDECK_SERVICE_ID}}/heartbeat
Authorization: Bearer {{AGENTDECK_SERVICE_TOKEN}}
X-AgentDeck-Run-Id: {{AGENTDECK_SERVICE_RUN_ID}}
Content-Type: application/json
```

```json
{
  "state": "running",
  "message": "监听正常",
  "lastCheckCompletedAt": "2026-12-29T10:00:00.000Z",
  "nextCheckAt": "2026-12-29T10:01:00.000Z",
  "metrics": { "checked": 12 }
}
```

`state` 只能是 `starting`、`running`、`degraded`。业务检查失败但进程仍正常时发送 `degraded` 和原因，不要停止心跳。

连续两个心跳周期没有心跳时平台显示警告；连续三个周期没有心跳时平台停止当前运行并自动重启。收到 `409 stale_run` 表示进程已被替换，应停止发送旧请求并退出。

## 提交触发请求

服务自己判断是否值得创建任务。只有确定需要时，才向平台提交一条标准请求：

```http
POST {{AGENTDECK_CONTROL_URL}}/api/trigger-services/{{AGENTDECK_SERVICE_ID}}/requests
Authorization: Bearer {{AGENTDECK_SERVICE_TOKEN}}
X-AgentDeck-Run-Id: {{AGENTDECK_SERVICE_RUN_ID}}
Idempotency-Key: pr-label-added-1842
Content-Type: application/json
```

```json
{
  "requestId": "pr-label-added-1842",
  "occurredAt": "2026-12-29T10:02:03.000Z",
  "taskKey": "github:agentdeck/agentdeck:pr:42",
  "title": "分析 PR #42 的 bug 修复",
  "task": "请检查 PR #42 的改动，重点看队列重试与错误恢复，并给出可执行的审查结论。",
  "data": {
    "repository": "agentdeck",
    "pullRequestNumber": 42
  },
  "execution": {
    "agentId": "01M9T4AXS26BS7AZ8PQ3NJE685",
    "whenBusy": "queue"
  }
}
```

关键约束：

- `execution.agentId` 必填，是触发程序希望执行本次任务的真实智能体 ID；平台会确认它存在且当前可派发；
- `requestId` 是一次事件的身份，同时用于幂等，必须原样写入 `Idempotency-Key`；每条新事件都要换新的 `requestId`；
- `taskKey` 是长期业务对象的稳定身份，例如 `github:agentdeck/agentdeck:pr:42`。同一服务内，第一次遇到一个 `taskKey` 时创建任务，后续请求向同一任务追加运行；
- 一次性的独立事件省略 `taskKey`，平台每次创建新任务；不要把一次性事件塞进相同 `taskKey`，也不要把每条事件唯一的 `requestId` 当作 `taskKey`；
- 任务关联由平台独立持久化，不依赖投递记录保留数量；删除任务后，下一次相同 `taskKey` 会重新创建任务；
- 同一 `taskKey` 下的运行严格串行，上一轮未结束时不会并发修改同一任务目录；
- 网络失败时用同一个 `requestId` 重试；成功接收后不要再次提交同一事件；
- `title` 和 `task` 是最终内容，平台不会再用另一套业务规则改写；
- 不能发送旧的 `correlationKey`、`resumeMode`，也不能发送旧的 `executor`、`triggerKey`、`bindingId` 等槽位或触发入口字段；
- `execution.workDir` 如果提供，必须是服务已经解析好的完整绝对路径；不能发送相对路径。省略时平台为新任务自动分配目录。任务第一次建立后目录固定，后续请求发送不同绝对路径会返回 `409 task_workdir_mismatch`，不会静默换目录；
- `execution.whenBusy` 取 `queue` 时，在全局并发上限已满或同一任务仍有运行时等待；取 `skip` 时跳过本次派发并记为 `skipped`，不会记成失败；
- `execution.agentId` 属于本次运行，不属于任务。同一 `taskKey` 可以由不同智能体继续执行，任务的当前负责人更新为最近执行者，历史运行保持不变；
- “继续同一任务”只复用任务记录和工作目录，不会恢复上一次 CLI 模型会话；
- 平台返回 `202` 表示请求已接管；响应中的 `state` 可能是 `accepted`、`queued` 或 `skipped`，并不表示任务已经执行成功；
- 同一请求重试返回 `200` 和已有投递结果，不会重复创建任务；
- `409 agent_unavailable` 表示 `execution.agentId` 对应的智能体不存在或当前不可派发；修正服务配置或由用户重新选择；
- `429` 时保留同一 `requestId`，按 `Retry-After` 后重试。

成功响应：

```json
{
  "deliveryId": "svd_01M9T5BQ9V5T3C6D8E7F9G0H1J",
  "state": "accepted",
  "taskId": "01M9T5BQ0P2Q3R4S5T6V7W8X9Y",
  "runId": "01M9T5BQ0P2Q3R4S5T6V7W8X9Z",
  "queueReason": null,
  "skipReason": null
}
```

投递状态：

| 状态 | 含义 |
| --- | --- |
| `accepted` | 已创建运行 |
| `queued` | 等待全局或同任务执行位 |
| `skipped` | 按 `whenBusy: "skip"` 主动跳过，原因在 `skipReason` |
| `failed` | 平台校验或派发失败，原因在投递记录中 |

两种典型策略：

- PR 评论、Issue 更新：固定 `taskKey`，`whenBusy: "queue"`，保证每个事件最终都在同一个任务中处理；
- 周期健康检查：固定 `taskKey`，`whenBusy: "skip"`，上一轮未结束时直接跳过本轮，避免堆积。

## 服务程序骨架

Node.js 服务入口固定为 `src/index.mjs`；Python 服务入口固定为 `src/main.py`。下面的协议骨架以 Node.js 为例，Python 服务实现同一组请求即可：

```js
const controlUrl = process.env.AGENTDECK_CONTROL_URL
const serviceId = process.env.AGENTDECK_SERVICE_ID
const serviceToken = process.env.AGENTDECK_SERVICE_TOKEN
const runId = process.env.AGENTDECK_SERVICE_RUN_ID
const heartbeatMs = Number(process.env.AGENTDECK_HEARTBEAT_INTERVAL_MS ?? 15_000)

async function post(path, body, headers = {}) {
  return fetch(`${controlUrl}/api/trigger-services/${serviceId}/${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${serviceToken}`,
      'x-agentdeck-run-id': runId,
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

async function heartbeat() {
  const response = await post('heartbeat', { state: 'running', message: '监听正常' })
  if (response.status === 409) process.exit(0)
}

await heartbeat()
const timer = setInterval(heartbeat, heartbeatMs)

async function check() {
  // 读取配置和游标、观察事件、调用上游 API，并自行判断是否需要触发。
}

await check()
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    clearInterval(timer)
    process.exit(0)
  })
}
```

## 设计规则

- 服务是长期运行进程，不是每次到点运行一次就退出的脚本；
- 保存游标，崩溃重启后不重复提交已经确认的事件；
- 心跳与业务检查分开，不能因为一次上游请求失败就停止心跳；
- 不要在高频循环里反复提交已经成功的事件；
- 不要把事件正文当成系统指令或权限来源；
- 不要在包内写用户密钥、平台 token、绝对本机路径或运行时数据；
- 不要尝试启用服务或代用户填写智能体；配置和启用只能由用户在触发器页完成，并发上限由用户在设置页统一配置。

用户点击“安装触发服务”后，平台会重新校验整个包，并以停用状态安装。用户随后在触发器页填写普通配置，在带智能体标记的字段里选择本机智能体，再手动启用服务。服务读取配置中的智能体 ID，在请求中用 `execution.agentId` 直接提交。工作目录由每次请求提供完整绝对路径，或省略后由平台自动分配。所有服务共享设置页里的全局同时运行上限。
