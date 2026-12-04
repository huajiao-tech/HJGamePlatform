import { FRUITS, PHYSICS, POWERUPS, RULES_VERSION, WORLD, FruitBody, PendingRemoval, RoundEvent, RoundPhase, RoundResult } from "./config";

const END_REASONS = ["spill", "capacity", "idle", "disconnected", "left"];
const OPERATION_ID = /^[a-zA-Z0-9_-]{1,80}$/;
// This qualification reads poses within the entire fixed tick. Allow its
// configured static-speed displacement plus both contact correction margins;
// a two-body support gap can contain both corrections. Hard collision slop
// remains unchanged, and only actual normal impulses fund the friction torque.
const STATIC_CONTACT_MOTION = PHYSICS.staticContactSpeed * WORLD.fixedStep + 2 * PHYSICS.contactSlop;
const STATIC_CONTACT_SKIN = 2 * STATIC_CONTACT_MOTION + PHYSICS.contactSlop;
const SUBSTEP_DT = WORLD.fixedStep / WORLD.substeps;
const LINEAR_RETENTION = Math.exp(-PHYSICS.linearDamping * SUBSTEP_DT);
const ANGULAR_RETENTION = Math.exp(-PHYSICS.angularDamping * SUBSTEP_DT);
// Keep each original expression/order: the pair and support inertia formulas
// are intentionally separate rather than algebraically simplifying either one.
const BODY_COEFFICIENTS = FRUITS.map(({ radius }) => {
  const squared = radius * radius, inverseMass = 1 / squared;
  return { radius, squared, inverseMass, inverseInertia: 2 * inverseMass / squared,
    supportInverseInertia: 2 / radius ** 4 };
});
const CANDIDATE_SLACK = 8;
const MAX_CANDIDATE_POSITION = 1e6;
const PAIR_WORDS = Math.ceil(WORLD.maxFruits / 32);
const PAIR_COEFFICIENTS = BODY_COEFFICIENTS.map(a => BODY_COEFFICIENTS.map(b => {
  const reach = a.radius + b.radius, sum = a.inverseMass + b.inverseMass;
  return { reach, reachSquared: reach * reach, candidateReach: reach + STATIC_CONTACT_SKIN + 2 * CANDIDATE_SLACK + 1e-6,
    skinSquared: (reach + STATIC_CONTACT_SKIN) ** 2, sum,
    tangentMass: sum + a.radius * a.radius * a.inverseInertia + b.radius * b.radius * b.inverseInertia,
    rollingRadius: a.radius * b.radius / (a.radius + b.radius) };
}));

interface ContactLoad {
  a: FruitBody | null;
  b: FruitBody | null;
  impulse: number;
  /** Impulse-weighted contact normal from a to b, captured when load acts. */
  normalX: number;
  normalY: number;
}
interface SupportContact { id: number; nx: number; ny: number; impulse: number }

// Broad phase only: every accepted pair still enters the original solver in
// (i,j) order. Query bounds include the support skin, not just the hard circle radius.
// The grid is rebuilt after merges/walls and updated after pair corrections.
// None of these temporary values enter a checkpoint.
class ContactGrid {
  private readonly cells = new Map<number, Uint32Array>();
  private readonly pool: Uint32Array[] = [];
  private used = 0;
  private maxRadius = 0;
  private words = 0;
  private left = 0;
  private right = -1;
  private bottom = 0;
  private top = -1;
  private readonly positions: number[] = [];
  readonly candidates = new Uint32Array(Math.ceil(WORLD.maxFruits / 32));
  rebuild(fruits: FruitBody[]): void {
    this.cells.clear(); this.used = 0; this.maxRadius = 0; this.words = Math.ceil(fruits.length / 32);
    for (let i = 0; i < fruits.length; i++) {
      this.maxRadius = Math.max(this.maxRadius, FRUITS[fruits[i].level].radius);
      this.update(i, fruits[i], true);
    }
  }
  update(index: number, body: FruitBody, fresh = false): void {
    const x = Math.floor(body.x / 64), y = Math.floor(body.y / 64), key = x * 1048576 + y;
    const word = index >>> 5, bit = 1 << (index & 31);
    if (!fresh && this.positions[index] === key) return;
    if (!fresh) this.cells.get(this.positions[index])![word] &= ~bit;
    this.positions[index] = key;
    let cell = this.cells.get(key);
    if (!cell) {
      cell = this.pool[this.used] || (this.pool[this.used] = new Uint32Array(this.candidates.length));
      this.used++; cell.fill(0); this.cells.set(key, cell);
    }
    cell[word] |= bit;
  }
  query(body: FruitBody, fresh = false): void {
    const reach = FRUITS[body.level].radius + this.maxRadius + STATIC_CONTACT_SKIN;
    const left = Math.floor((body.x - reach) / 64), right = Math.floor((body.x + reach) / 64);
    const bottom = Math.floor((body.y - reach) / 64), top = Math.floor((body.y + reach) / 64);
    if (!fresh && left === this.left && right === this.right && bottom === this.bottom && top === this.top) return;
    this.left = left; this.right = right; this.bottom = bottom; this.top = top;
    const out = this.candidates; out.fill(0);
    // Checkpoints allow finite coordinates outside the ordinary board. At
    // extreme magnitudes use all pairs, avoiding unsafe integer cell traversal.
    if (Math.max(Math.abs(left), Math.abs(right), Math.abs(bottom), Math.abs(top)) > 524287 ||
        !Number.isFinite(left + right + bottom + top)) { out.fill(0xffffffff); return; }
    for (let x = left; x <= right; x++) for (let y = bottom; y <= top; y++) {
      const cell = this.cells.get(x * 1048576 + y);
      if (cell) for (let w = 0; w < this.words; w++) out[w] |= cell[w];
    }
  }
}

/** Trusted server checkpoint. Never accepted from a game client. */
export interface SimulationState extends RoundResult {
  schema: 3;
  phase: RoundPhase;
  fruits: FruitBody[];
  currentLevel: number;
  nextLevel: number;
  randomState: number;
  nextId: number;
  nextDropTick: number;
  shakeRemaining: number;
  removeRemaining: number;
  shakeUntilTick: number;
  shakeProtected: boolean;
  pendingRemoval: PendingRemoval | null;
  endReason: string | null;
  comboCount: number;
  lastMergeTick: number;
}

