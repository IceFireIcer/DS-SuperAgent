export function mainSourceText(prompt: string): string | undefined {
  try {
    const source = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1))
    if (typeof source?.sourceEventId === 'string' && typeof source.text === 'string') return source.text
  } catch { /* An incomplete envelope carries no displayable source message. */ }
  return undefined
}
