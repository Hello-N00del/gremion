// Display names for the senders of Matrix messages.
//
// The Matrix client returns a sender as a Matrix id, and the messages page used to show it as it
// was. Synapse takes the localpart of that id from the Keycloak username, so the member is found
// in the tenant's own identity data by that username: one exact lookup per sender, cached, and
// never one Matrix call per message. Only the first and last name are used, never the address.
//
// Nothing here throws: a failed lookup must not take the message list or the live sync down. A
// failure is still logged (tenant id and error kind only, never the member), because a fallback
// label would otherwise hide a broken identity lookup.
//
// The name of a person goes, the content stays. A sender whose chat account is switched off, whose
// sign-in account is gone, or whom the erasure reports know is labelled with the neutral text of an
// erased person, and the sender id is replaced, because it is made from the user name. A name made
// from the id is that user name, so it is shown only for a member the sign-in service answered about
// and while the chat account is known to be active; otherwise the label says that the sender is
// unknown. A lookup that failed or has not ended is such a case, so every sender reads as unknown
// while the sign-in service is down. The id of an unknown sender is replaced too, by one neutral id
// for all of them: whoever needs to know which messages are the caller's own marks them first.
//
// The admin bot is the app itself, which writes to a room on its own (the job of a poll with an action). It has
// no member behind it and is shown under the product's name.
//
// A voter of a poll is named (resolveVoters) only with a real name from the identity data, never
// one derived from the id, only while the chat account is active and never when erased.

import { currentTenantId } from '$lib/server/tenant/context'
import { getKeycloakAdminClientForCurrentTenant } from '$lib/server/keycloak-admin'
import { getSynapseAdmin } from './synapse-admin'
import { getMatrixClient } from './matrix-client'
import { fallbackSenderName, isShowableName, localpartOf, REMOVED_SENDER, UNKNOWN_SENDER } from '$lib/components/messaging/sender-label'
import { getDb } from '$lib/server/db'
import { erasedSubjects } from '$lib/server/erasure/erased-people'
import { m } from '$lib/i18n/paraglide/messages.js'
import { displayUsername, identitySlug } from './matrix-namespace'

/** The identity data this resolver needs from a member: the sign-in id and the name parts. */
export interface NameParts {
  readonly id?: string | null
  readonly firstName?: string | null
  readonly lastName?: string | null
}

/** Look a member up by Keycloak username. `null` = no such member. May reject. */
export type UsernameLookup = (username: string) => Promise<NameParts | null>

export interface SenderNameResolver {
  /** sender id -> label, null for a sender whose name is removed, undefined for a sender who is unknown.
   *  Every requested id is in the map. */
  resolveMany(senders: readonly string[]): Promise<Map<string, string | null | undefined>>
  /** voter id -> name, only for those who may be named: the identity data has a real name, the chat
   *  account is active AND the person is not erased. Every other id is absent; there is no fallback. */
  resolveVoters(voters: readonly string[]): Promise<Map<string, string>>
  /** Test/maintenance hook: forget every cached name. */
  clear(): void
}

const SERVICE_ACCOUNT_NAME = 'Gremion'
const TTL_MS = 5 * 60_000 // names change rarely; keeps the identity service load tiny
const NEGATIVE_TTL_MS = 30_000 // an unknown member or a failed lookup is retried sooner
const CONCURRENCY = 5 // a room with many distinct senders must not fire them all at once
const BUDGET_MS = 2_000 // a slow identity service must not hold a message snapshot back for long

/** What the sign-in service said about a username: a member, no such member, or nothing (the lookup failed). */
type Member = { state: 'known'; id: string | null; name: string | null } | { state: 'gone' } | { state: 'failed' }

interface Entry {
  member: Member
  expiresAt: number
}

function nameOf(parts: NameParts | null): string | null {
  if (!parts) return null
  const full = [parts.firstName, parts.lastName].filter((p) => p && p.trim()).join(' ').trim()
  return isShowableName(full) ? full : null
}

/** Run `work` on every item, at most CONCURRENCY at a time. A slow item holds up only its own slot. */
async function eachLimited<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const slot = async () => {
    while (next < items.length) await work(items[next++]!)
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, slot))
}

/** Wait for `work`, at most `ms`. Past that the work keeps running and fills the caches for the next call. */
async function withinBudget(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<void>((res) => {
    timer = setTimeout(res, ms)
  })
  try {
    await Promise.race([work, timeout])
  } finally {
    clearTimeout(timer)
  }
  work.catch(() => {})
}

