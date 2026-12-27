<script lang="ts">
  import { lang, t } from '$lib/i18n'
  import { signInAgainNotice, signInAgainNow } from '$lib/auth/sign-in-again'
</script>

<!-- Above dialogs: the demand can come from a button inside one. It takes no focus; data-modal-companion lets Tab reach it from an open dialog
     (lib/actions/modal.ts). At the bottom, so that the top of a dialog stays free. -->
{#if $signInAgainNotice}
  <div
    role="alert"
    lang={$lang}
    data-modal-companion
    class="fixed left-1/2 bottom-[calc(1rem_+_env(safe-area-inset-bottom,_0px))] z-[100] flex w-[min(32rem,calc(100vw_-_2rem))] -translate-x-1/2
           flex-wrap items-center justify-end gap-3 rounded-md border border-border-strong bg-surface p-4 text-sm text-ink shadow-[var(--sh-3)]"
  >
    <p class="min-w-[14rem] flex-1">{$t('auth.signInAgainNoEffect')}</p>
    <button type="button" class="btn btn-primary btn-sm min-h-[var(--touch-target-min)]" onclick={signInAgainNow}>
      {$t('auth.signInAgainAction')}
    </button>
    <button type="button" class="btn btn-ghost btn-sm min-h-[var(--touch-target-min)]" onclick={() => signInAgainNotice.set(false)}>
      {$t('auth.signInAgainDismiss')}
    </button>
  </div>
{/if}
