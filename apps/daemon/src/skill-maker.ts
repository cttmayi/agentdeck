/**
 * **技能生成者的约定**（2026-11，D324）。
 *
 * 与「编排生成者」同构（D255 起它把候选写成**存储的形状**，2026-11 拍了这条路）：
 * 生成者不写"一张草稿 md"，而是把候选技能写成**与技能库一样的目录**——
 *
 *   <聊天工作目录>/skills-draft/<技能名>/
 *     SKILL.md           正文（= Skill.body；frontmatter 里的 description 是"这技能干什么"）
 *     <其他支持文件>      scripts/ references/ …（相对路径就是库里的相对路径）
 *
 * 于是入库**不需要翻译**：校验 + 搬目录（`skill-candidate.ts` 读、`skill-adopt.ts` 收）。
 *
 * 为什么产物目录是"聊天工作目录里的暂存区"而不是技能库：
 * 使用者拍的是「在聊天的工作目录生成存储的格式，等**人点确认**再入库」（D255 同一句）。
 * 生成者一路写候选，人看过之后按一次按钮才落库——落库之前库里一条都不会多。
 *
 * ⚠️ 与**沉淀**那条链的关系：技能生成者（槽位 `drafter`）同时是沉淀 chain 的起草者，
 *   它那边把素材写成 `skill-draft-<runId>/skill/<技能名>/`（另一处落点，见
 *   `crystallize-artifacts.ts`）。两处不许混：聊天这条的候选在 `skills-draft/`，
 *   沉淀那边在自己的起草小屋；同名也不互相覆盖（入库时才按"同名"规则处理）。
 */

/** 生成产物的暂存根（工作目录下的 `skills-draft/`；一个候选 = 一个子目录）。 */
export const SKILL_DRAFT_DIR = 'skills-draft'

/**
 * 技能名同时是**磁盘上的目录名**（`<技能库根>/<名字>/`、注入时 `<skillsRoot>/<名字>/`），
 * 所以格式是硬的：小写字母/数字/连字符、最长 63、以字母或数字开头。
 *
 * ★ 这一条与协议 `Skill.name` 的正则、`skill-source` 的 `SKILL_NAME_PATTERN` 是**同一个规则**；
 *   这里之所以再写一遍常量而不是 import：候选校验要**不抛错**地给出"这个名字不行"，
 *   而 `assertValidSkillName` 是抛错的（它服务于"装不进去就失败"的那条路）。
 *   三处口径若哪天分叉，`skill-candidate.test.ts` 里那条 kebab 用例会先红。
 */
export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/
