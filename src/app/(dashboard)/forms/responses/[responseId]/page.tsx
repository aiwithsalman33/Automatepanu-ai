import { redirect } from 'next/navigation'
import { getCurrentAccount } from '@/lib/auth/account'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * /forms/responses/:id — where a "new response" notification or email
 * links: the response's form, on its Responses tab. RLS client, so a
 * response of another workspace just lands on the Forms list.
 */
export default async function FormResponseRedirect({ params }: { params: Promise<{ responseId: string }> }) {
  const { responseId } = await params
  let target = '/forms'
  try {
    const { db, accountId } = await getCurrentAccount()
    if (UUID.test(responseId)) {
      const { data } = await db
        .from('form_responses')
        .select('form_id')
        .eq('account_id', accountId)
        .eq('id', responseId)
        .maybeSingle<{ form_id: string }>()
      if (data) target = `/forms/${data.form_id}/edit?tab=responses&response=${responseId}`
    }
  } catch {
    // Signed out or no workspace: the proxy and the dashboard handle it.
  }
  redirect(target)
}