export function createSenderNameResolver(
  lookup: UsernameLookup,
  opts: {
    ttlMs?: number
    negativeTtlMs?: number
    budgetMs?: number
    now?: () => number
    /** Called once per failed lookup (a failure is cached for the negative TTL, so this is rate-limited). */
    onError?: (error: unknown) => void
    /** MATRIX_IDENTITY=namespaced: the customer's slug, which prefixes every localpart of its members. */
    slug?: string | null
    /** Whether the chat account of an id exists and is not deactivated. Without it resolveVoters names nobody
     *  and no name is made from an id. */
    accountActive?: (userId: string) => Promise<boolean>
    /** The chat id of the admin bot, '' when there is none. */
    serviceAccountId?: () => string
    /** Which of these sign-in ids belong to an erased person. Asked for every answer, never cached. */
    erasedIds?: (ids: readonly string[]) => Promise<ReadonlySet<string>>
    /** Called once per failed read of the erased persons. */
    onErasedError?: (error: unknown) => void
    /** Called once per failed account read, rate-limited like onError. */
    onAccountError?: (error: unknown) => void
  } = {},
): SenderNameResolver {
  const ttl = opts.ttlMs ?? TTL_MS
  const negTtl = opts.negativeTtlMs ?? NEGATIVE_TTL_MS
  const budget = opts.budgetMs ?? BUDGET_MS
  const now = opts.now ?? (() => Date.now())
  const slug = opts.slug ?? null
  // The Keycloak username behind a Matrix id: the localpart as it is, or in namespaced mode without the
  // customer prefix and with the _hh encoding undone. In namespaced mode only an id that carries the
  // customer's OWN prefix is looked up (null for every other: another customer's member, an unprefixed
  // id, nothing behind the prefix), because the localpart of a foreign id read as a username here could
  // name a different person of this customer's Keycloak.
  const usernameOf = (id: string): string | null => {
    const localpart = localpartOf(id)
    if (!slug) return localpart
    if (!localpart.startsWith(`${slug}.`)) return null
    return displayUsername(slug, localpart) || null
  }
  const cache = new Map<string, Entry>()
  const inflight = new Map<string, Promise<Member>>()
  // null: the read failed, so nothing is known about the account.
  const accounts = new Map<string, { active: boolean | null; expiresAt: number }>()
  const reading = new Map<string, Promise<boolean | null>>()

  function fetchActive(userId: string, read: (userId: string) => Promise<boolean>): Promise<boolean | null> {
    const hit = accounts.get(userId)
    if (hit && now() < hit.expiresAt) return Promise.resolve(hit.active)
    const pending = reading.get(userId)
    if (pending) return pending
    // Started in a then(), so that a read that throws at once is handled after it is registered.
    const p = Promise.resolve()
      .then(() => read(userId))
      .then(
        (active) => {
          accounts.set(userId, { active, expiresAt: now() + ttl })
          return active
        },
        (e: unknown) => {
          accounts.set(userId, { active: null, expiresAt: now() + negTtl })
          try {
            opts.onAccountError?.(e)
          } catch {
            // a logging problem must not turn into a failed call
          }
          return null
        },
      )
      .finally(() => reading.delete(userId))
    reading.set(userId, p)
    return p
  }

  function fetchMember(username: string): Promise<Member> {
    const hit = cache.get(username)
    if (hit && now() < hit.expiresAt) return Promise.resolve(hit.member)
    const pending = inflight.get(username)
    if (pending) return pending
    const p = (async (): Promise<Member> => {
      try {
        const parts = await lookup(username)
        const member: Member = parts ? { state: 'known', id: parts.id ?? null, name: nameOf(parts) } : { state: 'gone' }
        cache.set(username, { member, expiresAt: now() + (member.state === 'known' && member.name ? ttl : negTtl) })
        return member
      } catch (e) {
        const member: Member = { state: 'failed' }
        cache.set(username, { member, expiresAt: now() + negTtl })
        try {
          opts.onError?.(e)
        } catch {
          // a logging problem must not turn into a lookup failure
        }
        return member
      } finally {
        inflight.delete(username)
      }
    })()
    inflight.set(username, p)
    return p
  }

  /** The ids with a username here; a member of another customer and a bare prefix have none. */
  const withUsername = (ids: readonly string[]) =>
    [...new Set(ids)].flatMap((id) => {
      const username = usernameOf(id)
      return username ? [{ id, username }] : []
    })

  /** Names and accounts side by side, inside one budget. What is still open then is absent from the maps,
   *  while the work goes on and fills the caches for the next call. */
  async function readBoth(asked: ReadonlyArray<{ id: string; username: string }>) {
    const members = new Map<string, Member>()
    const active = new Map<string, boolean>()
    const read = opts.accountActive
    await withinBudget(
      Promise.all([
        eachLimited(asked, async ({ id, username }) => {
          members.set(id, await fetchMember(username))
        }),
        read
          ? eachLimited(asked, async ({ id }) => {
              const state = await fetchActive(id, read)
              if (state !== null) active.set(id, state)
            })
          : Promise.resolve(),
      ]),
      budget,
    )
    // Copies: a lookup that ends from now on must not add a member whom erasedAmong was not asked about.
    return { members: new Map(members), active: new Map(active) }
  }

  /** The erased persons among the members found; null when that cannot be read, and then nobody is named. */
  async function erasedAmong(members: ReadonlyMap<string, Member>): Promise<ReadonlySet<string> | null> {
    const ids = [...members.values()].flatMap((member) => (member.state === 'known' && member.id ? [member.id] : []))
    if (!opts.erasedIds || ids.length === 0) return new Set()
    try {
      return await opts.erasedIds([...new Set(ids)])
    } catch (e) {
      try {
        opts.onErasedError?.(e)
      } catch {
        // a logging problem must not turn into a failed call
      }
      return null
    }
  }

  return {
    async resolveMany(senders) {
      const unique = [...new Set(senders)]
      const bot = opts.serviceAccountId?.() ?? ''
      const isBot = (id: string) => bot !== '' && id === bot
      const { members, active } = await readBoth(withUsername(unique.filter((id) => !isBot(id))))
      const erased = await erasedAmong(members)
      const labelOf = (id: string): string | null | undefined => {
        if (isBot(id)) return SERVICE_ACCOUNT_NAME
        // Another customer's member: not read here, and labelled with the whole localpart as before.
        if (!usernameOf(id)) return fallbackSenderName(id, slug)
        const member = members.get(id)
        const isErased = member?.state === 'known' && member.id !== null && erased?.has(member.id) === true
        if (active.get(id) === false || member?.state === 'gone' || isErased) return null
        // A lookup that failed or has not ended says nothing about the person.
        if (erased === null || member?.state !== 'known') return undefined
        if (member.name) return member.name
        return active.get(id) === true ? fallbackSenderName(id, slug) : undefined
      }
      return new Map(unique.map((id) => [id, labelOf(id)]))
    },
    async resolveVoters(voters) {
      if (!opts.accountActive) return new Map()
      const asked = withUsername(voters)
      const { members, active } = await readBoth(asked)
      const erased = await erasedAmong(members)
      const names = new Map<string, string>()
      for (const { id } of asked) {
        const member = members.get(id)
        if (erased === null || active.get(id) !== true || member?.state !== 'known' || member.name === null) continue
        if (member.id !== null && erased.has(member.id)) continue
        names.set(id, member.name)
      }
      return names
    },
    clear: () => {
      cache.clear()
      inflight.clear()
      accounts.clear()
      reading.clear()
    },
  }
}

