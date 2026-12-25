import { describe, it, expect } from 'vitest'
import { MAX_PARTS, MAX_UPLOAD_BYTES, PART_BYTES, partBytesFor } from './upload-limit'

describe('upload limits', () => {
  it('one request is at most 100 MiB: the same number as BODY_SIZE_LIMIT=100M of the app container', () => {
    expect(MAX_UPLOAD_BYTES).toBe(100 * 1024 * 1024)
  })
  it('a part is well below one request', () => {
    expect(PART_BYTES).toBeLessThanOrEqual(MAX_UPLOAD_BYTES / 10)
  })
  it('a very large file gets larger parts, never more than Nextcloud numbers', () => {
    expect(partBytesFor(1)).toBe(PART_BYTES)
    const huge = 200 * 1024 ** 3
    expect(Math.ceil(huge / partBytesFor(huge))).toBeLessThanOrEqual(MAX_PARTS)
    expect(partBytesFor(huge)).toBeLessThan(MAX_UPLOAD_BYTES)
  })
})
