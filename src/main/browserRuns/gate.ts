/** The person's hands on what a run works in — its tabs,
 *  its app: shut while they have it. */
export class Gate {
  private waiting: Promise<void> | null = null;
  private release: (() => void) | null = null;

  shut(): void {
    this.waiting ??= new Promise<void>((r) => {
      this.release = r;
    });
  }

  open(): void {
    const release = this.release;
    this.waiting = null;
    this.release = null;
    release?.();
  }

  pass(): Promise<void> {
    return this.waiting ?? Promise.resolve();
  }
}
