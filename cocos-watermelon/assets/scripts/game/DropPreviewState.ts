export interface HeldDropPreview {
  readonly operationId: string;
  readonly level: number;
  readonly x: number;
  accepted: boolean;
}

/** Local artwork held only while the durable request outcome is unknown. */
export class DropPreviewState {
  held: HeldDropPreview | null = null;

  submit(operationId: string, level: number, x: number): void {
    // Retries reuse the original artwork and position. Never replace a pending
    // fruit with the next fruit after the authoritative sequence has advanced.
    if (!this.held) this.held = { operationId, level, x, accepted: false };
  }

  resolve(operationId: string, outcome: "accepted" | "rejected"): void {
    if (this.held?.operationId !== operationId) return;
    // Artwork playback has its own clock. A committed request must not keep
    // the next authority-allowed drop locked until its animation is displayed.
    this.held = null;
  }

  displayed(operationId: string | undefined): void {
    if (operationId && this.held?.operationId === operationId) this.held = null;
  }

  reconcileReset(state: { presentationReset: boolean; lastDropOperationId?: string; lastDropTick?: number },
    displayed: { isCaughtUp: boolean; displayedTick: number }): void {
    // Consume the reset at the receive boundary. A newer ordinary state may
    // replace it before the renderer's next update, without replaying its drop.
    if (state.presentationReset && displayed.isCaughtUp)
      this.restoreDisplayed(state.lastDropOperationId, state.lastDropTick, displayed.displayedTick);
  }

  restoreDisplayed(operationId: string | undefined, tick: number | undefined, displayedTick: number): void {
    // A presentation reset deliberately omits old animations. Its committed
    // last-drop marker can release the artwork even if the fruit has merged.
    if (tick !== undefined && Number.isFinite(tick) && displayedTick >= tick)
      this.displayed(operationId);
  }

  clear(): void { this.held = null; }
}
