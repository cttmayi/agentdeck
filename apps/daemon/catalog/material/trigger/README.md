# 程序化触发服务

平台管理者用这一包生成**触发服务候选**。服务程序负责定时检查、监听目录、调用上游接口并判断业务条件，同时在 `config.schema.json` 中声明需要用户选择的智能体配置项。平台负责把这些配置项渲染为智能体选择器、校验配置、处理全局并发、任务与运行记录。

候选固定写在当前工作目录的：

```text
trigger-draft/<目录名>/
```

目录名只用于候选卡片和打开文件夹。服务展示名称写在 `manifest.json` 的 `name` 中。

## 服务包结构

最小可用服务包必须包含：

```text
trigger-draft/github-watcher/
  manifest.json
  config.schema.json
  src/
    index.mjs
```

入口固定为 `node src/index.mjs`，不能由 manifest 或用户改成其他命令。服务代码只能依赖 Node.js 内置模块；不要假设平台会替它安装第三方依赖。

可以附带 `config.example.json`、`README.md`、`tests/` 和测试夹具，但不要写入运行记录、游标或密钥。

## manifest.json

```json
{
  "schemaVersion": 3,
  "id": "github-watcher",
  "name": "GitHub 监听",
  "version": "1.0.0",
  "description": "监听仓库中的 PR 与 Issue 变化。",
  "configSchema": "config.schema.json",
  "permissions": {
    "network": ["api.github.com"],
    "secrets": ["GITHUB_TOKEN"],
    "filesystem": "service-data"
  }
}
```

约束：

- `schemaVersion` 固定为 `3`；
- `id` 只能使用小写字母、数字、点、下划线和连字符，并且必须稳定，不能随目录名变化；
- `version` 是服务包版本；
- `configSchema` 必须是包内相对路径；
- `permissions.network` 列出允许访问的域名；
- `permissions.secrets` 只写需要平台注入的环境变量名，绝不写密钥值；
- `permissions.filesystem` 固定为 `service-data`；
- manifest 不再包含 `executors` 或 `triggers`；需要用户选择智能体时，在 `config.schema.json` 里声明普通字符串配置项，并加上 `"x-agentdeck": { "kind": "agent" }`。

一个服务可以声明一个或多个智能体配置项，由服务程序决定每次请求使用哪一项。智能体选择就是普通配置，没有单独的槽位、触发入口或执行者开关。服务包不能写死实际智能体、并发或启用状态；工作目录也不属于配置项，每条触发请求可以提供完整绝对路径，也可以省略后由平台自动分配。所有触发服务共享设置页的一个全局并发上限。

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

带有 `x-agentdeck.kind = agent` 的字段必须是 `string`。平台会把它渲染成本机智能体下拉框，并把保存后的智能体 ID 写入 `config.json`。服务请求通过 `execution.agentField` 引用这个配置项的 key。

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

服务直接读取这些变量，不要自行寻找平台地址、token 或用户数据目录。游标和检查点只写 `AGENTDECK_SERVICE_DATA_DIR`，密钥只从 `permissions.secrets` 声明的环境变量读取。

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
  "correlationKey": "agentdeck#42",
  "title": "分析 PR #42 的 bug 修复",
  "task": "请检查 PR #42 的改动，重点看队列重试与错误恢复，并给出可执行的审查结论。",
  "data": {
    "repository": "agentdeck",
    "pullRequestNumber": 42
  },
  "execution": {
    "agentField": "agent",
    "resumeMode": "resume",
    "whenBusy": "queue"
  }
}
```

关键约束：

- `execution.agentField` 必须是 `config.schema.json` 中声明过的智能体配置项 key；
- 请求不能直接发送 `agentId`、`executor`、`triggerKey`、`bindingId` 等字段；平台只从已保存配置读取实际智能体；
- `requestId` 同时用于幂等，必须原样写入 `Idempotency-Key`；
- 网络失败时用同一个 `requestId` 重试；成功接收后不要再次提交同一事件；
- `title` 和 `task` 是最终内容，平台不会再用另一套业务规则改写；
- 请求中不能出现 `executor`、`agentId`、`workflowId`、`bindingId` 等执行者字段；
- `execution.workDir` 如果提供，必须是服务已经解析好的完整绝对路径；不能发送相对路径。省略时平台为本次任务自动分配工作目录；
- `execution.whenBusy` 取 `queue` 时在平台全局并发上限满后继续排队，取 `skip` 时直接跳过本次派发并在投递记录中说明原因；
- 平台返回 `202` 表示已接管并排队，不表示任务已经执行成功；
- 同一请求重试返回 `200` 和已有投递记录，不会重复创建任务；
- `409 agent_field_invalid`、`409 agent_not_configured`、`409 agent_unavailable` 表示配置项无效、尚未选择智能体，或选中的智能体已不可派发；修正服务配置或由用户重新选择，不要绕过平台自行创建任务；
- `429` 时保留同一 `requestId`，按 `Retry-After` 后重试。

## 服务程序骨架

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

用户点击“安装触发服务”后，平台会重新校验整个包，并以停用状态安装。用户随后在触发器页填写普通配置，在带智能体标记的字段里选择本机智能体，再手动启用服务。服务发出请求时用 `execution.agentField` 指定本次读取哪个配置项。工作目录由每次请求提供完整绝对路径，或省略后由平台自动分配。所有服务共享设置页里的全局同时运行上限。
