# AgentDeck

AgentDeck 是一个运行在本机的 AI 工作台。把任务交给 Claude Code、Codex 或其他已安装在电脑上的智能体 CLI，让它们读写工作目录、运行命令并把结果留下来。

对话、任务、文件和执行都留在你的电脑上。AgentDeck 不提供账号系统，也不会把对话、文件或记忆上传到云端。

## 能做什么

| 功能 | 用途 |
|---|---|
| **聊天** | 直接和智能体讨论，也可以让它在你指定的工作目录里动手干活 |
| **任务** | 提交一件具体的事，查看执行过程和最终结果；不满意可以继续反馈 |
| **编排** | 把多个智能体的顺序、循环、并行和复核写成固定流程 |
| **技能** | 安装可复用的方法、资料和脚本，让智能体按同一套方式做事 |
| **智能体** | 配置指令、技能、记忆和使用的 CLI，保存成可反复使用的助手 |
| **定时任务与触发器** | 按时间、目录变化或 Webhook 自动发起工作 |
| **沉淀** | 把一次成功的执行整理成技能，或者生成新的智能体 |

## 安装

### 需要什么

- **Node.js 22.6 或更高版本**，推荐 Node.js 24。安装包自带 npm。
- 至少一个已经安装并登录的智能体 CLI，例如 [Codex](https://github.com/openai/codex) 或 [Claude Code](https://claude.com/product/claude-code)。
- 安装发布版**不需要** Git、pnpm，也不需要下载源码或构建界面。

AgentDeck 可在 macOS、Linux 和 Windows 上运行。Windows 的已知限制见 [Windows 兼容说明](docs/reference/windows-compat.md)。

### 安装发布版

安装最新正式版：

```bash
npm install -g https://github.com/cttmayi/agentdeck/releases/latest/download/agentdeck.tgz
```

不需要语音功能时，可以加 `--omit=optional`，安装过程只需要访问 GitHub：

```bash
npm install -g --omit=optional https://github.com/cttmayi/agentdeck/releases/latest/download/agentdeck.tgz
```

这条地址始终指向最新正式版，升级时重跑同一条命令即可。需要安装指定版本时，再从 [GitHub Releases](https://github.com/cttmayi/agentdeck/releases) 下载对应的 `agentdeck-X.Y.Z.tgz`。

> 不要执行 `npm install -g agentdeck`。npm registry 里的同名包不是这个项目。

### 启动

```bash
agentdeck
```

程序会在前台运行并打开 <http://127.0.0.1:4517>。终端关闭后服务也会停止；按 `Ctrl+C` 可以主动退出。只想启动服务、不自动打开浏览器，可以使用：

```bash
agentdeck --no-open
```

### 升级与卸载

- **升级**：在应用里的「关于 → 应用更新」检查更新，或者重新执行上面的固定安装命令。
- **卸载**：执行 `npm rm -g agentdeck`。
- 卸载程序不会删除你的数据、工作目录或已安装技能。

## 第一次使用

1. 启动 AgentDeck，打开 <http://127.0.0.1:4517>。
2. 先进入「关于」，确认「运行环境」里至少有一个 CLI 显示为「可用」。没有可用 CLI 时，任务无法执行。
3. 进入「任务」，点击「新建任务」，写清楚要做什么并选择一个智能体。首次启动会自带一个可用的「助手」。
4. 提交后可以查看实时过程；完成后，页面会显示最终结果和工作目录里的文件。
5. 如果结果不满意，在任务里提交「反馈」继续修改。它会在同一个工作目录里接着做。

想先随便聊聊，可以直接进入「聊天」页。需要固定流程、多人协作或审核时，再到「编排」页创建流程。

## 你的数据在哪里

默认情况下：

| 内容 | 位置 |
|---|---|
| 应用数据、任务记录和设置 | `~/.agentdeck/` |
| 任务工作目录 | `~/agentdeck-workspace/` |
| 已安装的技能 | `~/.agentdeck/skills/` |

实际路径以「关于 → 存储」显示为准。建议定期备份 `~/.agentdeck/` 和 `~/agentdeck-workspace/`。

## 使用前需要知道

- **智能体会以你的系统用户身份执行命令。** 默认权限档位是 `unrestricted`，它不是一个隔离的沙箱。
- 希望减少误写，可以在 macOS/Linux 上用 `agentdeck --sandbox workspace-write` 启动。它只能限制一部分越界写入，不能代替容器、独立用户或虚拟机。
- 从 GitHub 或另一台 AgentDeck 安装的技能、智能体可能包含脚本和指令，只安装你信任的来源。
- AgentDeck 只在明确操作时访问网络，例如安装 GitHub 技能、刷新目录、下载模型或检查更新。

完整边界说明见 [安全参考](docs/reference/security.md)。

## 更多文档

- [概念说明](docs/guide/02-concepts.md) · [任务](docs/guide/04-tasks.md) · [编排](docs/guide/05-workflows.md) · [技能](docs/guide/06-skills.md)
- [常见问题](docs/guide/07-trouble.md)
- [编排写法](docs/reference/orchestration-api.md) · [技能格式与安装](docs/reference/skills.md)
- [常驻运行、端口与 `remote` 目录](docs/reference/deployment.md)
- [开发与代码结构](docs/README.md)

## 从源码运行

开发 AgentDeck 需要 Node.js、pnpm 和 Git：

```bash
pnpm install
pnpm run build:web
pnpm run daemon
```

界面会在 <http://127.0.0.1:4517> 启动。提交代码前执行 `pnpm run check`。如果想同时运行发布版和开发版，使用 `pnpm run daemon:dev`；它会使用 4519 端口和独立的数据目录。

## 许可

[Apache-2.0](LICENSE)
