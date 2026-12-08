import type { PublishContext } from './schema'

/**
 * What else Publish must check for this form, beyond the form itself:
 * whether an automation that runs on its responses needs a consent box.
 *
 * Nothing yet: the `form_submitted` automation trigger arrives with the
 * form automations, which give this function the form's id to look up.
 */
export async function formsConsentContext(): Promise<PublishContext> {
  return {}
}
