// The judgement shared by the database suites of the verify record (suites/integration.mjs and
// suites/integration-modules.mjs): a vitest exit code does not say which files ran or whether cases
// were skipped, so these two helpers pin both.
import { readdirSync } from 'node:fs'
import path from 'node:path'

/**
 * The files under the repo-relative folder `dirName` (at any depth) whose name ends in `suffix`, sorted, as
 * repo-relative paths with forward slashes. A folder that cannot be read lists nothing; the judge fails a
 * suite with no file at all.
 */
export function specFilesUnder(root, dirName, suffix) {
  const dir = path.join(root, ...dirName.split('/'))
  try {
    return readdirSync(dir, { recursive: true })
      .map((f) => f.replaceAll('\\', '/'))
      .filter((f) => f.endsWith(suffix))
      .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((f) => `${dirName}/${f}`)
  } catch {
    return []
  }
}

/**
 * A green exit counts only when every spec file on disk was among the files vitest ran, no case skipped,
 * and at least `floor` cases passed.
 *
 * @param {{toolMissing?: unknown, unparseable?: boolean, collected?: number, passed?: number, failed?: number, skipped?: number, collectedFiles?: string[], detail?: string}} part a runVitestJson part
 * @param {{files: string[], where: string, suite: string, floor: number}} expected the spec files on disk, where they were looked for, the suite's name and its floor
 */
export function judgeDbSuite(part, { files, where, suite, floor }) {
  if (part.toolMissing || part.unparseable) return part
  const problems = []
  if (files.length === 0) problems.push(`no spec file found under ${where}; an empty suite is not a pass`)
  const ran = part.collectedFiles ?? []
  for (const f of files) {
    if (!ran.includes(f)) problems.push(`${f} was not among the files vitest reported running (saw: ${ran.join(', ') || '(none)'})`)
  }
  if ((part.skipped ?? 0) > 0) {
    problems.push(`skipped ${part.skipped} case(s); the ${suite} suite allows no skips (a skipped case is a case nobody ran)`)
  }
  // A case that really failed is already in `failed`; a short pass count is only news when nothing failed.
  const realFailures = part.failed ?? 0
  if (realFailures === 0 && (part.passed ?? 0) < floor) {
    problems.push(`only ${part.passed ?? 0} of the ${floor} ${suite} cases passed`)
  }
  if (problems.length === 0) return part
  const detail = [part.detail, ...problems].filter(Boolean).join('\n')
  if (realFailures > 0) return { ...part, detail }
  return { ...part, collected: (part.collected ?? 0) + 1, failed: 1, detail }
}
