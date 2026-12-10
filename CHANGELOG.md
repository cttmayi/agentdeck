# 变更记录

本文件由 `pnpm run release` 维护：条目机械取自 `git log`（上一版 tag 之后），
不做摘要、不调用模型——"这一版改了什么"必须能一条条核对到提交。

## [0.1.1] - 2026-12-10

**验证**：`pnpm run check + build:web` 全绿（**2616** 条测试，0 失败）。

- 改版本号之前必须跑过完整验证：release 第一步就是 check + build:web，不绿不放行（D498）
- 把发版节奏写进 CLAUDE.md 与 D497：手动发版，agent 收尾时提议（不加 pre-push 守卫）

## [0.1.0] - 2026-12-10

第一版。功能清单与来龙去脉见 `docs/README.md` 与 `docs/srs/requirements.md` §16 的决策记录，
不在这里重复一遍（两份清单必然漂）。
