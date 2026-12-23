// What may be logged of an unexpected error: its class and its code (an SQLSTATE or a system code), never its message, which can quote data.
export function errorToken(err: unknown): string {
  const name = err instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,60}$/.test(err.name) ? err.name : 'error'
  const code = (err as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code) ? `${name} ${code}` : name
}
