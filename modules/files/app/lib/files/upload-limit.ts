/**
 * The largest request body the app container takes, with BODY_SIZE_LIMIT (docker-compose.app.yml, 100M): the two
 * numbers move together. It caps one request, not a file.
 */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024

/**
 * A file up to this size goes up as one PUT, a larger one in parts of this size. Small enough that one part gets
 * through the request time limits of the proxy and the app (600 s) on a slow line.
 */
export const PART_BYTES = 10 * 1024 * 1024

/** The most parts Nextcloud numbers in one upload. */
export const MAX_PARTS = 10_000

/** The part size for a file: PART_BYTES, larger only where that would need more than MAX_PARTS parts. */
export function partBytesFor(fileBytes: number): number {
  return Math.max(PART_BYTES, Math.ceil(fileBytes / MAX_PARTS))
}

/** Nextcloud takes no file date of the first day of 1970 or before, and refuses the upload that names one. */
const FIRST_DAY_SECONDS = 24 * 60 * 60
/** How far the clock of a device may run ahead of the server's. */
const CLOCK_AHEAD_SECONDS = 5 * 60

/** The date an upload names for its file, in whole seconds; undefined where it is not a usable one, and the file
 *  then has the date of the upload. Never a reason to refuse an upload. */
export function uploadMtime(named: string | null): number | undefined {
  if (named === null || !/^\d+$/.test(named)) return undefined
  const seconds = Number(named)
  return seconds > FIRST_DAY_SECONDS && seconds <= Date.now() / 1000 + CLOCK_AHEAD_SECONDS ? seconds : undefined
}

/** The `code` of the 503 that says the storage limit could not be checked, and not that the file service is away. */
export const STORAGE_UNCHECKED = 'storage_unchecked'
