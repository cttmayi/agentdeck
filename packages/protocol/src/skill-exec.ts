/**
 * 技能支持文件里**哪些应当带可执行位**——只有这一处定义。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么需要这条规则（2026-11 实测踩到的）
 * ══════════════════════════════════════════════════════════════════
 *
 * 技能里的脚本是**给 CLI 里的模型去执行**的。实测（真 daemon、真 claude / 真
 * codex）时发现的真事：装进来的 `scripts/probe.sh` 在注入目录里是 `-rw-r--r--`，
 * 模型 `./scripts/probe.sh` 直接 `permission denied`，得改写成 `/bin/bash
 * scripts/probe.sh` 才能跑。两个 runtime 都这样。
 *
 * 根因不在寻址（两个 CLI 自己会把技能目录交给模型：claude 在技能加载时给
 * base directory，codex 在技能清单里给绝对路径），而在**写入丢了 mode**：
 * `Skill.files` 是 `Record<路径, 文本>`，从来不住可执行位；`writeFile` 默认
 * 644。于是"作者在自己机器上 `chmod +x` 过的脚本"装进来就变成了不可执行。
 *
 * 修法的两条路都在这儿汇合：
 *   · **来源说得清**（从本地目录装）⇒ 安装时 stat 一次，把带 `+x` 的路径记进
 *     `Skill.executable`（磁盘是权威，读回时也 stat）；
 *   · **来源说不清**（从 GitHub 装——那边不保留 mode；或技能生成者现写的文本）
 *     ⇒ 按**扩展名**兜底：POSIX shell 脚本（`.sh` / `.bash` / `.command`）一律
 *     给可执行位。刻意**不**把 `.js` / `.mjs` / `.py` 也拉进来：那些是
 *     `node x.mjs` / `python x.py` 调用的，执行位没有意义，而"所有脚本都给
 *     +x"会让技能目录里一堆数据文件长得像程序。
 *
 * ⚠️ 这条规则是**幂等**的：重复注入、重复 chmod 结果一样；只在文件路径上生效，
 *    不碰内容、不碰权限的其余位（不遮挡读写）。
 */
export const EXECUTABLE_SKILL_FILE_EXTENSIONS = ['.sh', '.bash', '.command'] as const

/**
 * 这个支持文件要不要可执行位。
 *
 * `declared`：来源里明确记为可执行的相对路径（安装时从源文件 stat 出来的）。
 * 它优先——作者的判断比扩展名准（`.command` 之外的自定义脚本名也算）。
 */
export function isExecutableSkillFile(
  relativePath: string,
  declared: readonly string[] | null | undefined,
): boolean {
  if (declared !== null && declared !== undefined && declared.includes(relativePath)) return true
  const lower = relativePath.toLowerCase()
  return EXECUTABLE_SKILL_FILE_EXTENSIONS.some((ext) => lower.endsWith(ext))
}
