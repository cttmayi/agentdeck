// 人把关：reuseOutput = 第一轮不重跑执行者，直接把他刚审过的那一版摆给人看
//
// 判定函数与 `api.md` §3.2 / `机器把关.js` 同一段（先把格式抹平、先认否决词、只认最后一处结论）
const 判定 = (意见) => {
  const 全文 = (Array.isArray(意见) ? 意见.join('\n') : String(意见 ?? ''))
    .replace(/[*_`]/g, '')
    .replace(/[：:]/g, ':')
  const 末次 = [...全文.matchAll(/结论\s*:\s*(不通过|未通过|打回|通过|PASS|FAIL|pass|fail)/g)].at(-1)?.[1]
  if (末次 === undefined) {
    return { result: 'fail', message: '没找到「结论：…」，按不通过处理（把关员要写清结论）' }
  }
  if (/^(不通过|未通过|打回|FAIL|fail)$/.test(末次)) return { result: 'fail', message: 全文 }
  return { result: 'pass' }
}

const 写作 = agent('写作员') // 执行者：默认续会话（每轮都在同一份稿子上改）
// 把关者一律 `{ resume: false }`：每一轮拿标准重新判**这一版**（理由见 `机器把关.js` 那句注释）
const 机器审查 = agent('审查员', 判定, { resume: false })

await loop(写作, 机器审查, '{{task}}') // 机器先过一道

const 人审 = await loop(写作, gate('文章已完成，请过目；不满意就写意见'), {
  maxRounds: 3,
  reuseOutput: true, // 人刚审过的那版不再重跑
})

// 人没通过也要有一步把事情写下来（原则 3）
const 收尾 = agent('收尾员')
if (人审.result === 'fail') {
  await 收尾.run(`把人的否决意见与最后一版正文写到 未通过-今天.md：${人审.guard?.message ?? ''}`)
} else {
  await 收尾.run(`把通过的终稿写到 终稿-今天.md：\n\n${人审.message ?? ''}`)
}
