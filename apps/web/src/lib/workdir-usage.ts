import type { TextParams, WebTextId } from '@agentdeck/i18n'

/**
 * **"这个目录已经是谁的工作目录"**（D381）。
 *
 * 使用者的原话（2026-11-29）：
 * > 「我先删除 A，再删除 B 的时候，提示『工作目录 … 是你自己指定的，不会被删』，
 * > 不合理，这是 A 自动生成的，应该要删除」
 *
 * 而他会填成那样，是因为**填的时候界面一个字都没说**：新建对话时把 A 的目录填给 B，
 * 两句提示（"留空 = 平台自动分配" / "填了 = 接进你的仓库"）都不提"这个目录已经有人在用"。
 * 于是两个对话共用一间屋，直到删其中一个才暴露。
 *
 * 这里只做一件事：把 `/api/workdirs/usage` 的返回变成**给人看的一句话**。
 * ⚠️ 只是**提示**，不拦：共用目录有时是有意的（同一份仓库里两个对话接着干）。
 */
export interface WorkDirUser {
  kind: 'conversation' | 'issue'
  id: string
  title: string
}

type Translate = (key: WebTextId, params?: TextParams) => string

/** 一句话（每个使用者一行）；空标题退化成"未命名"，不显示一个空引号。 */
export function workDirUsageNote(t: Translate, user: WorkDirUser): string {
  const title = user.title.trim() === '' ? t('chat.workDirUsedUntitled') : user.title
  return user.kind === 'conversation'
    ? t('chat.workDirUsedByConversation', { title })
    : t('chat.workDirUsedByIssue', { title })
}
