<script lang="ts">
  import type { WebTextId } from '@agentdeck/i18n'
  import { t } from '../lib/i18n.ts'
  import { identity } from '../lib/stores.ts'
  import { showToast } from '../lib/view.ts'
  import { setFileOpenPolicy } from '../lib/workspace.ts'
  import {
    FILE_OPEN_MAX_BYTES,
    cloneFileOpenPolicy,
    defaultFileOpenPolicy,
    normalizeFileOpenPolicy,
    type FileOpenLargeFileMode,
    type FileOpenGroup,
    type FileOpenPolicy,
  } from '../lib/file-open-policy.ts'

  interface GroupSpec {
    key: FileOpenGroup
    icon: string
    nameId: WebTextId
    extId: WebTextId
    unit: 'MB' | 'GB'
    factor: number
    step: number
    min: number
    max: number
    supportsLargeFileMode: boolean
  }

  const MB = 1024 * 1024
  const GB = 1024 * 1024 * 1024

  const GROUPS: readonly GroupSpec[] = [
    { key: 'text', icon: '{ }', nameId: 'settings.fileOpenText', extId: 'settings.fileOpenTextExt', unit: 'MB', factor: MB, step: 1, min: 1, max: FILE_OPEN_MAX_BYTES / MB, supportsLargeFileMode: true },
    { key: 'document', icon: 'Md', nameId: 'settings.fileOpenDocument', extId: 'settings.fileOpenDocumentExt', unit: 'MB', factor: MB, step: 1, min: 1, max: FILE_OPEN_MAX_BYTES / MB, supportsLargeFileMode: true },
    { key: 'imagePdf', icon: 'Im', nameId: 'settings.fileOpenImagePdf', extId: 'settings.fileOpenImagePdfExt', unit: 'MB', factor: MB, step: 1, min: 1, max: FILE_OPEN_MAX_BYTES / MB, supportsLargeFileMode: false },
    { key: 'media', icon: '▶', nameId: 'settings.fileOpenMedia', extId: 'settings.fileOpenMediaExt', unit: 'GB', factor: GB, step: 0.1, min: 0.1, max: FILE_OPEN_MAX_BYTES / GB, supportsLargeFileMode: false },
    { key: 'binary', icon: '01', nameId: 'settings.fileOpenBinary', extId: 'settings.fileOpenBinaryExt', unit: 'MB', factor: MB, step: 1, min: 1, max: FILE_OPEN_MAX_BYTES / MB, supportsLargeFileMode: false },
  ]

  interface RowDraft {
    key: FileOpenGroup
    useViewer: boolean
    limit: number
    largeFileMode: FileOpenLargeFileMode
  }

  let rows: RowDraft[] = rowsFromPolicy(defaultFileOpenPolicy())
  let savedJson = policyJson(defaultFileOpenPolicy())
  let initialized = false
  let busy = false
  let error = ''

  function rowsFromPolicy(policy: FileOpenPolicy): RowDraft[] {
    return GROUPS.map((group) => ({
      key: group.key,
      useViewer: policy[group.key].useViewer,
      limit: Number((policy[group.key].maxBytes / group.factor).toFixed(3)),
      largeFileMode: policy[group.key].largeFileMode,
    }))
  }

  function policyFromRows(): FileOpenPolicy | null {
    const policy = defaultFileOpenPolicy()
    for (const row of rows) {
      const group = GROUPS.find((item) => item.key === row.key)
      if (group === undefined) return null
      const maxBytes = Math.round(row.limit * group.factor)
      if (!Number.isFinite(row.limit) || maxBytes < 1 || maxBytes > FILE_OPEN_MAX_BYTES) return null
      policy[row.key] = {
        useViewer: row.useViewer,
        maxBytes,
        largeFileMode: row.largeFileMode,
      }
    }
    return policy
  }

  function policyJson(policy: FileOpenPolicy): string {
    return JSON.stringify(policy)
  }

  $: incoming = $identity?.fileOpenPolicy
  $: if (incoming !== undefined && !initialized) {
    const policy = normalizeFileOpenPolicy(incoming)
    rows = rowsFromPolicy(policy)
    savedJson = policyJson(policy)
    initialized = true
  }
  $: draftPolicy = policyFromRows()
  $: dirty = initialized && (draftPolicy === null || policyJson(draftPolicy) !== savedJson)

  async function persist(policy: FileOpenPolicy, successId: WebTextId): Promise<void> {
    if (busy) return
    busy = true
    error = ''
    try {
      const result = await setFileOpenPolicy(policy)
      if (!result.ok) {
        error = result.error
        showToast(result.error)
        return
      }
      const saved = normalizeFileOpenPolicy(result.value)
      rows = rowsFromPolicy(saved)
      savedJson = policyJson(saved)
      showToast($t(successId))
      if (result.warning !== null && result.warning !== '') showToast(result.warning)
    } finally {
      busy = false
    }
  }

  async function save(): Promise<void> {
    const policy = policyFromRows()
    if (policy === null) {
      showToast($t('settings.fileOpenInvalid'))
      return
    }
    await persist(policy, 'settings.fileOpenSaved')
  }

  async function resetDefaults(): Promise<void> {
    const policy = defaultFileOpenPolicy()
    rows = rowsFromPolicy(policy)
    await persist(cloneFileOpenPolicy(policy), 'settings.fileOpenResetDone')
  }
</script>

