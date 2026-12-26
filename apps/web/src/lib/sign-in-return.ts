import { get, writable } from 'svelte/store'

export type SignInReturn = 'install-remote'

const intent = writable<SignInReturn | null>(null)

export function setSignInReturn(next: SignInReturn): void {
  intent.set(next)
}

export function peekSignInReturn(): SignInReturn | null {
  return get(intent)
}

export function takeSignInReturn(): SignInReturn | null {
  const current = get(intent)
  intent.set(null)
  return current
}

export function clearSignInReturn(): void {
  intent.set(null)
}
