import type { ScheduleView } from './api.ts'

export type WebhookScriptLanguage = 'shell' | 'node' | 'python'

export interface WebhookScriptExample {
  language: WebhookScriptLanguage
  fileName: string
  code: string
}

export interface WebhookGuideModel {
  endpoint: string
  eventType: string
  deliveryId: string
  sampleBody: string
  eventHeader: string
  deliveryHeader: string
  signatureHeader: string
  secretEnv: string | null
  scripts: Record<WebhookScriptLanguage, WebhookScriptExample>
}

interface ScriptContext {
  endpoint: string
  eventType: string
  deliveryId: string
  body: string
  eventHeader: string
  deliveryHeader: string
  signatureHeader: string
  secretEnv: string | null
}

const DEFAULT_EVENT_TYPE = 'example.event'
const DEFAULT_DELIVERY_ID = 'delivery-001'
const TEMPLATE_PATTERN = /\{\{\s*([^{}]+?)\s*\}\}/g
const BUILTIN_TEMPLATE_ROOTS = new Set([
  'name',
  'sub',
  'time',
  'date',
  'weekday',
  'eventId',
  'eventType',
  'correlationKey',
  'event',
])
const UNSAFE_PAYLOAD_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function stringLiteral(value: string): string {
  return JSON.stringify(value)
}

function shellLiteral(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

function webhookEndpoint(origin: string, webhookUrl: string): string {
  return new URL(webhookUrl, origin).toString()
}

function payloadPath(expression: string): string[] | null {
  const parts = expression
    .trim()
    .split('.')
    .map((part) => part.trim())
  if (parts.length === 0 || parts.some((part) => part === '')) return null
  if (parts.some((part) => !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(part))) return null
  if (parts.some((part) => UNSAFE_PAYLOAD_KEYS.has(part))) return null

  if (parts[0] === 'body' || parts[0] === 'payload') parts.shift()
  else if (BUILTIN_TEMPLATE_ROOTS.has(parts[0] ?? '')) return null

  return parts.length === 0 ? null : parts
}

function setSamplePath(target: Record<string, unknown>, parts: string[]): void {
  let cursor = target
  for (const [index, key] of parts.entries()) {
    if (index === parts.length - 1) {
      if (!Object.hasOwn(cursor, key)) cursor[key] = 'example'
      return
    }
    const current = cursor[key]
    if (isRecord(current)) {
      cursor = current
    } else {
      const next: Record<string, unknown> = {}
      cursor[key] = next
      cursor = next
    }
  }
}

function samplePayload(trigger: ScheduleView): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    type: DEFAULT_EVENT_TYPE,
    id: DEFAULT_DELIVERY_ID,
    summary: 'Replace with your event payload',
  }
  const templates = [trigger.titleTemplate, trigger.taskText, trigger.continueTaskText]
  const paths = new Set<string>()

  for (const template of templates) {
    if (!template) continue
    for (const match of template.matchAll(TEMPLATE_PATTERN)) {
      const parts = payloadPath(match[1] ?? '')
      if (parts) paths.add(parts.join('.'))
    }
  }

  for (const rawPath of [...paths].sort()) {
    setSamplePath(payload, rawPath.split('.'))
  }
  return payload
}

function buildShellScript(context: ScriptContext): string {
  const lines = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    `endpoint=${shellLiteral(context.endpoint)}`,
    `event_header=${shellLiteral(context.eventHeader)}`,
    `delivery_header=${shellLiteral(context.deliveryHeader)}`,
    `event_type=${shellLiteral(context.eventType)}`,
    `delivery_id=${shellLiteral(context.deliveryId)}`,
    `body=${shellLiteral(context.body)}`,
    '',
    'body_file="$(mktemp)"',
    'trap \'rm -f "$body_file"\' EXIT',
    'printf \'%s\' "$body" > "$body_file"',
    '',
    'args=(',
    '  --silent',
    '  --show-error',
    '  --request POST',
    '  --header "Content-Type: application/json"',
    '  --header "$event_header: $event_type"',
    '  --header "$delivery_header: $delivery_id"',
    ')',
    '',
  ]

  if (context.secretEnv !== null) {
    lines.push(
      `secret_env=${shellLiteral(context.secretEnv)}`,
      'secret="${!secret_env:-}"',
      'if [[ -z "$secret" ]]; then',
      '  printf \'Set environment variable %s before running this script.\\n\' "$secret_env" >&2',
      '  exit 1',
      'fi',
      `signature_header=${shellLiteral(context.signatureHeader)}`,
      'signature="$(openssl dgst -sha256 -hmac "$secret" -hex < "$body_file")"',
      'signature="${signature#* }"',
      'args+=(--header "$signature_header: sha256=$signature")',
      '',
    )
  }

  lines.push(
    'curl "${args[@]}" "$endpoint" --data-binary @"$body_file" --write-out \'\\nHTTP %{http_code}\\n\'',
  )
  return `${lines.join('\n')}\n`
}

