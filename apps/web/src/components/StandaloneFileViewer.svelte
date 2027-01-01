<script lang="ts">
  import { onMount } from 'svelte'
  import FileViewer from './FileViewer.svelte'
  import type { WorkDirFile } from '../lib/api.ts'
  import { parseStandaloneFileViewerSearch, splitPath } from '../lib/file-view.ts'

  interface StandaloneFileRequest {
    base: string
    entry: WorkDirFile
  }

  let request: StandaloneFileRequest | null = null

  onMount(() => {
    const link = parseStandaloneFileViewerSearch(location.search)
    if (link === null) return
    request = {
      base: link.base,
      entry: {
        path: link.path,
        name: splitPath(link.path).name,
        kind: 'file',
        sizeBytes: 0,
        modifiedAt: 0,
        hasChildren: false,
        managed: false,
      },
    }
  })

  function close(): void {
    request = null
    const url = new URL(location.href)
    url.searchParams.delete('fileBase')
    url.searchParams.delete('filePath')
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`)
  }
</script>

{#if request !== null}
  <FileViewer base={request.base.startsWith('/api/') ? request.base : ''} entry={request.entry} onclose={close}></FileViewer>
{/if}
