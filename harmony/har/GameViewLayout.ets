export interface GPLayoutInsets { left: number; top: number; right: number; bottom: number; }
export interface GPLayoutOptions { safeInsets?: GPLayoutInsets; autoScale?: number; inputEnabled?: boolean; }
export interface GPLayoutSize { width: number; height: number; }
export interface GPLayoutRect { x: number; y: number; width: number; height: number; }
export interface GPLayoutRequest { version: number; revision: number; surface: number; viewSize: GPLayoutSize;
  safeInsets: GPLayoutInsets; autoScale: number; inputEnabled: boolean; }
export interface GPLayoutResult { version: number; revision: number; surface: number; status: string; reason: string;
  viewSize?: GPLayoutSize; safeRect?: GPLayoutRect; contentRect?: GPLayoutRect; inputRegions?: GPLayoutRect[];
  scale?: number; autoScale?: number; inputEnabled?: boolean; }
export type GPLayoutCompletion = (resultJson: string) => void;

/** One transaction stream per controller; ArkUI measures vp without resizing the XComponent. */
export class GPLayoutState {
  private options?: GPLayoutOptions;
  private revision: number = 0;
  private surface: number = 1;
  private width: number = 0;
  private height: number = 0;
  private ready: boolean = false;
  private capable: boolean = false;
  private visible: boolean = true;
  private closed: boolean = false;
  private safe: GPLayoutInsets = { left: 0, top: 0, right: 0, bottom: 0 };
  private completion?: GPLayoutCompletion;
  private sent?: GPLayoutRequest;
  private result: GPLayoutResult = { version: 1, revision: 0, surface: 1, status: 'pending', reason: 'not_configured' };
  send?: (request: GPLayoutRequest) => void;
  changed?: GPLayoutCompletion;
  inputChanged?: (regions: GPLayoutRect[]) => void;
  get configured(): boolean { return this.options !== undefined; }
  get usesProtocol(): boolean { return this.configured && this.ready && this.capable; }
  conflict(): void { if (!this.closed) this.changed?.(JSON.stringify(this.status('rejected', 'invalid_state'))); }
  loadingInsets(): GPLayoutInsets {
    const safe = this.options?.safeInsets ?? { left: 0, top: 0, right: 0, bottom: 0 };
    return { left: Math.max(safe.left, this.safe.left), top: Math.max(safe.top, this.safe.top),
      right: Math.max(safe.right, this.safe.right), bottom: Math.max(safe.bottom, this.safe.bottom) };
  }
  snapshot(): string { return JSON.stringify(this.result); }
  update(options: GPLayoutOptions, completion?: GPLayoutCompletion): boolean {
    const safe = options?.safeInsets ?? { left: 0, top: 0, right: 0, bottom: 0 };
    const auto = options?.autoScale ?? 0; const input = options?.inputEnabled ?? true;
    if (this.closed || !options || typeof options !== 'object' || Array.isArray(options) || options.safeInsets === null || ![safe.left, safe.top, safe.right, safe.bottom].every((n: number): boolean => typeof n === 'number' && Number.isFinite(n) && n >= 0) ||
      (auto !== 0 && auto !== 1) || typeof input !== 'boolean') {
      completion?.(JSON.stringify(this.status('rejected', this.closed ? 'invalid_state' : 'invalid_argument'))); return false;
    }
    const old = this.completion; const superseded = this.status('superseded', 'replaced');
    this.options = { safeInsets: { left: safe.left, top: safe.top, right: safe.right, bottom: safe.bottom }, autoScale: auto, inputEnabled: input };
    this.completion = completion; this.revision++; this.sent = undefined; const revision = this.revision;
    old?.(JSON.stringify(superseded));
    if (!this.closed && revision === this.revision) this.apply();
    return true;
  }
  measure(width: number, height: number, safe: GPLayoutInsets): void {
    if (![width, height].every((n: number): boolean => Number.isFinite(n) && n >= 0)) return;
    if (width === this.width && height === this.height && JSON.stringify(safe) === JSON.stringify(this.safe)) return;
    this.width = width; this.height = height; this.safe = safe; this.invalidateSurface();
  }
  invalidateSurface(): void { this.surface++; this.sent = undefined; if (this.options) { this.revision++; this.apply(); } }
  capability(version: number): void { if (!this.ready) this.capable = version === 1; }
  sceneReady(): void { this.ready = true; this.apply(); }
  visibility(value: boolean): void { if (value === this.visible) return; this.visible = value; this.sent = undefined; if (this.options) { this.revision++; this.apply(); } }
  private status(status: string, reason: string): GPLayoutResult { return { version: 1, revision: this.revision, surface: this.surface, status: status, reason: reason }; }
  private publish(result: GPLayoutResult, terminal: boolean): void {
    if (this.closed) return; this.result = result;
    this.inputChanged?.(this.usesProtocol && result.status === 'applied' ? (result.inputRegions ?? []) : []);
    const callback = terminal ? this.completion : undefined; if (terminal) this.completion = undefined;
    this.changed?.(JSON.stringify(result)); if (!this.closed) callback?.(JSON.stringify(result));
  }
  private apply(): void {
    if (this.closed || !this.options) return;
    if (this.ready && !this.capable) { this.publish(this.status('unsupported', 'layout_protocol_unavailable'), true); return; }
    if (this.sent && this.sent.revision === this.revision && this.sent.surface === this.surface && this.visible) return;
    const revision = this.revision;
    this.publish(this.status('pending', this.visible ? 'awaiting_frame' : 'background'), false);
    if (revision !== this.revision || this.closed || !this.ready || !this.visible || this.width <= 0 || this.height <= 0 || !this.send) return;
    const safe = this.options.safeInsets!;
    const request: GPLayoutRequest = { version: 1, revision: revision, surface: this.surface, viewSize: { width: this.width, height: this.height },
      safeInsets: { left: Math.max(safe.left, this.safe.left), top: Math.max(safe.top, this.safe.top),
        right: Math.max(safe.right, this.safe.right), bottom: Math.max(safe.bottom, this.safe.bottom) },
      autoScale: this.options.autoScale!, inputEnabled: this.options.inputEnabled! };
    this.sent = request; this.send(request);
  }
  acknowledge(result: GPLayoutResult): void {
    if (!this.matches(result)) return;
    if (!this.validResult(result)) { this.publish(this.status('rejected', 'invalid_layout_result'), true); return; }
    this.publish(result, true);
  }
  private finite(value: number | undefined): boolean { return typeof value === 'number' && Number.isFinite(value); }
  private rect(value?: GPLayoutRect): boolean {
    return !!value &&
      this.finite(value.x) && this.finite(value.y) && this.finite(value.width) && this.finite(value.height) && value.width >= 0 && value.height >= 0;
  }
  validResult(result: GPLayoutResult): boolean {
    const request = this.sent;
    if (!request || !result || result.version !== 1 || (result.status !== 'applied' && result.status !== 'insufficient_space') ||
      typeof result.reason !== 'string' || result.autoScale !== request.autoScale || typeof result.inputEnabled !== 'boolean' ||
      !result.viewSize || result.viewSize.width !== request.viewSize.width || result.viewSize.height !== request.viewSize.height ||
      !this.rect(result.safeRect) || !this.rect(result.contentRect) || !this.finite(result.scale) || result.scale! <= 0 || !Array.isArray(result.inputRegions)) return false;
    if ((!request.inputEnabled || result.status === 'insufficient_space') && result.inputEnabled) return false;
    if (!result.inputEnabled && result.inputRegions!.length > 0) return false;
    return result.inputRegions!.every((r: GPLayoutRect): boolean => this.rect(r) && r.x >= -1e-6 && r.y >= -1e-6 &&
      r.x + r.width <= request.viewSize.width + 1e-6 && r.y + r.height <= request.viewSize.height + 1e-6);
  }
  matches(result: GPLayoutResult): boolean { return !this.closed && this.visible && this.result.status === 'pending' && this.usesProtocol && !!this.sent && !!result && result.revision === this.revision && result.surface === this.surface; }
  accepts(x: number, y: number): boolean {
    if (!this.usesProtocol) return true;
    return this.visible && this.result.status === 'applied' && !!this.result.inputRegions?.some((r: GPLayoutRect): boolean =>
      x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height);
  }
  close(): void { this.inputChanged?.([]); this.closed = true; this.sent = undefined; this.completion = undefined; this.send = undefined; this.changed = undefined; this.inputChanged = undefined; }
}
