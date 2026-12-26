# browser-core-probe

`pnpm run probe:core` 是 PR 与发布门禁里的真 Chrome 冒烟。它只检查稳定契约：

- daemon 九个路由在宽屏与窄屏都能挂载，页名与侧栏一致；
- 页面没有横向溢出，顶栏保持单行且控件尺寸受控；
- 离开并返回聊天页后，原 DOM 仍保留；
- 真实持久化的 242 轮长聊天能逐页加载完整，但始终只挂载视口附近的轮次；加载更早保持
  滚动锚点，顶部、中部、底部滚动都会切换窗口，切页返回后恢复原来的滚动位置；
- remote 两个路由、安装表单、翻译与顶栏契约正常。

`seed-chat.ts` 在 daemon 启动前写入这条 242 轮夹具：轮次包含短回复、较长 Markdown 与
代码块，回复来自已完成 run 的结果摘要，因此不会启动模型或访问网络。

它不依赖旧探针里的历史夹具与像素快照。完整布局检查保留在 `probe:layout` 与
`probe:remote`，由 `.github/workflows/probes.yml` 每天定时运行，负责继续暴露漂移。

```bash
pnpm run build:web
pnpm run probe:core
```

失败产物写在 `.cache/browser-core-probe/`：`report.json`、两套 `*.dom.html`、
`*.chrome.err` 与服务日志。
