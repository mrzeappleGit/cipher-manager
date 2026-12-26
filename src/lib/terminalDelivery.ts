type Attempt = { kind: "keys" | "line"; text: string };
type State = { line: string; pending: boolean; paused: Attempt["kind"] | null };

/** One writer per attached session. A failed byte can change the meaning of
 * everything after it, including Enter. Discard the tail, never replay it. */
export class TerminalDelivery {
  private state: State = { line: "", pending: false, paused: null };
  private listeners = new Set<() => void>();
  private enabled = false;
  private queue: Attempt[] = [];
  private current?: { controller: AbortController; kind: Attempt["kind"]; timer: ReturnType<typeof setTimeout> };
  onDelivered?: () => void;

  constructor(private write: (text: string, signal: AbortSignal) => Promise<unknown>) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private update(change: Partial<State>) {
    this.state = { ...this.state, ...change };
    this.listeners.forEach(listener => listener());
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (!enabled) this.interrupt();
  }

  edit = (line: string) => {
    if (this.enabled && !this.state.pending) this.update({ line });
  };

  keys = (text: string) => {
    if (!this.enabled || this.state.paused || this.state.pending || !text) return;
    this.queue.push({ kind: "keys", text });
    void this.drain();
  };

  submit = () => {
    if (!this.state.paused) this.sendLine();
  };

  retry = () => {
    if (this.state.paused === "line") this.sendLine();
  };

  resume = () => {
    if (this.enabled && this.state.paused) this.update({ paused: null });
  };

  private sendLine() {
    if (!this.enabled || this.state.pending) return;
    this.update({ pending: true, paused: null });
    this.queue.push({ kind: "line", text: this.state.line + "\r" });
    void this.drain();
  }

  private interrupt() {
    if (!this.current) return;
    const { controller, timer, kind } = this.current;
    this.current = undefined;
    this.queue = [];
    clearTimeout(timer);
    controller.abort();
    this.update({ pending: false, paused: kind });
  }

  private async drain() {
    if (!this.enabled || this.current || this.state.paused) return;
    const next = this.queue.shift();
    if (!next) return;
    const controller = new AbortController();
    const timer = setTimeout(() => this.interrupt(), 15_000);
    this.current = { controller, timer, kind: next.kind };
    try {
      await this.write(next.text, controller.signal);
    } catch {
      if (!controller.signal.aborted) this.interrupt();
      return;
    }
    // A late response from a detached or timed-out request cannot acknowledge
    // a new attempt, even if it contains exactly the same text.
    if (controller.signal.aborted) return;
    clearTimeout(timer);
    this.current = undefined;
    if (next.kind === "line") this.update({ line: "", pending: false });
    this.onDelivered?.();
    void this.drain();
  }
}
