<script lang="ts">
  import type { ScheduleView, TriggerCandidate } from '../lib/api.ts'
  import { adoptCandidate } from '../lib/adopt.ts'
  import { revealPath } from '../lib/file-actions.ts'
  import { t } from '../lib/i18n.ts'
  import { triggerSourceDefinition } from '../lib/trigger-source-definitions.ts'
  import { showToast } from '../lib/view.ts'
  import CandidateCard from './CandidateCard.svelte'

  export let conversationId = ''
  export let candidates: TriggerCandidate[] = []
  export let onadopted: (schedule: ScheduleView) => void = () => {}

  let busyDir = ''
  let errorByDir: Record<string, string> = {}

  async function reveal(absDir: string): Promise<void> {
    try {
      await revealPath(absDir)
    } catch (err) {
      showToast(
        $t('chat.wfOpenDirFailed', { error: err instanceof Error ? err.message : String(err) }),
      )
    }
  }

  async function adopt(candidate: TriggerCandidate): Promise<void> {
    if (busyDir !== '') return
    busyDir = candidate.dir
    errorByDir = { ...errorByDir, [candidate.dir]: '' }
    const out = await adoptCandidate<{ schedule: ScheduleView }>({
      conversationId,
      endpoint: 'trigger-adopt',
      dir: candidate.dir,
    })
    busyDir = ''
    if (!out.ok) {
      errorByDir = { ...errorByDir, [candidate.dir]: out.message }
      return
    }
    showToast($t('chat.trAdopted', { name: out.body.schedule.name }))
    onadopted(out.body.schedule)
  }

  function sourceLabel(candidate: TriggerCandidate): string {
    return candidate.sourceKind === null
      ? $t('chat.trSourceMissing')
      : $t(triggerSourceDefinition(candidate.sourceKind).labelKey)
  }

  function behaviorLabel(candidate: TriggerCandidate): string {
    return $t(
      candidate.resumeMode === 'resume'
        ? 'schedules.groupBehaviorResume'
        : 'schedules.groupBehaviorFresh',
    )
  }

  function workDirLabel(candidate: TriggerCandidate): string {
    if (candidate.workDirMode === 'fixed') return $t('schedules.workDirModeFixed')
    if (candidate.workDirMode === 'trigger-directory') {
      return $t('schedules.workDirModeTriggerDirectory')
    }
    return $t('schedules.workDirModeAuto')
  }
</script>

{#if candidates.length > 0}
  <div class="cand-cards" data-trigger-candidates>
    {#each candidates as candidate (candidate.dir)}
      <CandidateCard
        kind="trigger"
        dir={candidate.dir}
        readyTitle={$t('chat.trReadyTitle', { name: candidate.name })}
        blockedTitle={$t('chat.trBlockedTitle', { name: candidate.name })}
        meta={$t('chat.trMeta', {
          source: sourceLabel(candidate),
          executor: candidate.executorName || candidate.executorId || $t('chat.trExecutorMissing'),
          behavior: behaviorLabel(candidate),
          workDir: workDirLabel(candidate),
        })}
        summary={candidate.summary}
        problems={candidate.problems}
        busy={busyDir === candidate.dir}
        error={errorByDir[candidate.dir] ?? ''}
        openDirLabel={$t('chat.wfOpenDir')}
        adoptLabel={$t('chat.trAdopt')}
        onopen={() => void reveal(candidate.absDir)}
        onadopt={() => void adopt(candidate)}
      />
    {/each}
  </div>
{/if}
