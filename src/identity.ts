// IDs can be 64-bit integer literals. Preserve their decimal representation before
// parsing with runtimes that don't implement JSON.parse's context.source.
const idLiteral = /("(?:\\.|[^"\\])*")(\s*:\s*)(\d{16,})(?=\s*[,}])|"(?:\\.|[^"\\])*"/g

export function parseResponse(text: string) {
  const safe = text.replace(idLiteral, (segment, key, separator, digits) =>
    key && /^"(?:id|UserID|UserId|userId|user_id|uid|UID)"$/.test(key)
      ? key + separator + '"' + digits + '"'
      : segment
  )
  return JSON.parse(safe)
}

export function accountId(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : ''
}
