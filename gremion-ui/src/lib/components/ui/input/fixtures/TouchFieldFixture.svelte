<script lang="ts">
  import { Input } from '$lib/components/ui/input'
  import { Select } from '$lib/components/ui/select'
</script>

<Input data-field="input" aria-label="Shared input" />
<Input data-field="input-utility" class="text-xs" aria-label="Shared input with a smaller utility" />
<Select data-field="select-shared" aria-label="Shared select"><option>A</option></Select>
<input data-field="set-input" class="set-input" aria-label="Settings input" />
<input data-field="set-input-mono" class="set-input mono" aria-label="Settings input, mono" />
<textarea data-field="textarea" aria-label="Textarea"></textarea>
<select data-field="select" aria-label="Select"><option>A</option></select>
<input data-field="own-size" class="own mono" aria-label="Component-scoped smaller size" />
<input data-field="larger" class="large" aria-label="Component-scoped larger size" />

<style>
  .own.mono {
    font-size: 12px;
  }
  .large {
    font-size: 22px;
  }
</style>
