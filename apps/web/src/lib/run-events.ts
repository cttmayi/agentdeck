export function openRunEventStream(runId: string, since: number): EventSource {
  return new EventSource(`/api/runs/${encodeURIComponent(runId)}/events?since=${since}`)
}
