// 接力：甲做完交给乙（flow 只传文本），最后一步**落盘**——不靠 return
const 取数 = agent('数据员')
const 成稿 = agent('写作员')
const 交付 = agent('交付员') // 这个人必须写进 agents/

const 结果 = await flow([取数, 成稿], '{{task}}')

// 交付是人能看见的那一步：文件名写死（原则 1）
await 交付.run(
  `把这份稿子写到 终稿-今天.md，正文从下面开始：\n\n${结果.message ?? ''}`,
)
