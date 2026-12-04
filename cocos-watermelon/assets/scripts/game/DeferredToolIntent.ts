export type DeferredToolKind = "shake" | "remove";
export interface ToolIntentScope {
  session: object;
  connectionGeneration: number;
  userId: string;
  roomId: string;
  matchId: string;
}
export interface DeferredToolChoice<T> {
  readonly scope: ToolIntentScope;
  readonly kind: DeferredToolKind;
  readonly afterDropOperationId: string;
  readonly deadline: number;
  target: T | null;
}
interface DropDependency {
  scope: ToolIntentScope;
  operationId: string;
  outcome: "pending" | "accepted";
}
function sameScope(a: ToolIntentScope, b: ToolIntentScope): boolean {
  return a.session === b.session && a.connectionGeneration === b.connectionGeneration &&
    a.userId === b.userId && a.roomId === b.roomId && a.matchId === b.matchId;
}

/** A single, disposable local intention. Only NetworkSession creates durable commands. */
export class DeferredToolIntent<T> {
  private drop: DropDependency | null = null;
  private choice: DeferredToolChoice<T> | null = null;
  get current(): DeferredToolChoice<T> | null { return this.choice; }
  get canFlush(): boolean {
    return !!this.choice && (!this.choice.afterDropOperationId || !!this.drop && this.drop.outcome === "accepted" &&
      this.choice.afterDropOperationId === this.drop.operationId && sameScope(this.choice.scope, this.drop.scope));
  }
  noteDrop(scope: ToolIntentScope, operationId: string): void {
    if (!operationId || (this.drop?.operationId === operationId && sameScope(this.drop.scope, scope))) return;
    this.choice = null;
    this.drop = { scope: { ...scope }, operationId, outcome: "pending" };
  }
  resolveDrop(scope: ToolIntentScope, operationId: string, outcome: "accepted" | "rejected"): boolean {
    if (!this.drop || this.drop.operationId !== operationId || !sameScope(this.drop.scope, scope)) return false;
    if (outcome === "accepted") { this.drop.outcome = outcome; return false; }
    const cancelled = !!this.choice;
    this.clear(); return cancelled;
  }
  canQueue(scope: ToolIntentScope, waitForProof = false): boolean {
    return this.drop ? sameScope(this.drop.scope, scope) : waitForProof;
  }
  offer(kind: DeferredToolKind, scope: ToolIntentScope, now: number, waitForProof = false): "queued" | "cancelled" | "unavailable" {
    if (!Number.isFinite(now) || !this.canQueue(scope, waitForProof)) return "unavailable";
    if (this.choice?.kind === kind) { this.choice = null; return "cancelled"; }
    this.choice = { scope: { ...scope }, kind, afterDropOperationId: this.drop?.operationId ?? "",
      deadline: now + 5000, target: null };
    return "queued";
  }
  select(target: T): boolean {
    if (this.choice?.kind !== "remove") return false;
    this.choice.target = target; return true;
  }
  reconcile(scope: ToolIntentScope | null, now: number): "none" | "valid" | "expired" | "invalid" {
    if (!scope || (this.drop && !sameScope(this.drop.scope, scope)) ||
      (this.choice && !sameScope(this.choice.scope, scope))) {
      const hadChoice = !!this.choice; this.clear(); return hadChoice ? "invalid" : "none";
    }
    if (!this.choice) return "none";
    if (!Number.isFinite(now) || now >= this.choice.deadline) { this.choice = null; return "expired"; }
    return "valid";
  }
  /** Clear before calling command(): its synchronous callbacks cannot submit the choice twice. */
  consume(): DeferredToolChoice<T> | null {
    const current = this.choice; this.clear(); return current;
  }
  finishProof(): void { if (!this.choice) this.drop = null; }
  clear(): void { this.choice = null; this.drop = null; }
}
