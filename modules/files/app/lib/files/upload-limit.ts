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

/** The `code` of the 503 that says the storage limit could not be checked, and not that the file service is away. */
export const STORAGE_UNCHECKED = 'storage_unchecked'