// One resolver per tenant, so a name cached for one tenant can never be served to another. A small
// bounded registry (oldest dropped first); the TTL bounds how long a dropped tenant's names live.
const REGISTRY_MAX = 32
const registry = new Map<string, SenderNameResolver>()

/** The slug to strip in namespaced mode, else null. Display only: never throws. */
function slugForDisplay(): string | null {
  try {
    return identitySlug()
  } catch {
    return null
  }
}

function errorKind(e: unknown): string {
  const name = e instanceof Error ? e.name : typeof e
  const status = (e as { status?: unknown } | null)?.status
  return typeof status === 'number' ? `${name} (HTTP ${status})` : name
}

function warnLookupFailed(tenantId: string, e: unknown): void {
  console.warn('[messages] sender name lookup failed', {
    tenant: tenantId,
    error: errorKind(e),
  })
}

function warnAccountReadFailed(tenantId: string, e: unknown): void {
  console.warn('[messages] chat account read failed; no name is made from that id and no voter is named by it', {
    tenant: tenantId,
    error: errorKind(e),
  })
}

function warnErasedReadFailed(tenantId: string, e: unknown): void {
  console.warn('[messages] the erasure reports could not be read; no names are shown', {
    tenant: tenantId,
    error: errorKind(e),
  })
}

/** Drop a tenant's resolver (and its cached names, and the admin client it holds). Tenant evict seam. */
export function evictSenderNameResolver(tenantId: string): void {
  registry.get(tenantId)?.clear()
  registry.delete(tenantId)
}

