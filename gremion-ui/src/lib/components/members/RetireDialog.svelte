<script lang="ts">
  // The confirmation before a role is retired. It only asks; the page sends the request and shows the answer here.
  import { Dialog, DialogHeader, DialogTitle, DialogFooter } from '$lib/components/ui/dialog'
  import { Button } from '$lib/components/ui/button'
  import { lang, t } from '$lib/i18n'

  interface Props {
    open: boolean
    name: string
    busy?: boolean
    error?: string | null
    onconfirm: () => void
    onclose: () => void
    /** what the page adds to the question (the second sign-in that is still missing) */
    children?: import('svelte').Snippet
  }

  let { open, name, busy = false, error = null, onconfirm, onclose, children }: Props = $props()
</script>

<Dialog {open} lang={$lang} onClose={() => !busy && onclose()} class="max-h-[90dvh] overflow-y-auto">
  <DialogHeader>
    <DialogTitle class="text-rust">{$t('members.admin.roles.retireTitle')}</DialogTitle>
  </DialogHeader>
  <p class="text-sm text-ink-muted">{$t('members.admin.roles.retireBody', { name })}</p>
  {#if error}
    <p class="text-sm text-rust" role="alert">{error}</p>
  {/if}
  {@render children?.()}
  <DialogFooter class="gap-2">
    <Button variant="outline" disabled={busy} onclick={onclose}>{$t('members.admin.roles.cancel')}</Button>
    <Button variant="destructive" disabled={busy} onclick={onconfirm}>{$t('members.admin.roles.retireConfirm')}</Button>
  </DialogFooter>
</Dialog>
