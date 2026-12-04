/** Fixed presentation resources. Their contents never participate in game rules. */
export type AppearanceSlot = `fruit:${number}` | "background" | "frame";
export interface AppearanceLease<T> { value: T; release(): void; }
export const APPEARANCE_RESOURCES: ReadonlyArray<{slot: AppearanceSlot; path: string}> = [
  ...Array.from({length: 11}, (_, level) => ({slot: `fruit:${level}` as AppearanceSlot, path: `appearance/garden/fruit-${level}`})),
  {slot: "background", path: "appearance/garden/background"},
  {slot: "frame", path: "appearance/garden/frame"},
];

/** Load the complete default art once; destruction also releases late results. */
export class FixedAppearance<T> {
  readonly assets = new Map<AppearanceSlot, T>();
  private leases: AppearanceLease<T>[] = [];
  private disposed = false;
  private pending?: Promise<boolean>;
  constructor(private readonly loadImage: (path: string) => Promise<AppearanceLease<T>>) {}

  load(progress?: (completed: number, total: number) => void): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false);
    if (this.assets.size === APPEARANCE_RESOURCES.length) return Promise.resolve(true);
    if (!this.pending) this.pending = this.loadAll(progress).then(
      loaded => { this.pending = undefined; return loaded; },
      error => { this.pending = undefined; throw error; },
    );
    return this.pending;
  }
  private async loadAll(progress?: (completed: number, total: number) => void): Promise<boolean> {
    let completed = 0;
    const results = await Promise.all(APPEARANCE_RESOURCES.map(async resource => {
      try {
        const lease = await this.loadImage(resource.path);
        if (this.disposed) { lease.release(); return {ok: true as const, resource, value: lease.value}; }
        this.leases.push(lease); completed++;
        try { progress?.(completed, APPEARANCE_RESOURCES.length); } catch { /* presentation observer only */ }
        return {ok: true as const, resource, value: lease.value};
      } catch (error) { return {ok: false as const, error}; }
    }));
    if (this.disposed) return false;
    const failed = results.find(result => !result.ok);
    if (failed && !failed.ok) { this.release(); throw failed.error; }
    for (const result of results) if (result.ok) this.assets.set(result.resource.slot, result.value);
    return true;
  }
  private release(): void {
    for (const lease of this.leases.splice(0)) lease.release();
    this.assets.clear();
  }
  dispose(): void { this.disposed = true; this.release(); }
}
