// 并行：返回值是 Reply 数组（按顺序对应各自的人）——扇出之后**另排一步汇总/落盘**
const 甲 = agent('调研员甲')
const 乙 = agent('调研员乙')
const 汇总 = agent('主编')

const [a, b] = await parallel([甲, 乙], '{{task}}')

// 扇出的分支看不到彼此 ⇒ 合起来要显式传进下一步（原则 1：落成文件）
await 汇总.run(
  `把这两份合成一份终稿，写到 终稿-今天.md：\n\n` +
    [a.message, b.message].flat().join('\n\n'),
)
