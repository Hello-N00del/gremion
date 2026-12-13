<script lang="ts">
  import { t } from '$lib/i18n'
  import PageTitle from '$lib/components/PageTitle.svelte'
  import type { PageData } from './$types'
  import { page } from '$app/stores'
  import { Role } from '$lib/auth'
  import FileBrowser from '$lib/components/files/FileBrowser.svelte'
  import { folderTitle } from '$lib/files/folder-title'

  let { data }: { data: PageData } = $props()

  const currentPath = $derived($page.params.path ?? '')
  // The page of an open folder is titled by the folder; the area's name ("Dokumente") is the first crumb below.
  const title = $derived(folderTitle(currentPath, data.unitNames ?? {}) || $t('nav.item.documents'))
  const readonly = $derived(data.user?.roles?.length === 1 && data.user.roles[0] === Role.Guest)
</script>

<PageTitle {title} />

<div class="space-y-4">
  <h1 class="text-2xl font-bold" lang={currentPath ? '' : undefined}>{title}</h1>
  <FileBrowser rootPath={currentPath} {readonly} rootLabels={data.unitNames ?? {}} />
</div>
