<script lang="ts">
  import { t } from '$lib/i18n'
  import { RETENTION_DEFAULTS, RETENTION_CAVEATS, type RetentionField } from '$lib/retention-tiers'

  // TASK-033-a (Q6): the deletion windows are fixed by the retention registry and
  // are not editable here. The numbers shown are the log-store windows (the one tier module the
  // server also reads), not a stored setting. The audit table has no window: it is a governance
  // record that no timer deletes (RC-GOV-CHAIN).
  const LABELS: Record<RetentionField, string> = {
    access_logs_days: $t('settings.retention.accessLogs'),
    app_logs_days: $t('settings.retention.appLogs'),
    security_logs_days: $t('settings.securityLogsPersonalData'),
    security_nopii_logs_days: $t('settings.securityLogsWithoutPersonal'),
  }
</script>

<div class="space-y-6 pt-6">
  <p class="text-sm text-ink-muted">
    {$t('settings.retentionPeriodsLogData', { v: $t('settings.retention.operatorDecision'), v2: $t('settings.retention.auditRecord') })}
  </p>

  <dl class="space-y-4">
    {#each Object.entries(LABELS) as [key, label]}
      {@const field = key as RetentionField}
      <div class="space-y-1" data-retention-field={field}>
        <dt class="text-sm font-medium">{label}</dt>
        <dd class="text-sm">{$t('settings.days', { v: RETENTION_DEFAULTS[field] })}</dd>
        {#if RETENTION_CAVEATS[field]}
          <dd class="text-xs text-ink-muted">{$t(`settings.retention.caveat.${field}`)}</dd>
        {/if}
      </div>
    {/each}
  </dl>
</div>
