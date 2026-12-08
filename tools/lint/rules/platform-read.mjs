/**
 * `agentdeck/platform-read`：**平台差异只许注入，不许在适配器里读**（两条判据）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 它挡的是什么（`CLAUDE.md` 硬约束 9 的第二条，此前只有测试在管）
 * ══════════════════════════════════════════════════════════════════
 *
 * 仓库对平台差异的写法有一条纪律：**平台是参数**（`platform: 'win32'` 传进去），
 * 不是 `process.platform` 现读。理由有两次真实代价：
 *
 *   · **D488 / D483 / D487**（Windows 上「打开」既没窗口也没提示）：三个提交全是
 *     "在 Windows 上分支走错"，而 macOS 上永远绿——因为分支条件来自现读的平台；
 *   · 注入之后同一套判据能在任何一台机器上钉住两侧行为（`tests/platform-compat.test.ts`），
 *     CI 才敢跑 windows-latest 与 ubuntu-latest 两个矩阵。
 *
 * 所以这里两条：
 *
 *   ① **适配器包**（`packages/agent-claude|codex|generic`）一律不许读 `process.platform`
 *      ——平台由调用方注入（当前**零违规**，规则是防回归）；
 *   ② **`taskkill` 只许在 `packages/agent-core/src/process-tree.ts` 里 spawn**
 *      ——"收进程树"只有一处实现（Windows 上 `kill(pid)` 杀不掉子进程，必须 `taskkill /T /F`；
 *      散开写就会出现"某条路径忘了带 `/T`，子进程活下来把目录锁住"这类事故）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么**不**做"全仓白名单"
 * ══════════════════════════════════════════════════════════════════
 *
 * 全仓 `process.platform` 有 19 个文件、45 处（命令行组装、reveal、原子写、探针…），
 * 每一处都"有理由"——于是白名单会变成一份 19 行的清单，而**清单一旦长到没人读，
 * 规则就死了**（`ui-style.md` 里那条"白名单只会变长，不写理由的白名单三个月后就没人敢删"）。
 * 所以只钉**纪律明说**的那一块（适配器 + 收进程），其余留给 review。
 *
 * `tools/` 不受第 ② 条约束：那是开发工具（探针在 Windows 上要自己收 Chrome），不是产品代码。
 */

/** 适配器包：平台必须由调用方注入。 */
const ADAPTER = /[\\/]packages[\\/]agent-(claude|codex|generic)[\\/]/

/** 唯一允许 spawn `taskkill` 的地方。 */
const TASKKILL_HOME = 'packages/agent-core/src/process-tree.ts'

/** 产品代码（`tools/`、`tests/` 不算）。 */
const PRODUCT = /[\\/](apps|packages)[\\/]/

function normalize(filename) {
  return filename.split('\\').join('/')
}

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        '平台是参数不是现读：适配器不许读 process.platform，`taskkill` 只许在 process-tree.ts（CLAUDE.md 硬约束 9）',
    },
    schema: [],
    messages: {
      adapterReadsPlatform:
        '适配器里读了 `process.platform`——平台由调用方**注入**（`platform: "win32"`），否则 Windows 上的分支永远只在那台机器上被测到（D483/D487/D488）',
      strayTaskkill:
        '`taskkill` 只许在 packages/agent-core/src/process-tree.ts 里 spawn——收进程树只该有一处实现（Windows 上 `kill(pid)` 杀不掉子进程）',
    },
  },
  create(context) {
    const file = normalize(context.filename ?? context.getFilename())
    const isAdapter = ADAPTER.test(file)
    const isProduct = PRODUCT.test(file)
    const mayKill = file.endsWith(TASKKILL_HOME)
    return {
      MemberExpression(node) {
        if (!isAdapter) return
        const { object, property, computed } = node
        if (object.type !== 'Identifier' || object.name !== 'process') return
        const name = computed
          ? node.property.type === 'Literal'
            ? node.property.value
            : null
          : property.type === 'Identifier'
            ? property.name
            : null
        if (name !== 'platform') return
        context.report({ node, messageId: 'adapterReadsPlatform' })
      },
      Literal(node) {
        if (!isProduct || mayKill) return
        if (node.value !== 'taskkill') return
        context.report({ node, messageId: 'strayTaskkill' })
      },
    }
  },
}

export default rule
