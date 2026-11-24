# 上游来源（distilly）

> 这份内容**不是我们写的**：它按 pin 从上游原样 vendor 进来（D278）。
> 改它没有意义（下次同步会被覆盖）；要改行为请改**我们的**资料/代码，或与上游提。

- 上游：https://github.com/titanwings/distilly
- 分支 / 标签：dot-skill
- **commit**：`0afc45c29c360ba7bc8260f1bb0bf34e9155f4fa`
- 取的是：仓库根
- 许可：MIT（原文见 `LICENSE`）
- 未 vendor 的目录：`.github/`、`docs/`、`tests/`（CI / 文档站素材 / 上游自己的测试，与本平台无关）
- 文件数：73
- **内容指纹（sha256）**：`daf0ccefe8be6eddfdc147abbcb4eee5cbfb581ea9a1dd8d27dd860af5fee952`

同步命令：`pnpm run sync:vendor`（改 `tools/vendor/pins.json` 的 `ref` 就是升版本）。
