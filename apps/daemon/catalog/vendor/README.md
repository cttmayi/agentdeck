# vendored 的第三方技能（内置智能体用）

> 目录里的内容**是别人的**（按 pin 原样 vendor，D278）；我们的东西不在这里。
> 每个子目录有一份 `UPSTREAM.md`：上游 url、commit、许可、跳过项、内容指纹。
> 升版本：改 `tools/vendor/pins.json` 的 `ref` → `pnpm run sync:vendor` → 提交。

- `distilly/` —— 73 个文件，commit `0afc45c29c`（起草用：persona 蒸馏 + 自带 writer）
- `skill-creator/` —— 18 个文件，commit `e4bb5d960d`（起草用：写 skill 的通用写法）
- `grilling/` —— 2 个文件，commit `6f7f7831a6`（助手用：把计划/设计按"设计树 + 分轮 frontier"问清楚）

> 挂给谁只有一份名单：`apps/daemon/src/vendor-skills.ts` 的 `BUILTIN_EXCLUSIVE_SKILLS`
> （起草者 distilly + skill-creator，助手 grilling，生成者不挂——它们的写法知识在资料包）。
> `grilling` 的 `LICENSE` **取自仓库根**（上游子目录里没有单独一份，`UPSTREAM.md` 里写明了）。
- `grilling/` —— 2 个文件，commit `6f7f7831a6`
