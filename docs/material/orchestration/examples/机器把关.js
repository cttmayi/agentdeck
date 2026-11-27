// 机器把关：把关者必须能被判（要么带判定函数，要么是人 gate）
const 写作 = agent('写作员')
const 审查 = agent('审查员', (意见) => ({
  result: /通过|没问题|可用/.test(意见) ? 'pass' : 'fail',
}))
const 收尾 = agent('收尾员') // 失败那一条要有**一步**把话写下来（原则 3）

const 结果 = await loop(写作, 审查, '{{task}}', { maxRounds: 2 })

if (结果.result === 'fail') {
  // 不要 `return '两轮都没过…'`——没人看（原则 2）
  await 收尾.run(
    `把这次失败写到 未通过-今天.md：结论=未通过、审校意见、最后一版正文。\n\n` +
      `审校意见：${结果.guard?.message ?? '（没有意见）'}\n\n正文：\n${结果.message ?? ''}`,
  )
} else {
  await 收尾.run(`把通过的终稿写到 终稿-今天.md：\n\n${结果.message ?? ''}`)
}
