/**
 * `agentdeck/svelte-text-cjk`：**模板里的文字必须走词表**（`$t('…')`），不许硬编码中文。
 *
 * ══════════════════════════════════════════════════════════════════
 * 为什么值得一条规则（而不是"记得就好"）
 * ══════════════════════════════════════════════════════════════════
 *
 * 本仓库是双语的（`packages/i18n` 里每条词条都有 `zh` / `en`），语言在启动时由身份接口
 * 决定。界面上硬编码一句中文，症状是：**切成英文之后那一句还是中文**——而它不报错、
 * 不影响布局，只有那个语言的使用者会看到一句看不懂的字。
 *
 * 更隐蔽的一种：同一句话在两处各写一遍，改文案时只改了一处（`i18n.test.ts` 能管"同义
 * 只许一个叫法"，但它管不到"根本没进词表"的那些）。
 *
 * ══════════════════════════════════════════════════════════════════
 * 口径：**只看模板的文本节点**，不看属性、不看注释、不看 `<style>`
 * ══════════════════════════════════════════════════════════════════
 *
 * 第一版用正则扫整个 `.svelte` 文件，得到 909 处"违规"——绝大多数是误报：
 * 属性值里的中文（`placeholder="搜索"` 是**要**进词表的，但值也可能来自 `$t`）、
 * 注释里的中文（本仓库的注释本来就用中文写），以及 `<style>` 里的字体名。
 *
 * 现在只认 `SvelteText`（模板里的纯文本节点）——**零误报、零存量**。
 * 属性里的硬编码中文暂不管（那里 `$t(...)` 与字符串拼接混在一起，静态判容易冤枉）。
 *
 * 合法豁免：确实不该进词表的固定文本（例如 `·`、`→` 这类符号不是中文，自然不会报；
 * 真要写中文就写 `{@html}`/表达式，或者用 `<!-- eslint-disable-next-line -->`）。
 */

/**
 * **只认汉字**（`\u4e00-\u9fff`），不认全角标点。
 *
 * 为什么把标点放出去：实测剩下的违规全是排版胶水——`「{text}」`、`（{n}）`、`{day} 日` 里的
 * 括号与引号。它们在英文界面下确实也该换（`({n})` / `"{text}"`），但改它要动一打模板与文案，
 * 属于**单独一轮**的活；混在这条规则里会让它一出生就带 11 条存量，而存量一多就没人看。
 * 汉字不行：一句中文摆在那里，英文界面上是**看不懂**，不是"样式不对"。
 */
const CJK = /[\u4e00-\u9fff]/

/** @type {import('eslint').Rule.RuleModule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description: '模板文本节点里的中文必须走词表（$t），否则切成英文之后那一句还是中文',
    },
    schema: [],
    messages: {
      hardcoded:
        '模板里硬编码了中文（{{text}}）→ 换成 `{$t(\'…\')}` 并把它写进 `packages/i18n/src/web/`：' +
        '硬编码的那句在英文界面下仍然是中文，而且不报错、不影响布局，只有那个语言的使用者会看到',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode()
    return {
      SvelteText(node) {
        /*
         * ⚠️ `<style>` 与 `<script>` 里的文字**也是** `SvelteText` 节点（第一版没排除，
         *   于是把 `<style>` 里的注释与字体名整片报了出来——实测 40 多个文件误报）。
         *   往上看祖先里有没有这两种元素，有就不是"模板里给使用者看的字"。
         */
        for (let up = node.parent; up !== null && up !== undefined; up = up.parent) {
          if (up.type === 'SvelteStyleElement' || up.type === 'SvelteScriptElement') return
        }
        const value = String(node.value ?? '')
        if (!CJK.test(value)) return
        const shown = value.trim().slice(0, 24)
        context.report({ loc: node.loc ?? undefined, messageId: 'hardcoded', data: { text: shown } })
        void sourceCode
      },
    }
  },
}

export default rule
