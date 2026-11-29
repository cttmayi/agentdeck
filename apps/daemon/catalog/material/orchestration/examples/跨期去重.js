// 跨期去重：每期只做「没做过的那一条」，状态由脚本写、不由模型记
//
// 对应 principles.md 的原则 4（跨次累计）。要点：
//   · 去重单位 = **源条目 id**（URL / GUID / 编号）——所以判定是"字符串相等"，不判语义；
//   · 状态（已处理的 id）落在**固定工作目录**的 `_seen/seen.txt`，一行一个；
//   · 取候选与写状态都走**脚本**（`dedupe.mjs pick` / `add`，见 examples/），
//     模型不参与"记没记住"，也不参与"是不是重复"的判定；
//   · 没有新材料就**如实说**，不许把上一期换个说法重写一遍。
//
// ⚠️ 工作目录必须是固定的：定时任务里把「工作目录」填死、启动方式选「原目录」；
//    手动运行也要每次都填同一个路径——否则 `_seen/` 每天都是空的，去重从第二天起就假了。
// ⚠️ 这份只是骨架：源从哪来、候选怎么排序、产出长什么样，都由这条编排自己的资料决定。
// ⚠️ dedupe.mjs 本身要**先落到固定工作目录**（不存在才写，照 examples/dedupe.mjs 原样）；
//    之后每期直接调用——不要每期重写一份。

const 侦察 = agent('侦察员') // 抓候选 → candidates.txt（一行一个 id，已按时间倒序）
const 选材 = agent('选材员') // 排除已处理，取第一条 → 选题-<日期>.md；没有就写「无」
const 撰稿 = agent('撰稿员') // 按选题写本期产出（文件里写清落盘名，见原则 1）
const 归档 = agent('归档员') // 把本期选中的那个 id 幂等写进 _seen/seen.txt

await 侦察.run('抓今天的候选，写出 candidates.txt（一行一个 id，按时间倒序）')

// 选材员的指令里写死这两条，它照做、不自己判断"像不像"：
//   node dedupe.mjs pick --candidates candidates.txt --seen _seen/seen.txt
//     → 退出码 0 打印选中的 id；退出码 1 = 没有新候选
//   pick 退出码 1 ⇒ 在 选题-<日期>.md 里写「无」，并说明"今天的候选都处理过了"
await 选材.run('用 dedupe.mjs pick 剔除已处理的 id，选一条；没有新候选就写「无」→ 选题-<日期>.md')

const 选题 = await 选材.run('把 选题-<日期>.md 的状态念出来（有 / 无）')

if (String(选题.message ?? '').includes('无')) {
  // 没有新材料：如实收尾（原则 3 的"失败/空转要看得见"）。**不要**跑撰稿。
  await 归档.run('本期无新材料：在 _seen/index.md 记一行「<日期> 无」，不写 seen.txt')
} else {
  await 撰稿.run('按 选题-<日期>.md 写本期产出（落盘名写死，见原则 1）')
  // 幂等：同一个 id 第二次写不会多一行（`add` 里就是这么实现的）
  await 归档.run(
    'node dedupe.mjs add --seen _seen/seen.txt --id "<本期选中的 id>"；' +
      '然后在 _seen/index.md 记一行摘要',
  )
}
