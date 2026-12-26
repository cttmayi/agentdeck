import fs from 'node:fs'

const outputPath = process.argv[2]
if (!outputPath) process.exit(0)

let output
try {
  output = fs.readFileSync(outputPath, 'utf8')
} catch {
  process.exit(0)
}

const lines = output.replace(/\r/g, '').split('\n')
const failingTestsMarker = lines.findLastIndex((line) => line.trim() === '✖ failing tests:')
const failureLines = failingTestsMarker >= 0 ? lines.slice(failingTestsMarker + 1) : lines

function escapeCommand(value) {
  return value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
}

function emit(message) {
  const clipped = message.trim().slice(0, 900)
  if (clipped !== '') console.log(`::error title=pnpm check failed::${escapeCommand(clipped)}`)
}

const starts = []
for (const [index, line] of failureLines.entries()) {
  if (line.startsWith('test at ') || line.startsWith('✖ ')) starts.push(index)
}

const uniqueStarts = [...new Set(starts)].sort((left, right) => left - right)
if (uniqueStarts.length > 0) {
  for (let index = 0; index < uniqueStarts.length; index += 1) {
    const block = failureLines
      .slice(uniqueStarts[index], uniqueStarts[index + 1])
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('at Test.') && !line.startsWith('at node:internal'))
    if (block.some((line) => line.startsWith('✖ '))) emit(block.join('\n'))
  }
} else {
  const relevant = lines.filter((line) => /failed|failure|error|等待超时|AssertionError|✖/i.test(line))
  emit(relevant.slice(-12).join('\n'))
}
