/**
 * Periodically ends the idle terminals of conversations marked done, so their agents stop
 * holding memory and connections. The bridge decides which ones (bridge/lifecycle.py);
 * saved history stays and opening the conversation again resumes it.
 */
export type CloseDoneResult = { closed: string[]; due: number; waiting: number };

const interval = 2 * 60_000;

export class DoneCloser {
  private timer?: ReturnType<typeof setInterval>;
  private running: Promise<void> | null = null;

  constructor(
    private readonly sweep: () => Promise<CloseDoneResult>,
    private readonly every = interval,
    private readonly log: Pick<Console, "log" | "warn"> = console,
  ) {}

  start() {
    this.timer = setInterval(() => void this.run(), this.every);
    this.timer.unref();
  }

  stop() { clearInterval(this.timer); }

  /** One sweep at a time; a tick during a slow sweep is skipped, not queued. */
  run(): Promise<void> {
    this.running ??= this.sweep()
      .then(({ closed, due }) => {
        if (closed.length) this.log.log(`Closed ${closed.length} idle terminal(s) of done conversations (${due - closed.length} left).`);
      })
      .catch((error) => this.log.warn("Could not close done conversations:", error instanceof Error ? error.message : error))
      .finally(() => { this.running = null; });
    return this.running;
  }
}
