/**
 * Error text that is safe to log for form code: the message only.
 *
 * Responses hold personal data, so form logs carry ids and messages,
 * never answers or files. A raw database error object is the trap:
 * Postgres puts "Failing row contains (…)" with every value of the row
 * in `details`, so only `message` is kept, and a message that quotes the
 * row anyway is cut there.
 */
export function logText(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : err && typeof err === 'object' && typeof (err as { message?: unknown }).message === 'string'
        ? (err as { message: string }).message
        : typeof err === 'string'
          ? err
          : 'unknown error'
  const cut = raw.search(/failing row contains/i)
  return (cut >= 0 ? raw.slice(0, cut).trim() : raw).slice(0, 500)
}
