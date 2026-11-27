// 人把关：reuseOutput = 第一轮不重跑执行者，直接把他刚审过的那一版摆给人看
const 写作 = agent('写作员')
const 审查 = agent('审查员', (意见) => ({ result: /通过/.test(意见) ? 'pass' : 'fail' }))

await loop(写作, 审查, '{{task}}') // 机器先过一道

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
