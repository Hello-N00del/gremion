import { redirect } from '@sveltejs/kit'
import type { LayoutServerLoad } from './$types'
import { Role, type SessionUser } from '$lib/auth/types'
import { checkRight } from '$lib/rights/check'
import { generateLoeschkonzept } from '$lib/server/loeschkonzept'
import { buildProcessingActivities, generateVerarbeitungsverzeichnis } from '$lib/server/verarbeitungsverzeichnis'
import { getDataProvider } from '$lib/server/modules/runtime-registry'
import { getKeycloakAdminClient } from '$lib/server/keycloak-admin'
import { loadProfilePanel, profilePanelDeps } from '$lib/server/profile/profile-panel'

export const load: LayoutServerLoad = async (event) => {
  const { locals, fetch, url, cookies } = event
  const session = await locals.auth()
  const user = session?.user as SessionUser | undefined

  if (!user || !(await checkRight(event, user, { right: 'idt.profile.edit', scope: 'customer', legacy: Role.Member, site: 'gremion-ui/src/routes/settings/+layout.server.ts#layout:load:1', module: 'kernel' }))) {
    redirect(302, '/auth/login')
  }

  const isITAdmin = await checkRight(event, user, { right: 'idt.settings.manage', scope: 'customer', legacy: Role.ITAdmin, site: 'gremion-ui/src/routes/settings/+layout.server.ts#layout:load:2', module: 'kernel' })
  const isAdmin = await checkRight(event, user, { right: 'idt.module.switch', scope: 'customer', legacy: Role.CouncilAdmin, site: 'gremion-ui/src/routes/settings/+layout.server.ts#layout:load:3', module: 'kernel' })

  let config = null
  if (isITAdmin) {
    const res = await fetch('/api/settings')
    if (res.ok) {
      const body = await res.json()
      config = body.data
    }
  }

  // #164: truthful, flag-gated 2FA enrollment chip.
  // When the flag is OFF we skip the KC call entirely — no latency, no lie.
  // When ON, a 2-second timeout + catch ensures a slow/failed KC call never
  // breaks the settings page; mfaEnrolled=null → chip hidden (neutral).
  // A3c S1: the step-up master switch is a finance data provider on the runtime-
  // registry — the kernel settings layout no longer imports finance internals. An
  // absent finance module (provider unregistered) reads as `false`, exactly as the
  // OFF flag did (chip skipped, no KC call).
  const stepUpEnforced = getDataProvider('finance:step-up-enforced')?.() ?? false
  let mfaEnrolled: boolean | null = null
  if (stepUpEnforced) {
    try {
      mfaEnrolled = await Promise.race([
        getKeycloakAdminClient(locals.tenant).hasOtpCredential(user.id),
        new Promise<boolean>((_, rej) =>
          setTimeout(() => rej(new Error('kc-timeout')), 2000),
        ),
      ])
    } catch {
      mfaEnrolled = null // neutral chip; never break settings load
    }
  }

  // Settings > Profil edits the name inside the app: only that section reads the user from Keycloak.
  const section = url.pathname.replace(/\/+$/, '').split('/')[2]
  const profilePanel = await loadProfilePanel(
    { user, cookies, wantsProfile: section === undefined || section === 'profil' },
    profilePanelDeps(locals.tenant),
  )

  return {
    config,
    isAdmin,
    isITAdmin,
    // #167: the Datenschutz section panel renders the generated Löschkonzept
    // preview that previously lived in the standalone compliance/+page.server.ts.
    // Only it-admins have `config`, and only they ever see this section, so the
    // preview is generated only for them (members get null).
    loeschkonzept: isITAdmin && config ? generateLoeschkonzept(config) : null,
    // TRD-162: record of processing activities, same it-admin-only rule.
    verarbeitungsverzeichnis:
      isITAdmin && config
        ? { document: generateVerarbeitungsverzeichnis(config), activities: buildProcessingActivities(config) }
        : null,
    // Minimal user projection for the settings profile card (no tokens).
    user: { name: user.name, email: user.email, groups: user.groups },
    // Settings > Profil: current names/e-mail from Keycloak, the e-mail-action capability, and the
    // outcome of an account action the user just came back from (see $lib/server/profile).
    ...profilePanel,
    // #164: 2FA enrollment state (null = lookup skipped or failed → chip hidden).
    mfaEnrolled,
    stepUpEnforced,
  }
}
