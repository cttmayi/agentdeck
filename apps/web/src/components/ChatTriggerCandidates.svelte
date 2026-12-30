<script lang="ts">
  import type { TriggerCandidate } from '../lib/api.ts'
  import { adoptCandidate } from '../lib/adopt.ts'
  import { revealPath } from '../lib/file-actions.ts'
  import { t } from '../lib/i18n.ts'
  import { showToast } from '../lib/view.ts'
  import CandidateCard from './CandidateCard.svelte'

  export let conversationId = ''
  export let candidates: TriggerCandidate[] = []
  export let onadopted: (service: { id: string }) => void = () => {}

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
    const out = await adoptCandidate<{ service: { id: string; manifest: { name: string } }; updated?: boolean }>({
      conversationId,
      endpoint: 'trigger-adopt',
      dir: candidate.dir,
    })
    busyDir = ''
    if (!out.ok) {
      errorByDir = { ...errorByDir, [candidate.dir]: out.message }
      return
    }
    showToast($t(out.body.updated === true ? 'chat.trUpdated' : 'chat.trAdopted', {
      name: out.body.service.manifest.name,
    }))
    onadopted(out.body.service)
  }

  function permissionLabel(candidate: TriggerCandidate): string {
    const permissions = candidate.permissions
    if (permissions === null) return $t('chat.trPermissionsNone')
    const parts: string[] = []
    if (permissions.network.length > 0) {
      parts.push($t('chat.trPermissionNetwork', { items: permissions.network.join(', ') }))
    }
    if (permissions.secrets.length > 0) {
      parts.push($t('chat.trPermissionSecrets', { items: permissions.secrets.join(', ') }))
    }
    parts.push($t('chat.trPermissionFilesystem'))
    return parts.join(' · ')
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
          version: candidate.version,
          agents: candidate.agentFieldCount,
          fields: candidate.configFieldCount,
          runtime: candidate.runtime === 'python' ? 'Python' : 'Node.js',
        }) + (candidate.dependencyFile === null
          ? ''
          : $t('chat.trMetaDependency', { file: candidate.dependencyFile }))}
        summary={`${candidate.summary} · ${$t('chat.trPermissions', { permissions: permissionLabel(candidate) })}`}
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