function buildNodeScript(context: ScriptContext): string {
  const lines: string[] = []
  if (context.secretEnv !== null) lines.push("import { createHmac } from 'node:crypto';", '')

  lines.push(
    `const endpoint = ${stringLiteral(context.endpoint)};`,
    `const eventHeader = ${stringLiteral(context.eventHeader)};`,
    `const deliveryHeader = ${stringLiteral(context.deliveryHeader)};`,
  )
  if (context.secretEnv !== null) {
    lines.push(`const signatureHeader = ${stringLiteral(context.signatureHeader)};`)
  }
  lines.push(
    `const eventType = ${stringLiteral(context.eventType)};`,
    `const deliveryId = ${stringLiteral(context.deliveryId)};`,
    `const body = ${stringLiteral(context.body)};`,
    '',
    'const headers = { "Content-Type": "application/json" };',
    'headers[eventHeader] = eventType;',
    'headers[deliveryHeader] = deliveryId;',
  )

  if (context.secretEnv !== null) {
    lines.push(
      '',
      `const secretEnv = ${stringLiteral(context.secretEnv)};`,
      'const secret = process.env[secretEnv];',
      'if (!secret) {',
      '  console.error(`Set environment variable ${secretEnv} before running this script.`);',
      '  process.exit(1);',
      '}',
      'headers[signatureHeader] = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;',
    )
  }

  lines.push(
    '',
    'const response = await fetch(endpoint, { method: "POST", headers, body });',
    'const text = await response.text();',
    'console.log(`${response.status} ${text}`);',
    'if (!response.ok) process.exitCode = 1;',
  )
  return `${lines.join('\n')}\n`
}

function buildPythonScript(context: ScriptContext): string {
  const lines = ['#!/usr/bin/env python3', '']
  if (context.secretEnv !== null) lines.push('import hashlib', 'import hmac', 'import os', 'import sys')
  lines.push(
    'import urllib.error',
    'import urllib.request',
    '',
    `endpoint = ${stringLiteral(context.endpoint)}`,
    `event_header = ${stringLiteral(context.eventHeader)}`,
    `delivery_header = ${stringLiteral(context.deliveryHeader)}`,
  )
  if (context.secretEnv !== null) {
    lines.push(`signature_header = ${stringLiteral(context.signatureHeader)}`)
  }
  lines.push(
    `event_type = ${stringLiteral(context.eventType)}`,
    `delivery_id = ${stringLiteral(context.deliveryId)}`,
    `body = ${stringLiteral(context.body)}.encode("utf-8")`,
    '',
    'headers = {',
    '    "Content-Type": "application/json",',
    '    event_header: event_type,',
    '    delivery_header: delivery_id,',
    '}',
  )

  if (context.secretEnv !== null) {
    lines.push(
      '',
      `secret_env = ${stringLiteral(context.secretEnv)}`,
      'secret = os.environ.get(secret_env)',
      'if not secret:',
      '    print(f"Set environment variable {secret_env} before running this script.", file=sys.stderr)',
      '    raise SystemExit(1)',
      'headers[signature_header] = "sha256=" + hmac.new(',
      '    secret.encode("utf-8"), body, hashlib.sha256',
      ').hexdigest()',
    )
  }

  lines.push(
    '',
    'request = urllib.request.Request(',
    '    endpoint,',
    '    data=body,',
    '    headers=headers,',
    '    method="POST",',
    ')',
    'try:',
    '    with urllib.request.urlopen(request) as response:',
    '        print(response.status, response.read().decode("utf-8", errors="replace"))',
    'except urllib.error.HTTPError as error:',
    '    print(error.code, error.read().decode("utf-8", errors="replace"))',
    '    raise SystemExit(1)',
  )
  return `${lines.join('\n')}\n`
}

export function buildWebhookGuideModel(
  origin: string,
  trigger: ScheduleView,
): WebhookGuideModel | null {
  if (trigger.source.kind !== 'webhook' || trigger.webhookUrl === null) return null

  const source = trigger.source
  const endpoint = webhookEndpoint(origin, trigger.webhookUrl)
  const eventHeader = source.eventHeader.trim() || 'x-event-type'
  const deliveryHeader = source.deliveryHeader.trim() || 'x-delivery-id'
  const signatureHeader = source.signatureHeader.trim() || 'x-hub-signature-256'
  const body = JSON.stringify(samplePayload(trigger), null, 2)
  const context: ScriptContext = {
    endpoint,
    eventType: DEFAULT_EVENT_TYPE,
    deliveryId: DEFAULT_DELIVERY_ID,
    body,
    eventHeader,
    deliveryHeader,
    signatureHeader,
    secretEnv: source.secretEnv,
  }
  const suffix = trigger.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8) || 'trigger'

  return {
    endpoint,
    eventType: context.eventType,
    deliveryId: context.deliveryId,
    sampleBody: body,
    eventHeader,
    deliveryHeader,
    signatureHeader,
    secretEnv: source.secretEnv,
    scripts: {
      shell: {
        language: 'shell',
        fileName: `webhook-${suffix}.sh`,
        code: buildShellScript(context),
      },
      node: {
        language: 'node',
        fileName: `webhook-${suffix}.mjs`,
        code: buildNodeScript(context),
      },
      python: {
        language: 'python',
        fileName: `webhook-${suffix}.py`,
        code: buildPythonScript(context),
      },
    },
  }
}