/** The calling tenant's resolver. Reads the tenant from the request context and THROWS without one. */
export function getSenderNameResolver(): SenderNameResolver {
  const tenantId = currentTenantId()
  let resolver = registry.get(tenantId)
  if (!resolver) {
    const admin = getKeycloakAdminClientForCurrentTenant()
    resolver = createSenderNameResolver(
      async (username) => {
        const [user] = await admin.listUsers({ username, exact: true, max: 1 })
        return user ?? null
      },
      {
        onError: (e) => warnLookupFailed(tenantId, e),
        slug: slugForDisplay(),
        serviceAccountId: () => {
          try {
            return getMatrixClient().getAdminBotUserId()
          } catch {
            return '' // a chat client that cannot be built must not take the sender names away
          }
        },
        // The chat admin client is asked for only here: one that cannot be built must not take the
        // sender names away.
        accountActive: async (userId) => getSynapseAdmin().isAccountActive(userId),
        onAccountError: (e) => warnAccountReadFailed(tenantId, e),
        erasedIds: async (ids) => erasedSubjects(getDb(), tenantId, ids),
        onErasedError: (e) => warnErasedReadFailed(tenantId, e),
      },
    )
    if (registry.size >= REGISTRY_MAX) {
      const oldest = registry.keys().next().value
      if (oldest !== undefined) {
        registry.get(oldest)?.clear()
        registry.delete(oldest)
      }
    }
    registry.set(tenantId, resolver)
  }
  return resolver
}

/** The resolver, or null when there is no tenant context (withSenderNames then shows every sender as unknown). */
export function tryGetSenderNameResolver(): SenderNameResolver | null {
  let tenantId: string
  try {
    tenantId = currentTenantId()
  } catch {
    return null // no tenant context: nothing to look up, and nothing worth logging
  }
  try {
    return getSenderNameResolver()
  } catch (e) {
    // The tenant exists but its identity client cannot be built (missing or unreadable secret, ...).
    warnLookupFailed(tenantId, e)
    return null
  }
}

/** The voters of a poll who may be named, chat id -> name (see resolveVoters). Never throws: without a
 *  tenant, or when the reads fail, nobody is named. */
export async function voterNames(
  voters: readonly string[],
  resolver: SenderNameResolver | null = tryGetSenderNameResolver(),
): Promise<Map<string, string>> {
  try {
    return (await resolver?.resolveVoters(voters)) ?? new Map()
  } catch (e) {
    console.warn('[messages] voter name resolution failed; voters are shown without a name', { error: errorKind(e) })
    return new Map()
  }
}

/** Test-only: drop every tenant's resolver. */
export function __resetSenderNamesForTests(): void {
  for (const r of registry.values()) r.clear()
  registry.clear()
}

function senderOf(message: object): string | null {
  const s = (message as { sender?: unknown }).sender
  return typeof s === 'string' && s !== '' ? s : null
}

/** Set `senderDisplayName` on every message that has a sender, and replace the sender id of one whose name is
 *  removed or who is unknown. Without a resolver every sender is unknown. Never throws. */
export async function withSenderNames<T extends object>(
  messages: readonly T[],
  resolver: SenderNameResolver | null = tryGetSenderNameResolver(),
): Promise<T[]> {
  const senders = messages.map(senderOf).filter((s): s is string => s !== null)
  let names = new Map<string, string | null | undefined>()
  if (resolver && senders.length > 0) {
    try {
      names = await resolver.resolveMany(senders)
    } catch (e) {
      console.warn('[messages] sender name resolution failed; the senders are shown as unknown', {
        error: errorKind(e),
      })
      names = new Map()
    }
  }
  return messages.map((message) => {
    const sender = senderOf(message)
    if (sender === null) return message
    const name = names.get(sender)
    if (name === null) return { ...message, sender: REMOVED_SENDER, senderDisplayName: m['api.deletedMember']() }
    if (name === undefined) return { ...message, sender: UNKNOWN_SENDER, senderDisplayName: m['status.unknown']() }
    return { ...message, senderDisplayName: name }
  })
}

interface HasEvents {
  rooms: Array<{ events: Array<object> }>
}

/** Name the events of every room of one sync response with a single resolution pass. */
export async function nameSyncResponse<R extends HasEvents>(
  resp: R,
  resolver: SenderNameResolver | null = tryGetSenderNameResolver(),
): Promise<R> {
  const flat = resp.rooms.flatMap((r) => r.events)
  const named = await withSenderNames(flat, resolver)
  let i = 0
  return {
    ...resp,
    rooms: resp.rooms.map((r) => ({ ...r, events: r.events.map(() => named[i++]!) })),
  } as R
}
