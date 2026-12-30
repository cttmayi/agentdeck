import { get, readonly, writable } from 'svelte/store'
import type { WebTextId } from '@agentdeck/i18n'
import type { Agent } from './api.ts'

export type PlatformDesignTarget = 'skill' | 'agent' | 'workflow' | 'trigger'

const PLATFORM_DESIGN_COPY = {
  skill: {
    nounKey: 'chat.platformManager.targetSkill',
    placeholderKey: 'chat.platformManager.placeholderSkill',
  },
  agent: {
    nounKey: 'chat.platformManager.targetAgent',
    placeholderKey: 'chat.platformManager.placeholderAgent',
  },
  workflow: {
    nounKey: 'chat.platformManager.targetWorkflow',
    placeholderKey: 'chat.platformManager.placeholderWorkflow',
  },
  trigger: {
    nounKey: 'chat.platformManager.targetTrigger',
    placeholderKey: 'chat.platformManager.placeholderTrigger',
  },
} as const satisfies Record<
  PlatformDesignTarget,
  { nounKey: WebTextId; placeholderKey: WebTextId }
>

export interface PlatformManagerDraftIntent {
  target: PlatformDesignTarget | null
  workDir?: string
  ephemeral?: boolean
}

const draftIntent = writable<PlatformManagerDraftIntent | null>(null)

export const platformManagerDraftIntent = readonly(draftIntent)

export function setPlatformManagerDraftIntent(
  target: PlatformDesignTarget | null = null,
  options: { workDir?: string; ephemeral?: boolean } = {},
): void {
  draftIntent.set({
    target,
    ...(options.workDir === undefined ? {} : { workDir: options.workDir }),
    ...(options.ephemeral === true ? { ephemeral: true } : {}),
  })
}

export function hasPlatformManagerDraftIntent(): boolean {
  return get(draftIntent) !== null
}

export function takePlatformManagerDraftIntent(): PlatformManagerDraftIntent | null {
  const intent = get(draftIntent)
  draftIntent.set(null)
  return intent
}

export function resetPlatformManagerDraftIntent(): void {
  draftIntent.set(null)
}

export function isPlatformManagerAgent(
  agent: Pick<Agent, 'slot' | 'builtinKind'>,
): boolean {
  if (agent.slot !== undefined) return agent.slot === 'platform-manager'
  return agent.builtinKind === 'platform-manager'
}

export function platformManagerAgentId(agents: readonly Agent[]): string | null {
  return agents.find(isPlatformManagerAgent)?.id ?? null
}

export function platformDesignTargetLabelKey(target: PlatformDesignTarget): WebTextId {
  return PLATFORM_DESIGN_COPY[target].nounKey
}

export function platformManagerPlaceholderKey(
  target: PlatformDesignTarget | null,
): WebTextId {
  return target === null
    ? 'chat.platformManager.placeholderAny'
    : PLATFORM_DESIGN_COPY[target].placeholderKey
}
