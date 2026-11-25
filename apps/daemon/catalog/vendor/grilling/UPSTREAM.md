# 上游来源（grilling）

> 这份内容**不是我们写的**：它按 pin 从上游原样 vendor 进来（D278）。
> 改它没有意义（下次同步会被覆盖）；要改行为请改**我们的**资料/代码，或与上游提。

- 上游：https://github.com/mattpocock/skills
- 分支 / 标签：main
- **commit**：`6f7f7831a625f040a8e06a0e7954826b87ce775a`
- 取的是：`skills/productivity/grilling/`
- 许可：MIT（原文见 `LICENSE`）（取自**仓库根**的 `LICENSE`——该子目录里没有单独一份）
- 未 vendor 的目录：`agents/`（CI / 文档站素材 / 上游自己的测试，与本平台无关）
- 文件数：2
- **内容指纹（sha256）**：`c81c93cd14f48913d5bab92bdec8d20b0dc437503c6345418ba7b04942b301f7`

同步命令：`pnpm run sync:vendor`（改 `tools/vendor/pins.json` 的 `ref` 就是升版本）。
