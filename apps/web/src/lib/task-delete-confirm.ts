import type { TextParams, WebTextId } from '@agentdeck/i18n'
import { workDirSentence, type DeletePreview } from './delete-preview.ts'

/**
 * **删任务的确认框该说什么**（D383）。
 *
 * 使用者的原话：
 * > 「我要删除任务 01M8JDEJPD7652MVC39E9KJM53，提示『…平台分配的工作目录
 * > （~/agentdeck-workspace/issue-<任务 id>/）里…』，有问题吧，这个目录是其他任务复用的哟」
 *
 * 查实：那条任务唯一一条 run 的 `workDir` 是 `issue-01M7B0CA…`——**另一个任务的自动目录**，
 * 而那间屋还被另外 7 条 run（任务 13–18）用着。写死的那句文案有两个错：
 *   ① 它按"名字 = 这条任务自己的目录"去描述，而实际目录压根不是它自己的；
 *   ② 它不提"被别人用着"这件事，而那种情况下平台的正确行为是**什么都不动**。
 *
 * 所以与删对话同一套做法（D375）：先问 `GET /api/issues/:id/delete-preview`，
 * 再按真实结果说话——工作目录那一句由 `workDirSentence` 生成（两侧共用一份）。
 *
 * ⚠️ 拿不到预告时退化成不承诺的那句，**不猜**。
 */
type Translate = (key: WebTextId, params?: TextParams) => string

export function taskDeleteConfirmMessage(t: Translate, preview: DeletePreview | null): string {
  return `${t('tasks.deleteConfirm')} ${workDirSentence(t, preview)}`
}