{#if initialized}
  <div class="table-wrap">
    <table class="table--tight file-open-table">
      <thead>
        <tr>
          <th>{$t('settings.fileOpenType')}</th>
          <th>{$t('settings.fileOpenViewer')}</th>
          <th>{$t('settings.fileOpenLimit')}</th>
          <th>{$t('settings.fileOpenLargeFile')}</th>
          <th>{$t('settings.fileOpenFallback')}</th>
        </tr>
      </thead>
      <tbody>
        {#each GROUPS as group (group.key)}
          {@const row = rows.find((item) => item.key === group.key)}
          {#if row}
            <tr data-file-open-row={group.key}>
              <td>
                <div class="type-cell">
                  <span class="type-icon mono">{group.icon}</span>
                  <span>
                    <span class="type-name">{$t(group.nameId)}</span>
                    <span class="type-ext mono">{$t(group.extId)}</span>
                  </span>
                </div>
              </td>
              <td>
                <input
                  type="checkbox"
                  checked={row.useViewer}
                  disabled={busy}
                  aria-label={$t('settings.fileOpenUseFor', { name: $t(group.nameId) })}
                  onchange={(event) => {
                    row.useViewer = (event.currentTarget as HTMLInputElement).checked
                    rows = rows
                  }}
                />
              </td>
              <td>
                <span class="limit-field">
                  <input
                    type="number"
                    value={row.limit}
                    min={group.min}
                    max={group.max}
                    step={group.step}
                    disabled={busy || !row.useViewer}
                    aria-label={$t('settings.fileOpenLimitFor', { name: $t(group.nameId) })}
                    oninput={(event) => {
                      row.limit = (event.currentTarget as HTMLInputElement).valueAsNumber
                      rows = rows
                    }}
                  />
                  <span class="faint fs-xs">{group.unit}</span>
                </span>
              </td>
              <td>
                {#if group.supportsLargeFileMode}
                  <select
                    value={row.largeFileMode}
                    disabled={busy || !row.useViewer}
                    aria-label={$t('settings.fileOpenLargeFor', { name: $t(group.nameId) })}
                    data-file-open-large={group.key}
                    onchange={(event) => {
                      row.largeFileMode = (event.currentTarget as HTMLSelectElement).value as FileOpenLargeFileMode
                      rows = rows
                    }}
                  >
                    <option value="default-app">{$t('settings.fileOpenLargeDefault')}</option>
                    <option value="viewer-readonly">{$t('settings.fileOpenLargeViewer')}</option>
                  </select>
                {:else}
                  <span class="faint">—</span>
                {/if}
              </td>
              <td class="fallback">
                {$t(group.key === 'binary' ? 'settings.fileOpenFallbackReveal' : 'settings.fileOpenFallbackDefault')}
              </td>
            </tr>
          {/if}
        {/each}
        <tr data-file-open-office>
          <td>
            <div class="type-cell">
              <span class="type-icon mono">Of</span>
              <span>
                <span class="type-name">{$t('settings.fileOpenOffice')}</span>
                <span class="type-ext mono">{$t('settings.fileOpenOfficeExt')}</span>
              </span>
            </div>
          </td>
          <td><span class="faint">—</span></td>
          <td><span class="faint">—</span></td>
          <td><span class="faint">—</span></td>
          <td class="fallback external">{$t('settings.fileOpenAlwaysDefault')}</td>
        </tr>
        <tr data-file-open-executable>
          <td>
            <div class="type-cell">
              <span class="type-icon mono">Ex</span>
              <span>
                <span class="type-name">{$t('settings.fileOpenExecutable')}</span>
                <span class="type-ext mono">{$t('settings.fileOpenExecutableExt')}</span>
              </span>
            </div>
          </td>
          <td><span class="faint">—</span></td>
          <td><span class="faint">—</span></td>
          <td><span class="faint">—</span></td>
          <td class="fallback">{$t('settings.fileOpenRevealOnly')}</td>
        </tr>
      </tbody>
    </table>
  </div>

  <div class="field-row policy-actions">
    <button type="button" class="btn btn--secondary btn--sm" disabled={busy} onclick={() => void resetDefaults()}>
      {$t('settings.fileOpenReset')}
    </button>
    <button type="button" class="btn btn--primary btn--sm" disabled={busy || !dirty} onclick={() => void save()}>
      {busy ? $t('settings.fileOpenSaving') : $t('settings.fileOpenSave')}
    </button>
  </div>
  {#if error !== ''}<p class="hint bad" data-file-open-error>{error}</p>{/if}
  <p class="hint">{$t('settings.fileOpenLargeNote')}</p>
  <p class="hint">{$t('settings.fileOpenUnknownNote')}</p>
  <p class="hint">{$t('settings.fileOpenSafetyNote')}</p>
{/if}

<style>
  .file-open-table td {
    vertical-align: middle;
  }

  .type-cell {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    min-width: 0;
  }

  .type-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 2rem;
    height: 2rem;
    flex: 0 0 auto;
    border: 1px solid var(--line);
    border-radius: var(--radius);
    color: var(--text-dim);
    background: var(--surface-2);
    font-size: var(--fs-2xs);
  }

  .type-name,
  .type-ext {
    display: block;
  }

  .type-name {
    font-weight: 600;
  }

  .type-ext {
    margin-top: 1px;
    color: var(--text-faint);
    font-size: var(--fs-xs);
  }

  .limit-field {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-2);
  }

  .limit-field input {
    width: 5.5rem;
    text-align: right;
  }

  .fallback {
    color: var(--text-dim);
    font-size: var(--fs-sm);
  }

  .fallback.external {
    color: var(--text);
    font-weight: 600;
  }

  .policy-actions {
    justify-content: flex-end;
    margin-top: var(--sp-3);
  }
</style>
