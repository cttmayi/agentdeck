import type { TextCatalog } from '../text.ts'

/**
 * 通用词：按钮、动作、以及会到处出现的短句。
 *
 * ⚠️ 只放**真正共用**的：同一个中文词在不同上下文里可能要译成不同的英文
 *    （"取消"在删除确认里是 Cancel，在"取消默认"里是 Unset）。硬凑共用键会让
 *    翻译在某一处别扭——宁可各写各的。
 *
 * ⚠️ 也**只放有人在用的**：这张表原来还铺了「删除 / 展开 / 重试 / 可选 / 是 / 否 /
 *    无 / 复制 / 已复制 / 加载中…」这些"以后总要用"的词，结果是**一条都没人用**，
 *    而各区域又各自写了一份同形的（D39 收尾时按"同一句话只有一个出处"收拢回来）。
 *    一张大部分没人用的共享词表比没有更糟：它会让人以为"这个词已经有人管了"。
 *    需要新词时再加一行，成本就是一行。
 */
export const commonText = {
  'common.save': { zh: '保存', en: 'Save' },
  'common.edit': { zh: '编辑', en: 'Edit' },
  // 2026-11：PromptEditor 大编辑器（入口按钮 + 弹层内部）
  'editor.expand': { zh: '展开编辑', en: 'Expand editor' },
  'editor.count': { zh: '{n} 字', en: '{n} chars' },
  'editor.lines': { zh: '行', en: 'lines' },
  'editor.shortcut': { zh: '⌘/Ctrl + Enter 保存 · Esc 取消', en: '⌘/Ctrl + Enter save · Esc cancel' },
  'common.saving': { zh: '保存中…', en: 'Saving…' },
  'common.cancel': { zh: '取消', en: 'Cancel' },
  'common.close': { zh: '关闭', en: 'Close' },
  /**
   * ★ 分批第 295 批：主区面板的**返回**（设置从右抽屉搬进主区之后，右栏被面板换掉，
   *   "点列表回去"这条路此刻不存在 ⇒ 面板头部必须有一颗一直可见的返回）。
   */
  'common.backPanel': { zh: '← 返回', en: '← Back' },
  /**
   * ★ 分批第 203 批：栏脚输入条上那颗回形针（聊天页与沉淀页**同一颗**，
   * 所以词条放在 common 里，不放任何一边的业务表里）。
   */
  /**
   * ★ 分批第 204 批：「工作目录的文件」标题行末尾那句极淡的提示。
   * 拖拽区只在悬停时才有虚线框——不写这一句，使用者根本不知道能拖（使用者自己就问过
   * "有支持拖动上传吗"）。
   */
  'common.dropFilesHint': { zh: '可把文件拖进来', en: 'drop files here' },
  'common.create': { zh: '创建', en: 'Create' },
  'common.creating': { zh: '创建中…', en: 'Creating…' },
  'common.refresh': { zh: '刷新', en: 'Refresh' },
  'common.retry': { zh: '重新加载', en: 'Reload' },
  'common.tryAgain': { zh: '重试', en: 'Try again' },
  'common.clearFilter': { zh: '清除搜索', en: 'Clear search' },
  'common.uninstall': { zh: '卸载', en: 'Uninstall' },
  'common.uninstalling': { zh: '卸载中…', en: 'Uninstalling…' },
  'common.preview': { zh: '预览', en: 'Preview' },
  'common.previewing': { zh: '预览中…', en: 'Rendering…' },
  'common.collapse': { zh: '收起', en: 'Collapse' },
  'common.required': { zh: '必需', en: 'Required' },
  /** 「这一项没有版本号」——技能与工具两页同用（原来是 `tools.versionNone` 独有）。 */
  'common.noVersion': { zh: '无版本', en: 'No version' },
  /** 按钮置灰时的通用解释：**上一次操作还没结束**（项目纪律：置灰必须写清为什么）。 */
  /** 相对时间的四档（`lib/time.ts` 用；列表一律用它，准确时间放 `title`）。 */
  'common.justNow': { zh: '刚刚', en: 'just now' },
  'common.minutesAgo': { zh: '{count} 分钟前', en: '{count} min ago' },
  'common.hoursAgo': { zh: '{count} 小时前', en: '{count} h ago' },
  'common.daysAgo': { zh: '{count} 天前', en: '{count} d ago' },
  // 未来向（定时任务「下次触发」等）：2026-11 v8 补，与过去向对称
  'common.inMinutes': { zh: '{count} 分钟后', en: 'in {count} min' },
  'common.inHours': { zh: '{count} 小时后', en: 'in {count} h' },
  'common.inDays': { zh: '{count} 天后', en: 'in {count} d' },
  'common.busyHint': { zh: '上一次操作还没结束，稍等一下', en: 'The previous action has not finished yet — one moment' },
  /**
   * ★ D289：点短 id 复制完整 id 之后的回执（与 `files.copied` 同一句话，但那一句属于
   * 文件查看器；跨命名空间借键会让"这句是谁的"查不清）。
   */
  'common.copied': { zh: '已复制', en: 'Copied' },
} as const satisfies TextCatalog
