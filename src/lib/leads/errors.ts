/** A lead pipeline failure with a stable key (stored on the event / response, never shown raw). */
export class LeadError extends Error {
  constructor(
    readonly key: string,
    detail?: string,
  ) {
    super(detail ?? key)
    this.name = 'LeadError'
  }
}
