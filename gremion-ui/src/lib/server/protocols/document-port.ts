// The protocol document port, as the CURRENT tenant may use it.
//
// The files module registers ONE ProtocolDocumentPort per process (runtime-registry), and its operations
// (draft .odt, published copy and PDF, editor URL) all run on the Nextcloud and Collabora that every customer
// of the install shares. The protocol routes are governance and always on, so a registered port says only that
// the BUILD has the files module, never that this customer may use it. A customer whose files module is not
// served (its own switch is off, or the platform has not enabled it for the customer: module-gate.ts, level 1)
// must not have its minutes created, edited or published in the shared service: for such a tenant the port is
// absent, and every protocol route takes its in-app path (protocols.body_html), exactly as it does when the
// build has no files module.
//
// An absent files key reads as off here (`=== true`), the same fail-closed reading as the Karenz retained sink of
// the files module. A tenant whose config does not say files is on does not get the port.
import { readConfig } from '$lib/server/config'
import { moduleStateFor } from '$lib/server/module-gate'
import { getProtocolDocumentPort, type ProtocolDocumentPort } from '$lib/server/modules/runtime-registry'

/**
 * What the current tenant may use of the protocol document service. 'unavailable' is NOT 'off': the platform
 * state (level 1) could not be read, so it is unknown whether this customer's files module is served. A route
 * that would otherwise fall back to the in-app text must not treat that as "no files module" when an ODT
 * exists: publish refuses with 503, because the fallback would publish a different text than the reviewed one.
 */
export type TenantDocumentPortState =
  | { readonly kind: 'port'; readonly port: ProtocolDocumentPort }
  | { readonly kind: 'off' }
  | { readonly kind: 'unavailable' }

/** The document port as the current tenant may use it, telling "off" from "could not be read". `memo` is the request's locals. */
export async function resolveTenantProtocolDocumentPort(memo: object = {}): Promise<TenantDocumentPortState> {
  const port = getProtocolDocumentPort()
  if (!port) return { kind: 'off' }
  const state = await moduleStateFor('files', memo, readConfig().modules.files === true)
  if (state.served) return { kind: 'port', port }
  return state.reason === 'unavailable' ? { kind: 'unavailable' } : { kind: 'off' }
}

/**
 * The registered port when the files module is served to the current tenant, otherwise undefined (off AND
 * unreadable). A caller that must not mistake "unreadable" for "off" uses resolveTenantProtocolDocumentPort.
 */
export async function getTenantProtocolDocumentPort(memo: object = {}): Promise<ProtocolDocumentPort | undefined> {
  const state = await resolveTenantProtocolDocumentPort(memo)
  return state.kind === 'port' ? state.port : undefined
}
