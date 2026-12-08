import type { DbClient } from '@/lib/db/types'

export interface CustomFieldValue {
  fieldId: string
  value: string
}

/**
 * Answers mapped to contact custom fields. Only fields of this workspace,
 * and only where the contact has no value yet: CRM data is never
 * overwritten by a form. Best effort.
 */
export async function fillCustomFields(
  db: DbClient,
  accountId: string,
  contactId: string,
  values: CustomFieldValue[],
  logPrefix = '[leads]',
): Promise<void> {
  const wanted = values.filter((v) => v.fieldId && v.value.trim() !== '')
  if (!wanted.length) return
  try {
    const { data: fields } = await db
      .from('custom_fields')
      .select('id')
      .eq('account_id', accountId)
      .in('id', [...new Set(wanted.map((a) => a.fieldId))])
    const allowed = new Set(((fields as { id: string }[] | null) ?? []).map((f) => f.id))
    const { data: present } = await db
      .from('contact_custom_values')
      .select('custom_field_id, value')
      .eq('contact_id', contactId)
    const filled = new Set(
      ((present as { custom_field_id: string; value: string | null }[] | null) ?? [])
        .filter((v) => (v.value ?? '').trim() !== '')
        .map((v) => v.custom_field_id),
    )
    const rows = [...new Map(wanted.map((a) => [a.fieldId, a])).values()]
      .filter((a) => allowed.has(a.fieldId) && !filled.has(a.fieldId))
      .map((a) => ({ contact_id: contactId, custom_field_id: a.fieldId, value: a.value }))
    if (rows.length) {
      const { error } = await db.from('contact_custom_values').upsert(rows, { onConflict: 'contact_id,custom_field_id' })
      if (error) console.warn(`${logPrefix} custom fields failed:`, error.message)
    }
  } catch (err) {
    console.warn(`${logPrefix} custom fields failed:`, err instanceof Error ? err.message : err)
  }
}
