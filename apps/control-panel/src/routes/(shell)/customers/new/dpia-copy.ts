// One impact-assessment answer and reference for all ticked modules of "Neuer Mandant", written into the
// per-module fields. Those fields stay editable and are what the form submits; this only fills them.

interface ModuleBox {
  value: string
  checked: boolean
  disabled: boolean
}

interface Field {
  value: string
}

/**
 * Writes `answer` and `reference` into every ticked, selectable module whose two fields are both empty.
 * A module with either field filled is left as it is: a reference belongs to the answer it was written
 * for. Returns null, having written nothing, unless both an answer and a reference are given.
 */
export function copyDpia(
  boxes: Iterable<ModuleBox>,
  field: (name: string) => Field | null,
  answer: string,
  reference: string,
): { filled: number; kept: number } | null {
  if (answer === '' || reference.trim() === '') return null
  const result = { filled: 0, kept: 0 }
  for (const box of boxes) {
    if (!box.checked || box.disabled) continue
    const answerField = field(`dpia_${box.value}`)
    const referenceField = field(`dpiaRef_${box.value}`)
    if (!answerField || !referenceField) continue
    if (answerField.value !== '' || referenceField.value.trim() !== '') {
      result.kept += 1
      continue
    }
    answerField.value = answer
    referenceField.value = reference
    result.filled += 1
  }
  return result
}