/** Local, fixed-step circle solver. No Cocos objects, wall clock, storage or network. */
export class WatermelonSimulation {
  readonly seed: number;
  readonly fruits: FruitBody[] = [];
  phase: RoundPhase = "playing";
  score = 0;
  ticks = 0;
  drops = 0;
  highestLevel = 0;
  watermelons = 0;
  currentLevel: number;
  nextLevel: number;
  shakeRemaining: number = POWERUPS.usesPerRound;
  removeRemaining: number = POWERUPS.usesPerRound;
  shakeUntilTick = 0;
  shakeProtected = false;
  pendingRemoval: PendingRemoval | null = null;
  endReason: string | null = null;
  comboCount = 0;
  lastMergeTick = -181;
  private randomState: number;
  private nextId = 1;
  private nextDropTick = 0;
  private events: RoundEvent[] = [];
  private readonly impactCandidates = new Map<number, Extract<RoundEvent, { type: "impact" }>>();
  private readonly impactStartVx = new Map<number, number>();
  private readonly impactStartVy = new Map<number, number>();
  private readonly impactMovers = new Set<number>();
  private readonly contactStartX = new Map<number, number>();
  private readonly contactStartY = new Map<number, number>();
  private readonly contactLoads = new Map<number, ContactLoad>();
  private readonly floorLoads = new Map<number, number>();
  private readonly wallLoads = new Map<number, { nx: number; ny: number; impulse: number }>();
  private readonly innerWallBodies = new Set<number>();
  private readonly innerFloorBodies = new Set<number>();
  private readonly mergeConsumed = new Set<number>();
  private readonly mergeCreated: FruitBody[] = [];
  private readonly impactScratch: Extract<RoundEvent, { type: "impact" }>[] = [];
  private readonly contactPool: ContactLoad[] = [];
  private contactPoolUsed = 0;
  private readonly wallPool: { nx: number; ny: number; impulse: number }[] = [];
  private wallPoolUsed = 0;
  private readonly supportStationary = new Set<number>();
  private readonly supportGrounded = new Set<number>();
  private readonly supportContacts = new Map<number, SupportContact[]>();
  private readonly supportLoads = new Map<number, number>();
  private readonly supportQueue: number[] = [];
  private readonly supportListPool: SupportContact[][] = [];
  private readonly supportRowPool: SupportContact[] = [];
  private supportListsUsed = 0;
  private supportRowsUsed = 0;
  private solvingContacts = false;
  private readonly contactGrid = new ContactGrid();
  private readonly pairCandidates = new Uint32Array(WORLD.maxFruits * PAIR_WORDS);
  private readonly candidateX = new Float64Array(WORLD.maxFruits);
  private readonly candidateY = new Float64Array(WORLD.maxFruits);
  private candidatesValid = false;
  private readonly candidateIDs = new Float64Array(WORLD.maxFruits);
  private candidateCount = 0;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.randomState = this.seed || 0x6d2b79f5;
    this.currentLevel = this.rollFruit();
    this.nextLevel = this.rollFruit();
  }

  get time(): number { return this.ticks * WORLD.fixedStep; }
  get isShaking(): boolean { return this.phase === "playing" && this.ticks < this.shakeUntilTick; }
  get canDrop(): boolean { return this.phase === "playing" && !this.isShaking && !this.pendingRemoval && this.ticks >= this.nextDropTick; }

  clampDropX(x: number): number {
    const radius = FRUITS[this.currentLevel].radius;
    return Math.max(radius, Math.min(WORLD.width - radius, x));
  }

  drop(x: number): boolean {
    if (!this.canDrop || !Number.isFinite(x)) return false;
    if (this.fruits.length >= WORLD.maxFruits) { this.finish("capacity"); return false; }
    const body = this.makeBody(this.currentLevel, this.clampDropX(x), WORLD.spawnY);
    // Only an accepted new drop releases the rescue. Failed actions and an
    // operation receipt replay never enter this branch.
    this.shakeProtected = false;
    this.fruits.push(body);
    this.drops++;
    this.highestLevel = Math.max(this.highestLevel, body.level);
    this.currentLevel = this.nextLevel;
    this.nextLevel = this.rollFruit();
    this.nextDropTick = this.ticks + Math.ceil(WORLD.dropCooldown / WORLD.fixedStep);
    this.events.push({ type: "drop", id: body.id });
    return true;
  }

  shake(): boolean {
    if (this.phase !== "playing" || this.isShaking || this.pendingRemoval || this.shakeRemaining === 0 || !this.fruits.length) return false;
    this.shakeRemaining--;
    this.shakeUntilTick = this.ticks + POWERUPS.shakeTicks;
    this.shakeProtected = true;
    this.events.push({ type: "shake", untilTick: this.shakeUntilTick });
    return true;
  }

  removeFruit(id: number, operationId: string): boolean {
    if (this.phase !== "playing" || this.isShaking || this.pendingRemoval || this.removeRemaining === 0 ||
      !Number.isSafeInteger(id) || id <= 0 || typeof operationId !== "string" || !OPERATION_ID.test(operationId) ||
      !this.fruits.some(body => body.id === id)) return false;
    this.removeRemaining--;
    this.pendingRemoval = { id, operationId, startedTick: this.ticks, impactTick: this.ticks + POWERUPS.removeWindupTicks };
    this.events.push({ type: "remove_start", ...this.pendingRemoval });
    return true;
  }

  pause(): void { if (this.phase === "playing") this.phase = "paused"; }
  resume(): void { if (this.phase === "paused") this.phase = "playing"; }

  step(): void {
    if (this.phase !== "playing") return;
    this.impactCandidates.clear();
    // The action is a 0.3s lift, 1.6s inertial rattle, then a 0.3s return.
    // Each four-part +,-,-,+ cycle has no ideal net horizontal drift.
    const shakingTick = this.ticks - (this.shakeUntilTick - POWERUPS.shakeTicks);
    const activeTick = shakingTick - POWERUPS.shakeLiftTicks;
    const active = this.isShaking && activeTick >= 0 && activeTick < POWERUPS.shakeActiveTicks;
    const section = Math.floor(activeTick / POWERUPS.shakeDirectionTicks) % 4;
    const horizontalAcceleration = active ? POWERUPS.shakeAcceleration * (section === 0 || section === 3 ? 1 : -1) : 0;
    if (active && activeTick === 0) for (const body of this.fruits) body.vy += POWERUPS.shakeLiftVelocity;
    this.impactStartVx.clear();
    this.impactStartVy.clear();
    this.impactMovers.clear();
    this.contactStartX.clear();
    this.contactStartY.clear();
    this.clearContactLoads();
    for (const body of this.fruits) {
      this.impactStartVx.set(body.id, body.vx);
      this.impactStartVy.set(body.id, body.vy);
      if (Math.abs(body.vx) + Math.abs(body.vy) >= PHYSICS.impactThreshold / 2) this.impactMovers.add(body.id);
      this.contactStartX.set(body.id, body.x);
      this.contactStartY.set(body.id, body.y);
    }
    this.breakAxialSupports();
    this.ticks++;
    const dt = SUBSTEP_DT;
    const linearRetention = LINEAR_RETENTION;
    const angularRetention = ANGULAR_RETENTION;
    if (this.candidatesValid) {
      if (this.candidateCount !== this.fruits.length) this.candidatesValid = false;
      else for (let i = 0; i < this.fruits.length; i++) {
        if (this.candidateIDs[i] === this.fruits[i].id) continue;
        this.candidatesValid = false;
        break;
      }
    }
    for (let substep = 0; substep < WORLD.substeps; substep++) {
      // A positional pair correction or a newly expanded merge can cross a
      // zero-thickness segment. Remember its interior side before integration,
      // rather than choosing the opposite face from the penetrated position.
      // These sets are rebuilt inside every step, so checkpoints need no new
      // collision history and save/restore keeps exactly the same trajectory.
      this.solvingContacts = true;
      this.clearContactLoads();
      this.floorLoads.clear();
      this.wallLoads.clear();
      this.wallPoolUsed = 0;
      this.innerWallBodies.clear();
      this.innerFloorBodies.clear();
      for (const body of this.fruits) {
        if (this.insideWalls(body)) this.innerWallBodies.add(body.id);
        if (this.aboveFloor(body)) this.innerFloorBodies.add(body.id);
      }
      for (const body of this.fruits) {
        body.vx += horizontalAcceleration * dt;
        body.vy -= WORLD.gravity * dt;
        body.vx *= linearRetention;
        body.vy *= linearRetention;
        body.angularVelocity *= angularRetention;
        body.x += body.vx * dt;
        body.y += body.vy * dt;
        body.angle = (body.angle + body.angularVelocity * dt) % (Math.PI * 2);
      }
      const beforeMerge = this.fruits.length;
      this.mergeContacts();
      if (beforeMerge !== this.fruits.length) this.candidatesValid = false;
      if (this.fruits.length >= 24 && this.fruits.length < 60) {
        if (this.candidatesValid) {
          for (let i = 0; i < this.fruits.length; i++) {
            if (!this.outsideCandidateSlack(i, this.fruits[i])) continue;
            this.candidatesValid = false;
            break;
          }
        }
        if (!this.candidatesValid) this.candidatesValid = this.buildPairCandidates();
      }
      for (let iteration = 0; iteration < WORLD.solverIterations; iteration++) {
        if (this.fruits.length >= 60) this.resolveGridPairs();
        else {
          const fruits = this.fruits, count = fruits.length;
          for (let i = 0; i < count; i++) {
            const a = fruits[i], row = i * WORLD.maxFruits, coefficients = PAIR_COEFFICIENTS[a.level];
            for (let j = i + 1; j < count; j++) {
              if (this.candidatesValid) {
                const word = j >>> 5;
                const bits = this.pairCandidates[i * PAIR_WORDS + word] & (0xffffffff << (j & 31));
                if (!bits) { j = (word + 1) * 32 - 1; continue; }
                j = word * 32 + 31 - Math.clz32(bits & -bits);
              }
              const b = fruits[j], pair = coefficients[b.level];
              const dx = b.x - a.x, dy = b.y - a.y, distanceSquared = dx * dx + dy * dy;
              // Query current poses in original order. The support skin is part
              // of the bound; unordered/NaN distances still enter the solver.
              if (distanceSquared > pair.skinSquared) continue;
              this.solveContact(a, b, row + j, pair, dx, dy, distanceSquared);
              // Continue from the very next pair in the original order if
              // a correction leaves the bounds of the cached scan.
              if (this.candidatesValid && (this.outsideCandidateSlack(i, a) || this.outsideCandidateSlack(j, b)))
                this.candidatesValid = false;
            }
          }
        }
        for (let i = 0; i < this.fruits.length; i++) {
          const body = this.fruits[i];
          this.resolveWalls(body);
          if (this.candidatesValid && this.outsideCandidateSlack(i, body)) this.candidatesValid = false;
        }
      }
      this.resistStationarySupportedSpin();
    }
    this.solvingContacts = false;
    this.innerWallBodies.clear();
    this.innerFloorBodies.clear();
    this.flushImpacts();
    this.impactStartVx.clear();
    this.impactStartVy.clear();
    this.impactMovers.clear();
    this.contactStartX.clear();
    this.contactStartY.clear();
    this.clearContactLoads();
    this.floorLoads.clear();
    this.wallLoads.clear();
    // This guard must also settle through an ordinary authoritative tick: a
    // rejected 161st drop is deliberately not an accepted action transaction.
    if (this.fruits.length >= WORLD.maxFruits) this.finish("capacity");
    // A high body is legal. Defeat needs an actual side exit descending below
    // the finite rim, and is never evaluated against a hidden height line.
    if (this.phase === "playing" && !this.shakeProtected && this.fruits.some(body =>
      (body.x < 0 || body.x > WORLD.width) && body.y < WORLD.rimY && body.vy < 0)) this.finish("spill");
    if (this.phase === "playing") this.resolvePendingRemoval();
    if (this.phase === "playing") this.settleComboIfReady();
  }

  drainEvents(): RoundEvent[] {
    const events = this.events;
    this.events = [];
    return events;
  }

  result(): RoundResult {
    return { rulesVersion: RULES_VERSION, seed: this.seed, score: this.score,
      highestLevel: this.highestLevel, drops: this.drops, ticks: this.ticks, watermelons: this.watermelons };
  }

  private rollFruit(): number {
    let value = this.randomState;
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    this.randomState = value >>> 0;
    // Only the first five fruits spawn. The full sequence is reproducible for a fixed seed.
    const roll = this.randomState / 0x100000000;
    return roll < 0.26 ? 0 : roll < 0.52 ? 1 : roll < 0.74 ? 2 : roll < 0.9 ? 3 : 4;
  }

  private makeBody(level: number, x: number, y: number): FruitBody {
    return { id: this.nextId++, level, x, y, vx: 0, vy: 0, angle: 0, angularVelocity: 0,
      bornAt: this.time };
  }

  private outsideCandidateSlack(index: number, body: FruitBody): boolean {
    return !(Math.abs(body.x - this.candidateX[index]) <= CANDIDATE_SLACK &&
      Math.abs(body.y - this.candidateY[index]) <= CANDIDATE_SLACK);
  }

  private buildPairCandidates(): boolean {
    const fruits = this.fruits, count = fruits.length;
    for (let i = 0; i < count; i++) {
      const { id, x, y } = fruits[i];
      if (!(Math.abs(x) <= MAX_CANDIDATE_POSITION && Math.abs(y) <= MAX_CANDIDATE_POSITION)) return false;
      this.candidateIDs[i] = id;
      this.candidateX[i] = x;
      this.candidateY[i] = y;
    }
    this.candidateCount = count;
    this.pairCandidates.fill(0, 0, count * PAIR_WORDS);
    // Each body can move by one slack on either axis. Include that distance
    // for both ends of each pair and a rounding margin at the bounded poses.
    for (let i = 0; i < count; i++) {
      const { x, y, level } = fruits[i];
      const row = i * PAIR_WORDS, pairs = PAIR_COEFFICIENTS[level];
      for (let j = i + 1; j < count; j++) {
        const b = fruits[j], reach = pairs[b.level].candidateReach;
        if (Math.abs(b.y - y) > reach || Math.abs(b.x - x) > reach) continue;
        this.pairCandidates[row + (j >>> 5)] |= 1 << (j & 31);
      }
    }
    return true;
  }

  private resolveGridPairs(): void {
    const grid = this.contactGrid;
    grid.rebuild(this.fruits);
    for (let i = 0; i < this.fruits.length; i++) {
      const a = this.fruits[i], row = i * WORLD.maxFruits;
      grid.query(a, true);
      for (let j = i + 1; j < this.fruits.length; j++) {
        const word = j >>> 5, bits = grid.candidates[word] & (0xffffffff << (j & 31));
        if (!bits) { j = (word + 1) * 32 - 1; continue; }
        j = word * 32 + 31 - Math.clz32(bits & -bits);
        if (j >= this.fruits.length) break;
        const b = this.fruits[j], ax = a.x, ay = a.y, bx = b.x, by = b.y;
        this.resolvePair(a, b, row + j);
        if (b.x !== bx || b.y !== by) grid.update(j, b);
        if (a.x !== ax || a.y !== ay) { grid.update(i, a); grid.query(a); }
      }
    }
  }

  private mergeContacts(): void {
    const consumed = this.mergeConsumed, created = this.mergeCreated;
    consumed.clear(); created.length = 0;
    for (let i = 0; i < this.fruits.length; i++) {
      const a = this.fruits[i];
      if (consumed.has(a.id) || a.level === FRUITS.length - 1 || this.time - a.bornAt < WORLD.mergeGrace) continue;
      for (let j = i + 1; j < this.fruits.length; j++) {
        const b = this.fruits[j];
        if (consumed.has(b.id) || b.level !== a.level || this.time - b.bornAt < WORLD.mergeGrace) continue;
        const reach = FRUITS[a.level].radius * 2 + 0.8;
        if ((a.x - b.x) ** 2 + (a.y - b.y) ** 2 > reach ** 2) continue;
        // At the exact quiet-window boundary, finish the old wave before
        // counting a new contact. Ordinary drops/tools do not end a wave.
        this.settleComboIfReady();
        consumed.add(a.id);
        consumed.add(b.id);
        const level = a.level + 1;
        const merged = this.makeBody(level, (a.x + b.x) / 2, (a.y + b.y) / 2);
        merged.vx = (a.vx + b.vx) / 2;
        merged.vy = (a.vy + b.vy) / 2;
        merged.angle = a.angle;
        const oldRadius = FRUITS[a.level].radius;
        const newRadius = FRUITS[level].radius;
        const mass = oldRadius * oldRadius;
        const orbitalSpin = mass * (
          (a.x - merged.x) * (a.vy - merged.vy) - (a.y - merged.y) * (a.vx - merged.vx)
          + (b.x - merged.x) * (b.vy - merged.vy) - (b.y - merged.y) * (b.vx - merged.vx));
        const angularMomentum = 0.5 * mass * mass * (a.angularVelocity + b.angularVelocity) + orbitalSpin;
        merged.angularVelocity = angularMomentum * 2 / (newRadius ** 4);
        this.contactStartX.set(merged.id, merged.x);
        this.contactStartY.set(merged.id, merged.y);
        this.impactStartVx.set(merged.id, ((this.impactStartVx.get(a.id) ?? a.vx) + (this.impactStartVx.get(b.id) ?? b.vx)) / 2);
        this.impactStartVy.set(merged.id, ((this.impactStartVy.get(a.id) ?? a.vy) + (this.impactStartVy.get(b.id) ?? b.vy)) / 2);
        if (Math.abs(this.impactStartVx.get(merged.id)!) + Math.abs(this.impactStartVy.get(merged.id)!) >= PHYSICS.impactThreshold / 2)
          this.impactMovers.add(merged.id);
        if (this.innerWallBodies.has(a.id) && this.innerWallBodies.has(b.id)) this.innerWallBodies.add(merged.id);
        if (this.innerFloorBodies.has(a.id) && this.innerFloorBodies.has(b.id)) this.innerFloorBodies.add(merged.id);
        this.resolveWalls(merged);
        created.push(merged);
        const points = FRUITS[level].points;
        this.score += points;
        this.highestLevel = Math.max(this.highestLevel, level);
        this.events.push({ type: "merge", x: merged.x, y: merged.y, level, points });
        this.comboCount++;
        this.lastMergeTick = this.ticks;
        if (this.comboCount >= 3) this.events.push({ type: "combo", count: this.comboCount, x: merged.x, y: merged.y });
        if (level === FRUITS.length - 1) {
          this.watermelons++;
          this.events.push({ type: "watermelon" });
        }
        break;
      }
    }
    if (consumed.size) {
      let write = 0;
      for (const body of this.fruits) if (!consumed.has(body.id)) this.fruits[write++] = body;
      this.fruits.length = write;
      for (const body of created) this.fruits.push(body);
    }
    consumed.clear(); created.length = 0;
  }

  private resolveWalls(body: FruitBody): void {
    const radius = FRUITS[body.level].radius;
    const innerWalls = this.solvingContacts ? this.innerWallBodies.has(body.id) : this.insideWalls(body);
    const innerFloor = this.solvingContacts ? this.innerFloorBodies.has(body.id) : this.aboveFloor(body);
    if (this.shakeProtected || (innerWalls && body.y <= WORLD.rimY)) {
      // A successful rescue temporarily extends both side walls. It remains
      // until the next accepted drop, including after the visual shake ends.
      if (body.x <= radius + PHYSICS.contactSlop) {
        body.x = Math.max(radius, body.x);
        this.resolveStaticContact(body, 1, 0, PHYSICS.wallFriction, PHYSICS.wallRestitution);
      }
      if (body.x >= WORLD.width - radius - PHYSICS.contactSlop) {
        body.x = Math.min(WORLD.width - radius, body.x);
        this.resolveStaticContact(body, -1, 0, PHYSICS.wallFriction, PHYSICS.wallRestitution);
      }
    } else {
      this.resolveSegment(body, 0, 0, 0, WORLD.rimY, 1, 0, PHYSICS.wallFriction, PHYSICS.wallRestitution);
      this.resolveSegment(body, WORLD.width, 0, WORLD.width, WORLD.rimY, -1, 0, PHYSICS.wallFriction, PHYSICS.wallRestitution);
    }
    if (innerFloor && body.x >= 0 && body.x <= WORLD.width && body.y <= radius + PHYSICS.contactSlop) {
      body.y = Math.max(radius, body.y);
      this.resolveStaticContact(body, 0, 1, PHYSICS.floorFriction, PHYSICS.floorRestitution);
    } else this.resolveSegment(body, 0, 0, WORLD.width, 0, 0, 1, PHYSICS.floorFriction, PHYSICS.floorRestitution);
  }

  private insideWalls(body: FruitBody): boolean {
    return body.x >= 0 && body.x <= WORLD.width && body.y <= WORLD.rimY;
  }

  private aboveFloor(body: FruitBody): boolean {
    return body.x >= 0 && body.x <= WORLD.width && body.y >= 0;
  }

  private resolveSegment(body: FruitBody, ax: number, ay: number, bx: number, by: number,
    fallbackX: number, fallbackY: number, friction: number, restitution: number): void {
    const sx = bx - ax, sy = by - ay;
    const projection = Math.max(0, Math.min(1, ((body.x - ax) * sx + (body.y - ay) * sy) / (sx * sx + sy * sy)));
    const dx = body.x - (ax + sx * projection), dy = body.y - (ay + sy * projection);
    const radius = FRUITS[body.level].radius;
    const distanceSquared = dx * dx + dy * dy;
    if (distanceSquared > (radius + PHYSICS.contactSlop) ** 2) return;
    const distance = Math.sqrt(distanceSquared);
    const nx = distance > 1e-9 ? dx / distance : fallbackX;
    const ny = distance > 1e-9 ? dy / distance : fallbackY;
    const correction = Math.max(0, radius - distance);
    body.x += nx * correction;
    body.y += ny * correction;
    this.resolveStaticContact(body, nx, ny, friction, restitution);
  }

  private resolveStaticContact(body: FruitBody, nx: number, ny: number, friction: number, restitution: number): void {
    const normalVelocity = body.vx * nx + body.vy * ny;
    if (normalVelocity >= 0) return;
    const coefficients = BODY_COEFFICIENTS[body.level], radius = coefficients.radius;
    const inverseMass = coefficients.inverseMass;
    // Solid disk: I = 1/2 m r²; m is proportional to radius².
    const inverseInertia = coefficients.inverseInertia;
    const bounce = normalVelocity < -PHYSICS.bounceThreshold ? restitution : 0;
    const normalImpulse = -(1 + bounce) * normalVelocity / inverseMass;
    if (this.solvingContacts && ny > 0.5 && body.y <= radius + 0.1 && body.x >= 0 && body.x <= WORLD.width)
      this.floorLoads.set(body.id, (this.floorLoads.get(body.id) || 0) + normalImpulse);
    if (this.solvingContacts && Math.abs(nx) > 0.5 && (this.shakeProtected || body.y <= WORLD.rimY) &&
      body.x >= 0 && body.x <= WORLD.width && (body.x <= radius + 0.1 || body.x >= WORLD.width - radius - 0.1)) {
      const wall = this.wallLoads.get(body.id);
      if (wall) wall.impulse += normalImpulse;
      else {
        const row = this.wallPool[this.wallPoolUsed] || (this.wallPool[this.wallPoolUsed] = { nx: 0, ny: 0, impulse: 0 });
        this.wallPoolUsed++;
        row.nx = nx; row.ny = ny; row.impulse = normalImpulse;
        this.wallLoads.set(body.id, row);
      }
    }
    if (!this.solvingContacts || this.impactMovers.has(body.id)) {
      const directApproach = -((this.impactStartVx.get(body.id) ?? body.vx) * nx + (this.impactStartVy.get(body.id) ?? body.vy) * ny);
      const startX = this.contactStartX.get(body.id), startY = this.contactStartY.get(body.id);
      const alreadyTouching = startX !== undefined && startY !== undefined &&
        (startX - (body.x - nx * radius)) ** 2 + (startY - (body.y - ny * radius)) ** 2 <= (radius + 0.1) ** 2;
      if (!alreadyTouching) this.recordImpact(body.id, nx, ny, normalImpulse * inverseMass, directApproach);
    }
    body.vx += normalImpulse * nx * inverseMass;
    body.vy += normalImpulse * ny * inverseMass;
    const tx = -ny, ty = nx;
    const contactSpeed = body.vx * tx + body.vy * ty - body.angularVelocity * radius;
    const limit = friction * normalImpulse;
    const tangentImpulse = Math.max(-limit, Math.min(limit,
      -contactSpeed / (inverseMass + radius * radius * inverseInertia)));
    body.vx += tangentImpulse * tx * inverseMass;
    body.vy += tangentImpulse * ty * inverseMass;
    body.angularVelocity -= tangentImpulse * radius * inverseInertia;
    if (ny === 1) {
      // Resist rolling in proportion to support impulse, not once per solver pass.
      const rollingLimit = PHYSICS.floorRollingResistance * normalImpulse * radius;
      const rollingImpulse = Math.max(-rollingLimit, Math.min(rollingLimit, -body.angularVelocity / inverseInertia));
      body.angularVelocity += rollingImpulse * inverseInertia;
    }
  }

  private resolvePair(a: FruitBody, b: FruitBody, pairKey?: number): void {
    const pair = PAIR_COEFFICIENTS[a.level][b.level];
    const dx = b.x - a.x, dy = b.y - a.y;
    const dxSquared = dx * dx;
    if (dxSquared > pair.skinSquared && dy === dy) return;
    const dySquared = dy * dy;
    if (dySquared > pair.skinSquared && dx === dx) return;
    const distanceSquared = dxSquared + dySquared;
    if (distanceSquared > pair.skinSquared) return;
    this.solveContact(a, b, pairKey, pair, dx, dy, distanceSquared);
  }

  private solveContact(a: FruitBody, b: FruitBody, pairKey: number | undefined,
    pair: (typeof PAIR_COEFFICIENTS)[number][number], dx: number, dy: number, distanceSquared: number): void {
    const reach = pair.reach;
    let load: ContactLoad | undefined;
    if (this.solvingContacts && pairKey !== undefined && distanceSquared <= pair.skinSquared) {
      // A closed support constraint remains a constraint when its incremental
      // impulse is zero in this solver pass. Only real positive impulses below
      // contribute to the available friction torque.
      // Fruit-array indices are stable during this substep's solver passes;
      // a bounded numeric key avoids allocating a string on every contact.
      load = this.contactLoads.get(pairKey);
      if (!load) {
        load = this.contactPool[this.contactPoolUsed] || (this.contactPool[this.contactPoolUsed] = { a: null, b: null, impulse: 0, normalX: 0, normalY: 0 });
        this.contactPoolUsed++;
        load.a = a; load.b = b; load.impulse = 0; load.normalX = 0; load.normalY = 0;
        this.contactLoads.set(pairKey, load);
      }
    }
    if (distanceSquared >= pair.reachSquared) return;
    const ca = BODY_COEFFICIENTS[a.level], cb = BODY_COEFFICIENTS[b.level];
    const ra = ca.radius, rb = cb.radius;
    const distance = Math.sqrt(distanceSquared);
    const nx = distance > 0.0001 ? dx / distance : (a.id < b.id ? 1 : -1);
    const ny = distance > 0.0001 ? dy / distance : 0;
    const ia = ca.inverseMass, ib = cb.inverseMass, sum = pair.sum;
    const correction = Math.max(0, reach - distance - PHYSICS.contactSlop) / sum;
    a.x -= nx * correction * ia; a.y -= ny * correction * ia;
    b.x += nx * correction * ib; b.y += ny * correction * ib;
    const relative = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
    if (relative >= 0) return;
    const impulse = -(1 + (relative < -PHYSICS.bounceThreshold ? PHYSICS.fruitRestitution : 0)) * relative / sum;
    if (load) {
      load.impulse += impulse;
      load.normalX += nx * impulse;
      load.normalY += ny * impulse;
    }
    if (!this.solvingContacts || this.impactMovers.has(a.id) || this.impactMovers.has(b.id)) {
      const directApproach = -(((this.impactStartVx.get(b.id) ?? b.vx) - (this.impactStartVx.get(a.id) ?? a.vx)) * nx +
        ((this.impactStartVy.get(b.id) ?? b.vy) - (this.impactStartVy.get(a.id) ?? a.vy)) * ny);
      const startAx = this.contactStartX.get(a.id), startAy = this.contactStartY.get(a.id);
      const startBx = this.contactStartX.get(b.id), startBy = this.contactStartY.get(b.id);
      const alreadyTouching = startAx !== undefined && startAy !== undefined && startBx !== undefined && startBy !== undefined &&
        (startAx - startBx) ** 2 + (startAy - startBy) ** 2 <= (reach + 0.1) ** 2;
      if (!alreadyTouching) {
        this.recordImpact(a.id, -nx, -ny, impulse * ia, directApproach);
        this.recordImpact(b.id, nx, ny, impulse * ib, directApproach);
      }
    }
    a.vx -= impulse * nx * ia; a.vy -= impulse * ny * ia;
    b.vx += impulse * nx * ib; b.vy += impulse * ny * ib;
    const tangentSpeed = (b.vx - a.vx) * -ny + (b.vy - a.vy) * nx
      - a.angularVelocity * ra - b.angularVelocity * rb;
    const inverseInertiaA = ca.inverseInertia, inverseInertiaB = cb.inverseInertia;
    const tangentMass = pair.tangentMass;
    const limit = impulse * PHYSICS.fruitFriction;
    const friction = Math.max(-limit, Math.min(limit, -tangentSpeed / tangentMass));
    a.vx -= friction * -ny * ia; a.vy -= friction * nx * ia;
    b.vx += friction * -ny * ib; b.vy += friction * nx * ib;
    a.angularVelocity -= friction * ra * inverseInertiaA;
    b.angularVelocity -= friction * rb * inverseInertiaB;
    // A no-slip contact can still counter-rotate like ideal gears forever.
    // Fruit contact has rolling resistance: a load-bounded internal torque
    // dissipates relative spin while conserving the pair's angular momentum.
    const rollingLimit = PHYSICS.fruitRollingResistance * impulse * pair.rollingRadius;
    const rollingImpulse = Math.max(-rollingLimit, Math.min(rollingLimit,
      (b.angularVelocity - a.angularVelocity) / (inverseInertiaA + inverseInertiaB)));
    a.angularVelocity += rollingImpulse * inverseInertiaA;
    b.angularVelocity -= rollingImpulse * inverseInertiaB;
  }

  private clearContactLoads(): void {
    // Rows never escape the current substep. Release references even when a
    // merge/removal has made a pooled body's ID no longer live.
    for (const row of this.contactLoads.values()) { row.a = null; row.b = null; }
    this.contactLoads.clear(); this.contactPoolUsed = 0;
  }

  private resistStationarySupportedSpin(): void {
    const stationary = this.supportStationary, grounded = this.supportGrounded;
    const contacts = this.supportContacts, loads = this.supportLoads, queue = this.supportQueue;
    stationary.clear(); grounded.clear(); loads.clear(); queue.length = 0;
    for (const rows of contacts.values()) rows.length = 0;
    contacts.clear(); this.supportListsUsed = 0; this.supportRowsUsed = 0;
    if (!this.floorLoads.size) return;
    for (const body of this.fruits) {
      const x = this.contactStartX.get(body.id), y = this.contactStartY.get(body.id);
      if (x !== undefined && y !== undefined && this.time - body.bornAt >= WORLD.mergeGrace &&
        (body.x - x) ** 2 + (body.y - y) ** 2 <= STATIC_CONTACT_MOTION ** 2) stationary.add(body.id);
    }
    for (const body of this.fruits) if (stationary.has(body.id) && this.floorLoads.has(body.id) &&
      body.vx ** 2 + body.vy ** 2 <= PHYSICS.staticContactSpeed ** 2) grounded.add(body.id);
    if (!grounded.size) return;
    for (const { a, b, impulse, normalX, normalY } of this.contactLoads.values()) {
      // Only current live references can occur in a stationary set. In
      // particular, a merged parent's old load cannot brace its surviving peer.
      if (!a || !b || !stationary.has(a.id) || !stationary.has(b.id)) continue;
      let nx: number, ny: number;
      if (impulse > 0) {
        // Later pair corrections can reopen a loaded face by more than the
        // resting skin. Its real load and normal still belong to this substep's
        // manifold; discarding it would lose a genuine supporting constraint.
        const magnitude = Math.hypot(normalX, normalY);
        if (magnitude < 1e-9) continue;
        nx = normalX / magnitude; ny = normalY / magnitude;
      } else {
        const dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy);
        if (distance < 1e-9 || distance > FRUITS[a.level].radius + FRUITS[b.level].radius + STATIC_CONTACT_SKIN) continue;
        nx = dx / distance; ny = dy / distance;
      }
      this.appendSupportContact(a.id, b.id, nx, ny, impulse);
      this.appendSupportContact(b.id, a.id, -nx, -ny, impulse);
    }
    for (const id of grounded) queue.push(id);
    // First find the component carrying contact load to the floor. Requiring
    // two neighbors to be marked first would never admit a closed mutual arch.
    for (let index = 0; index < queue.length; index++) {
      const rows = contacts.get(queue[index]);
      if (!rows) continue;
      for (const contact of rows) {
        loads.set(contact.id, (loads.get(contact.id) || 0) + contact.impulse);
        if (!grounded.has(contact.id)) {
          grounded.add(contact.id); queue.push(contact.id);
        }
      }
    }
    for (const body of this.fruits) {
      if (!grounded.has(body.id)) continue;
      if (!this.floorLoads.has(body.id)) {
        let first: { nx: number; ny: number } | undefined = this.wallLoads.get(body.id);
        let braced = false;
        const rows = contacts.get(body.id);
        if (rows) for (const contact of rows) {
          if (!grounded.has(contact.id)) continue;
          if (!first) first = contact;
          else if (Math.abs(first.nx * contact.ny - first.ny * contact.nx) >= PHYSICS.staticSupportCross) { braced = true; break; }
        }
        // Connected single-point or collinear supports remain free to roll
        // and tip. Connectivity alone never grants a static angular clamp.
        if (!braced) continue;
      }
      // A grounded, non-moving contact network can exchange angular momentum
      // with the floor. Bound this static friction torque by the actual load,
      // instead of snapping every slow/free-spinning body to a fixed angle.
      const coefficients = BODY_COEFFICIENTS[body.level], radius = coefficients.radius;
      const inverseInertia = coefficients.supportInverseInertia;
      const floorLoad = this.floorLoads.get(body.id) || 0, wallLoad = this.wallLoads.get(body.id)?.impulse || 0;
      const limit = radius * (floorLoad ? PHYSICS.floorFriction * floorLoad :
        PHYSICS.fruitFriction * (loads.get(body.id) || 0) + PHYSICS.wallFriction * wallLoad);
      const torque = Math.max(-limit, Math.min(limit, -body.angularVelocity / inverseInertia));
      body.angularVelocity += torque * inverseInertia;
    }
  }

  private appendSupportContact(id: number, other: number, nx: number, ny: number, impulse: number): void {
    let rows = this.supportContacts.get(id);
    if (!rows) {
      rows = this.supportListPool[this.supportListsUsed] || (this.supportListPool[this.supportListsUsed] = []);
      this.supportListsUsed++; rows.length = 0; this.supportContacts.set(id, rows);
    }
    const row = this.supportRowPool[this.supportRowsUsed] ||
      (this.supportRowPool[this.supportRowsUsed] = { id: 0, nx: 0, ny: 0, impulse: 0 });
    this.supportRowsUsed++;
    row.id = other; row.nx = nx; row.ny = ny; row.impulse = impulse;
    rows.push(row);
  }

  private recordImpact(id: number, nx: number, ny: number, deltaVelocity: number, directApproach: number): void {
    // Only motion already approaching at the beginning of this tick is an
    // incoming impact. Impulses transmitted through quiet supports inside the
    // iterative solver must not create another layer of deformation cues.
    if (directApproach < PHYSICS.impactThreshold || deltaVelocity < PHYSICS.impactMinDeltaVelocity) return;
    const strength = Math.min(1, deltaVelocity / PHYSICS.impactVelocityScale);
    if ((this.impactCandidates.get(id)?.strength || 0) >= strength) return;
    this.impactCandidates.set(id, { type: "impact", id, nx, ny, strength });
  }

  private flushImpacts(): void {
    // Bound cosmetics independently of the number of solver passes/contacts.
    const impacts = this.impactScratch;
    for (const impact of this.impactCandidates.values()) impacts.push(impact);
    impacts.sort((a, b) => b.strength - a.strength || a.id - b.id);
    for (let index = 0; index < Math.min(impacts.length, PHYSICS.maxImpactEventsPerTick); index++) this.events.push(impacts[index]);
    impacts.length = 0;
    this.impactCandidates.clear();
  }

  private breakAxialSupports(): void {
    for (const upper of this.fruits) {
      const ru = FRUITS[upper.level].radius;
      if (upper.y <= ru + 0.1 || upper.x <= ru + 0.1 || upper.x >= WORLD.width - ru - 0.1 ||
        this.time - upper.bornAt < WORLD.mergeGrace) continue;
      let support: FruitBody | null = null;
      let count = 0;
      for (const lower of this.fruits) {
        if (lower === upper || lower.y >= upper.y) continue;
        const reach = ru + FRUITS[lower.level].radius;
        const dx = upper.x - lower.x, dy = upper.y - lower.y;
        if (dx * dx + dy * dy <= (reach + 0.1) ** 2) { support = lower; count++; }
      }
      if (count !== 1 || !support || Math.abs(upper.x - support.x) > PHYSICS.axialContactTolerance ||
        Math.abs(upper.vx - support.vx) > 0.1) continue;
      // Resolve only the mathematically unstable exact axis. Stable hollows
      // have two supports. Stored positions carry the bias across recovery;
      // this does not use (or advance) the fruit sequence generator.
      const lowerMass = FRUITS[support.level].radius ** 2, upperMass = ru * ru;
      const hash = Math.imul(this.seed ^ upper.id, 0x9e3779b1) ^ Math.imul(support.id, 0x85ebca6b);
      const offset = (hash & 1 ? 1 : -1) * PHYSICS.axialContactOffset;
      upper.x += offset * lowerMass / (lowerMass + upperMass);
      support.x -= offset * upperMass / (lowerMass + upperMass);
    }
  }

  private resolvePendingRemoval(): void {
    const pending = this.pendingRemoval;
    if (!pending) return;
    const index = this.fruits.findIndex(body => body.id === pending.id);
    if (index === -1) { this.cancelPendingRemoval("target_changed"); return; }
    if (this.ticks < pending.impactTick) return;
    const body = this.fruits[index];
    this.fruits.splice(index, 1);
    this.pendingRemoval = null;
    this.events.push({ type: "remove", id: body.id, x: body.x, y: body.y, level: body.level, operationId: pending.operationId });
  }

  private cancelPendingRemoval(reason: "target_changed" | "round_over"): void {
    const pending = this.pendingRemoval;
    if (!pending) return;
    this.pendingRemoval = null;
    this.removeRemaining = Math.min(POWERUPS.usesPerRound, this.removeRemaining + 1);
    this.events.push({ type: "remove_cancel", id: pending.id, operationId: pending.operationId, reason });
  }

  finish(reason: string): void {
    if (this.phase === "over") return;
    if (END_REASONS.indexOf(reason) === -1) throw Error("Invalid round end reason");
    this.cancelPendingRemoval("round_over");
    this.shakeProtected = false;
    // A terminal board never emits a delayed praise for an unfinished wave.
    this.comboCount = 0;
    this.lastMergeTick = -181;
    this.phase = "over";
    this.endReason = reason;
    this.events.push({ type: "over", score: this.score, reason });
  }

  private settleComboIfReady(): void {
    if (!this.comboCount || this.ticks - this.lastMergeTick < POWERUPS.comboWindowTicks) return;
    if (this.comboCount >= POWERUPS.comboPromptMinimum) {
      // Select a display prompt deterministically without advancing the fruit RNG.
      let choice = this.seed ^ Math.imul(this.lastMergeTick, 0x9e3779b1) ^ Math.imul(this.comboCount, 0x85ebca6b);
      choice = Math.imul(choice ^ (choice >>> 16), 0x7feb352d);
      choice ^= choice >>> 15;
      const upper = this.comboCount >= POWERUPS.comboPromptUpperTier;
      this.events.push({ type: "combo_prompt", count: this.comboCount,
        effectType: upper ? (choice & 1 ? "fantastic" : "delicious") : (choice & 1 ? "sweet" : "cool") });
    }
    this.comboCount = 0;
    this.lastMergeTick = -181;
  }

  save(): SimulationState {
    return this.saveInto({} as SimulationState);
  }

  /** Overwrite caller-owned storage. Never pass a live body or an in-use historical slot. */
  saveInto(target: SimulationState): SimulationState {
    target.rulesVersion = RULES_VERSION; target.seed = this.seed; target.score = this.score;
    target.highestLevel = this.highestLevel; target.drops = this.drops; target.ticks = this.ticks; target.watermelons = this.watermelons;
    target.schema = 3; target.phase = this.phase;
    const fruits = target.fruits || (target.fruits = []);
    for (let index = 0; index < this.fruits.length; index++) {
      const source = this.fruits[index], body = fruits[index] || (fruits[index] = {} as FruitBody);
      body.id = source.id; body.level = source.level; body.x = source.x; body.y = source.y;
      body.vx = source.vx; body.vy = source.vy; body.angle = source.angle;
      body.angularVelocity = source.angularVelocity; body.bornAt = source.bornAt;
    }
    fruits.length = this.fruits.length;
    target.currentLevel = this.currentLevel; target.nextLevel = this.nextLevel; target.randomState = this.randomState;
    target.nextId = this.nextId; target.nextDropTick = this.nextDropTick;
    target.shakeRemaining = this.shakeRemaining; target.removeRemaining = this.removeRemaining; target.shakeUntilTick = this.shakeUntilTick;
    target.shakeProtected = this.shakeProtected;
    if (this.pendingRemoval) {
      const pending = target.pendingRemoval || (target.pendingRemoval = {} as PendingRemoval);
      pending.id = this.pendingRemoval.id; pending.operationId = this.pendingRemoval.operationId;
      pending.startedTick = this.pendingRemoval.startedTick; pending.impactTick = this.pendingRemoval.impactTick;
    } else target.pendingRemoval = null;
    target.endReason = this.endReason; target.comboCount = this.comboCount; target.lastMergeTick = this.lastMergeTick;
    return target;
  }

  static restore(state: SimulationState): WatermelonSimulation {
    const integer = (value: number, min: number, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value) && value >= min && value <= max;
    if (!state || state.schema !== 3 || state.rulesVersion !== RULES_VERSION ||
      ["playing", "paused", "over"].indexOf(state.phase) === -1 || !integer(state.seed, 0, 0xffffffff) ||
      !integer(state.randomState, 0, 0xffffffff) || !integer(state.ticks, 0) || !integer(state.score, 0) ||
      !integer(state.drops, 0) || !integer(state.watermelons, 0) || !integer(state.highestLevel, 0, 10) ||
      !integer(state.currentLevel, 0, 4) || !integer(state.nextLevel, 0, 4) ||
      !integer(state.shakeRemaining, 0, POWERUPS.usesPerRound) || !integer(state.removeRemaining, 0, POWERUPS.usesPerRound) ||
      !integer(state.shakeUntilTick, 0) || state.shakeUntilTick > state.ticks + POWERUPS.shakeTicks ||
      (state.shakeUntilTick === 0 && state.shakeRemaining !== POWERUPS.usesPerRound) ||
      (state.shakeUntilTick !== 0 && (state.shakeUntilTick < POWERUPS.shakeTicks || state.shakeRemaining === POWERUPS.usesPerRound)) ||
      typeof state.shakeProtected !== "boolean" ||
      (state.shakeProtected && state.shakeUntilTick === 0) ||
      (state.phase !== "over" && state.shakeUntilTick > state.ticks && !state.shakeProtected) ||
      (state.phase === "over" ? END_REASONS.indexOf(state.endReason as string) === -1 || state.shakeProtected || state.pendingRemoval !== null : state.endReason !== null) ||
      (state.pendingRemoval !== null && (!state.pendingRemoval ||
        !integer(state.pendingRemoval.id, 1) || typeof state.pendingRemoval.operationId !== "string" || !OPERATION_ID.test(state.pendingRemoval.operationId) ||
        !integer(state.pendingRemoval.startedTick, 0, state.ticks) ||
        state.pendingRemoval.impactTick !== state.pendingRemoval.startedTick + POWERUPS.removeWindupTicks || state.pendingRemoval.impactTick <= state.ticks ||
        state.removeRemaining === POWERUPS.usesPerRound || state.shakeUntilTick > state.ticks)) ||
      !integer(state.comboCount, 0) || !integer(state.lastMergeTick, -181, state.ticks) ||
      (state.comboCount === 0 ? state.lastMergeTick !== -181 : state.lastMergeTick < 0 ||
        state.ticks - state.lastMergeTick >= POWERUPS.comboWindowTicks || state.phase === "over") ||
      !integer(state.nextId, 1) || !integer(state.nextDropTick, 0) || !Array.isArray(state.fruits) || state.fruits.length > WORLD.maxFruits) {
      throw Error("Invalid simulation checkpoint");
    }
    const ids = new Set<number>();
    for (const body of state.fruits) {
      if (!body || !integer(body.id, 1, state.nextId - 1) || ids.has(body.id) || !integer(body.level, 0, 10) ||
        ![body.x, body.y, body.vx, body.vy, body.angle, body.angularVelocity, body.bornAt].every(Number.isFinite) ||
        "dangerTime" in body || body.bornAt > state.ticks * WORLD.fixedStep) throw Error("Invalid checkpoint fruit");
      ids.add(body.id);
    }
    if (state.pendingRemoval && !ids.has(state.pendingRemoval.id)) throw Error("Invalid checkpoint pending removal target");
    const sim = new WatermelonSimulation(state.seed);
    Object.assign(sim, state, { fruits: state.fruits.map(body => ({ ...body })), pendingRemoval: state.pendingRemoval ? { ...state.pendingRemoval } : null, events: [] });
    return sim;
  }
}
