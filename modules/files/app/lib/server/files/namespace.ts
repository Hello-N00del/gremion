// src/lib/server/files/namespace.ts
// The per-customer namespace of everything the files module creates on the SHARED Nextcloud.
//
// One Nextcloud serves every customer of an install, and its group folder mount points and group ids
// are instance-wide. A unit named "Vorstand" in two customers must therefore not mean the same mount
// point, and a unit id must not mean the same group.
// Each customer gets a short stable key, derived from its tenant id, and every name the module creates
// carries it:
//
//   group folder mount point   <unit name> (<key>-<fragment>)   e.g. "Vorstand (1efb7da1c9-b0c19944)"
//   Nextcloud group id         ou-<key>-<unit id>               e.g. "ou-1efb7da1c9-0192f0c4-..."
//
// The fragment (first 8 hex digits of sha256 of the unit id) keeps two units of ONE customer apart: unit
// names may repeat, and a unit may take a name another unit had before it was renamed. It is a hash, not a
// prefix of the id, for the reason the key is one. The first namespace release made "<unit name> (<key>)";
// such a mount point is still recognised and shown the same. The app renames it to today's form only when its
// unit is renamed; moving the folders that were made before is the operator script's job (below), never a side
// effect of a member sync or a resync.
//
// The name SHOWN to members is the plain unit name: the mount point is only where the folder lives. A
// folder is always found by the folder id the provisioning ledger stores ("<folderId>:<groupId>"), never
// by name, and it is renamed to the computed mount point by the provisioning pass that follows a rename of its
// unit (nextcloud-subsystem.ts followUnitName); plainMountName() is
// only for showing a mount point back to its customer.
//
// infra/host/bin/gremion-files-namespace derives the same key and fragment with sha256sum and moves the
// folders and groups made before the namespace existed into this form; the vectors in namespace.test.ts
// and in test/host/files-namespace.bats must agree.
import { createHash } from 'node:crypto'
import { getTenant } from '$lib/server/tenant/context'
import { stripMountSuffix } from '$lib/files/mount-label'

/** Hex digits of the key. Hashed, not a prefix of the id: tenant ids are time-ordered, so a prefix of two customers created close together nearly agrees. */
const KEY_LENGTH = 10
/** Hex digits of the unit fragment. */
const FRAGMENT_LENGTH = 8

function sha256Hex(text: string): string {
  return createHash('sha256').update(text.toLowerCase()).digest('hex')
}

/** The key of one customer: the first 10 hex digits of sha256 of its (lower-case) tenant id. */
export function tenantKey(tenantId: string): string {
  if (tenantId.trim() === '') throw new Error('tenantKey: an empty tenant id has no namespace')
  return sha256Hex(tenantId).slice(0, KEY_LENGTH)
}

/** The key of the customer whose scope the code runs in (the tenant context fails closed outside one). */
export function currentTenantKey(): string {
  return tenantKey(getTenant().id)
}

/** The fragment of one unit: the first 8 hex digits of sha256 of its (lower-case) id. */
export function unitFragment(unitId: string): string {
  if (unitId.trim() === '') throw new Error('unitFragment: an empty unit id has no fragment')
  return sha256Hex(unitId).slice(0, FRAGMENT_LENGTH)
}

/** What a mount point of this unit ends in: " (<key>-<fragment>)". */
export function mountSuffix(key: string, unitId: string): string {
  return ` (${key}-${unitFragment(unitId)})`
}

/** The group folder mount point of a unit made today: the plain name plus the customer's key and the unit's fragment. */
export function unitMountPoint(key: string, unitName: string, unitId: string): string {
  // Nextcloud stores a mount point trimmed; the value asked for must be the value it keeps, or a read back never agrees
  return `${unitName}${mountSuffix(key, unitId)}`.trim()
}

/**
 * True when a rename may give a folder this mount point: no "%", backslash or control character, and no slash,
 * which would make a nested path of it. The files API refuses a backslash and a control character (webdav-path.ts);
 * a "%" is kept out of renamed mount points by the same rule as the operator's namespace script. A unit may be
 * called anything, so a name with such a character does not become a mount point on a rename: the folder keeps the
 * name it has, which members never see (they are shown the unit's name).
 */
export function isAddressableMountPoint(mountPoint: string): boolean {
  // oxlint-disable-next-line no-control-regex -- the pattern exists to REFUSE control characters
  return !/[%/\\\u0000-\u001f\u007f]/.test(mountPoint)
}

/** The Nextcloud group of a unit made today: `ou-<key>-<unit id>` (50 characters for a uuid; Nextcloud allows 64). */
export function unitGroupId(key: string, unitId: string): string {
  return `ou-${key}-${unitId}`
}

/** A mount point as its customer is shown it: this customer's key (and fragment) removed, any other value unchanged. */
export function plainMountName(key: string, mountPoint: string): string {
  return stripMountSuffix(mountPoint, key)
}
