/**
 * Control-flow signals a step can throw to the automation engine instead
 * of a plain error. Kept in their own module so step helpers (such as the
 * Meta lead auto-message) can throw them without importing the engine.
 */

/**
 * End the run here, on purpose: the step is logged as `skipped` with
 * `reason`, nothing after it runs (in any enclosing branch either), and
 * the log is a success. Used when sending would be wrong, e.g. a lead
 * without WhatsApp consent: its follow-up steps must not run either.
 */
export class StopRun extends Error {
  constructor(public readonly reason: string) {
    super(reason)
    this.name = 'StopRun'
  }
}

/**
 * Try this same step again after `delayMs` (a transient failure such as a
 * Meta rate limit). The engine parks the run in
 * `automation_pending_executions` and the cron resumes it at this step.
 */
export class RetryStepLater extends Error {
  constructor(
    public readonly delayMs: number,
    public readonly reason: string,
  ) {
    super(reason)
    this.name = 'RetryStepLater'
  }
}
