<script lang="ts">
  import { t } from '$lib/i18n'
  import { page } from '$app/state'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import ModuleOffNotice from '$lib/components/ModuleOffNotice.svelte'

  // Served (status 403) by hooks.server.ts in place of a disabled module's page; renders inside the root
  // layout, so the app shell comes from +layout.svelte. The page is answered under the disabled module's own address,
  // where the browser has no route parameter after hydration: the module id comes from the load (+page.server.ts).
  const roles = $derived((page.data.session as { user?: { roles?: string[] } } | null)?.user?.roles ?? [])
  const moduleId = $derived((page.data as { moduleOffId?: string }).moduleOffId ?? '')
</script>

<PageTitle title={$t('common.moduleNotActive')} />
<ModuleOffNotice {moduleId} isItAdmin={roles.includes('it-admin')} />
