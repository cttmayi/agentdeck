# 实验程序运行时接口

平台启动程序时注入：

```text
AGENTDECK_CONTROL_URL
AGENTDECK_RUNTIME_TOKEN
AGENTDECK_EXPERIMENT_ID
AGENTDECK_EXECUTION_ID
AGENTDECK_FLOW_VERSION
AGENTDECK_RESUME=0|1
AGENTDECK_CONFIG={absolute-config-path}
```

下文的 `{control}` 指 `AGENTDECK_CONTROL_URL`。请求使用 JSON；除读取上下文外都要发送 `Authorization: Bearer {token}`。令牌只属于本次执行和本次实验。

## 读取上下文

```http
GET {control}/runtime/context
```

返回实验、当前执行、流程版本、已有记录、输出路径和继续运行信息。每次执行开始时先读它。不要根据 `AGENTDECK_RESUME` 自己猜测历史；以返回的记录和文件为准。

## 请求智能体运行

```http
POST {control}/runtime/agent-runs
{
  "agentId": "agent-id",
  "task": "实现候选方案 A，并运行验证",
  "cwd": "candidates/a"
}
```

创建成功后返回 `runId`。`cwd` 省略时使用实验工作目录；提供时必须是实验工作目录内的相对路径。

```http
GET {control}/runtime/agent-runs/{runId}
```

状态为 `queued`、`running`、`completed` 或 `failed`。完成时带输出，失败时带错误。创建请求成功只表示平台接管，不表示智能体已完成。程序决定什么时候创建、并行创建多少以及如何检查结果。

## 记录过程

```http
POST {control}/runtime/records
{
  "key": "validation:1",
  "kind": "验证 #1",
  "title": "开发集 v3 + 策略集 v1",
  "summary": "运行中"
}
```

`key` 可选，用于幂等创建。相同实验内重复提交同一个 key 返回已有记录。`kind` 和 `title` 是普通文本，不是平台枚举。不要提交记录 ID、时间、流程版本、执行归属等平台字段。

```http
PATCH {control}/runtime/records/{recordId}
{
  "summary": "三个数据集的宏平均提升 2.1%"
}
```

```http
POST {control}/runtime/records/{recordId}/finish
{
  "outcome": { "label": "通过", "tone": "positive" },
  "outputs": [
    { "path": "reports/validation.html", "label": "验证报告" }
  ]
}
```

`tone` 为 `neutral`、`positive`、`warning` 或 `negative`。输出路径必须在实验工作目录内。程序决定文件格式和内容，平台只保存并打开入口。

## 结束实验

```http
POST {control}/runtime/finish
{
  "outcome": { "label": "目标达成", "tone": "positive" },
  "summary": "验证通过，结果写入 reports/final.md"
}
```

程序可以报告达成、失败或需要用户处理。是否继续下一轮由当前流程和结果决定。结束接口报告目标状态，不会代替平台保存流程或启动下一次运行。

## 管理接口不是程序接口

实验程序不能创建、修改、保存、启动或停止实验。只允许本机页面来源的实验管理接口也不应被程序调用。程序使用自己收到的执行令牌和 `{control}/runtime/...` 接口报告事实。
