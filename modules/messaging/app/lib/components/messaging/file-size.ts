// The size of a file for a screen: decimal units, as the limits are stated ("20 MB"), with the numbers written
// the way the language of the page writes them.
import { currentIntlTag } from '$lib/i18n/format'

export function fileSize(bytes: number): string {
  const [unit, value] =
    bytes < 1000 ? ['byte', bytes] : Math.round(bytes / 1000) < 1000 ? ['kilobyte', bytes / 1000] : ['megabyte', bytes / 1_000_000]
  return new Intl.NumberFormat(currentIntlTag(), {
    style: 'unit',
    unit: unit as 'byte' | 'kilobyte' | 'megabyte',
    maximumFractionDigits: unit === 'megabyte' ? 1 : 0,
  }).format(value as number)
}
