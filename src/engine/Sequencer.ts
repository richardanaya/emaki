/**
 * A tiny cancellation-aware scheduler for scripted game actions.
 *
 * The engine's story beats are authored in JSON and each beat can take real time
 * (a line of dialogue waits for the player, a walk waits for arrival, `wait` waits
 * for a timer). Rather than wiring every beat together with callbacks by hand, the
 * action runner turns a list into an async sequence driven by this class.
 *
 * A `ScriptContext` is one running sequence. Starting a new sequence cancels the
 * old one — that is what makes "click somewhere else while a character is talking"
 * feel right instead of leaving two stories interleaved.
 */

export interface Timer {
  /** Seconds left before the waiting step resumes. */
  remaining: number;
  done: () => void;
}

export interface ScriptContext {
  readonly id: number;
  cancelled: boolean;
  /** Timers owned by this sequence; cleared on cancel. */
  timers: Set<Timer>;
  /** Resolvers waiting on something external (a promise race); woken on cancel. */
  wakers: Set<() => void>;
  /** Resolves the moment the sequence is cancelled. */
  onCancel: Promise<void>;
  /** Internal: resolves `onCancel`. */
  signalCancel: () => void;
}

export class Sequencer {
  private seq = 0;
  private live = new Set<ScriptContext>();
  private framesAlive = 0;

  /** Start a sequence, cancelling any that are still running. */
  begin(): ScriptContext {
    this.cancelAll();
    let signalCancel: () => void = () => {};
    const onCancel = new Promise<void>((resolve) => {
      signalCancel = resolve;
    });
    const ctx: ScriptContext = {
      id: ++this.seq,
      cancelled: false,
      timers: new Set(),
      wakers: new Set(),
      onCancel,
      signalCancel
    };
    this.live.add(ctx);
    return ctx;
  }

  /** True while any sequence is still running. */
  get active(): boolean {
    return this.live.size > 0;
  }

  /** Total frames ticked; QA harnesses use this to know the app is alive. */
  get frames(): number {
    return this.framesAlive;
  }

  cancel(ctx: ScriptContext): void {
    if (ctx.cancelled) return;
    ctx.cancelled = true;
    for (const timer of Array.from(ctx.timers)) timer.done();
    ctx.timers.clear();
    for (const wake of Array.from(ctx.wakers)) wake();
    ctx.wakers.clear();
    ctx.signalCancel();
    this.live.delete(ctx);
  }

  cancelAll(): void {
    for (const ctx of Array.from(this.live)) this.cancel(ctx);
  }

  /** Advance every sleep timer. Call once per frame with the frame delta. */
  tick(dt: number): void {
    this.framesAlive++;
    for (const ctx of Array.from(this.live)) {
      for (const timer of Array.from(ctx.timers)) {
        timer.remaining -= dt;
        if (timer.remaining <= 0) {
          ctx.timers.delete(timer);
          timer.done();
        }
      }
    }
  }

  /** Resolve after `seconds`, or immediately if the sequence is cancelled. */
  sleep(ctx: ScriptContext, seconds: number): Promise<void> {
    if (ctx.cancelled || seconds <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer: Timer = {
        remaining: seconds,
        done: () => {
          ctx.timers.delete(timer);
          resolve();
        }
      };
      ctx.timers.add(timer);
    });
  }

  /**
   * Await an external promise, but give up the moment the sequence is cancelled so
   * a stale beat can never keep the next one from starting.
   */
  async guard<T>(ctx: ScriptContext, promise: Promise<T>): Promise<T | undefined> {
    if (ctx.cancelled) return undefined;
    const abort = new Promise<undefined>((resolve) => {
      const wake = () => {
        ctx.wakers.delete(wake);
        resolve(undefined);
      };
      ctx.wakers.add(wake);
    });
    return (await Promise.race([promise, abort])) as T | undefined;
  }

  /** Run `steps` in order, stopping as soon as the sequence is cancelled. */
  async each<S>(
    ctx: ScriptContext,
    steps: readonly S[],
    step: (item: S, ctx: ScriptContext) => Promise<void> | void
  ): Promise<void> {
    for (const item of steps) {
      if (ctx.cancelled) return;
      await step(item, ctx);
    }
  }
}
