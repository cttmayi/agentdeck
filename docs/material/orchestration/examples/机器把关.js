// 机器把关：把关者必须能被判（要么带判定函数，要么是人 gate）
//
// 判定函数是**唯一说了算的东西**——loop 拿到它回的 pass/fail 就走哪个分支。
// 下面这一份与 `api.md` §3.2 同一段（照抄它，别自己缩写）：它吃得下「结论：**通过**」
// 这种带 markdown 的写法、先认否决词（"不通过"里也有"通过"）、并且只认**最后一处**结论。
const 判定 = (意见) => {
  const 全文 = (Array.isArray(意见) ? 意见.join('\n') : String(意见 ?? ''))
    .replace(/[*_`]/g, '') // 抹掉 markdown 强调标记
    .replace(/[：:]/g, ':') // 全角冒号统一成半角
  const 末次 = [...全文.matchAll(/结论\s*:\s*(不通过|未通过|打回|通过|PASS|FAIL|pass|fail)/g)].at(-1)?.[1]
  if (末次 === undefined) {
    return { result: 'fail', message: '没找到「结论：…」，按不通过处理（把关员要写清结论）' }
  }
  if (/^(不通过|未通过|打回|FAIL|fail)$/.test(末次)) return { result: 'fail', message: 全文 }
  return { result: 'pass' }
}

const 写作 = agent('写作员') // 执行者：默认续会话（每轮都在同一份稿子上改）
// ⚠️ 把关者要 `{ resume: false }`：每一轮都拿标准重新判**这一版**。不写它，第二轮的把关就带着
//    自己上一轮的结论和前几版稿子重新判（还会搞不清"我在审哪一版"）。
const 审查 = agent('审查员', 判定, { resume: false })
const 收尾 = agent('收尾员') // 失败那一条要有**一步**把话写下来（原则 3）

const 结果 = await loop(写作, 审查, '{{task}}', { maxRounds: 2 })

if (结果.result === 'fail') {
  await 收尾.run(`把这次没过写到 未通过-今天.md：\n\n${结果.guard?.message ?? ''}`)
} else {
  await 收尾.run(`把通过的终稿写到 终稿-今天.md：\n\n${结果.message ?? ''}`)
}
