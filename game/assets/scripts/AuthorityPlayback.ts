import { BallPose, TrajectoryFrame, writePoses } from './AuthorityState';

function upper(frames: TrajectoryFrame[], seconds: number): number {
    let low = 0, high = frames.length;
    while (low < high) { const mid = (low + high) >>> 1; if (frames[mid].time <= seconds) low = mid + 1; else high = mid; }
    return low;
}
export function interpolateRotation(a: BallPose['rot'], b: BallPose['rot'], t: number): BallPose['rot'] {
    let dot=a.x*b.x+a.y*b.y+a.z*b.z+a.w*b.w;
    const sign=dot<0?-1:1; dot=Math.min(1,Math.abs(dot));
    let x=1-t,y=t;
    if(dot<.9995){const angle=Math.acos(dot),sin=Math.sin(angle);x=Math.sin((1-t)*angle)/sin;y=Math.sin(t*angle)/sin;}
    const q={x:x*a.x+y*sign*b.x,y:x*a.y+y*sign*b.y,z:x*a.z+y*sign*b.z,w:x*a.w+y*sign*b.w};
    const length=Math.hypot(q.x,q.y,q.z,q.w);q.x/=length;q.y/=length;q.z/=length;q.w/=length;return q;
}
/** Full presentation poses; discrete state changes occur only at endpoints. */
export function sampleFullPoses(frames: TrajectoryFrame[], seconds: number): BallPose[] {
    if (!frames.length) return [];
    const next=upper(frames,seconds),a=frames[Math.max(0,next-1)];
    let right=Math.min(next,frames.length-1);
    // The endpoint of a physical tick follows its ordered contact events.
    // A rule respot is discontinuous, so retain the pose before relocation.
    while(right+1<frames.length && frames[right+1].time===frames[right].time && frames[right+1].kind!=='RULE_RESPOT')right++;
    const b=frames[right];
    const t=b.time>a.time?Math.max(0,Math.min(1,(seconds-a.time)/(b.time-a.time))):0;
    return a.balls.map((p,i)=>{
        const r={...p,rot:{...p.rot}},end=b.balls[i];
        // RULE_RESPOT is a discontinuous relocation, never a path across the cloth.
        if(t && p.state!==4 && b.kind!=='RULE_RESPOT' && !(p.state>=3 && end.state===0)) {
            r.x+=(end.x-p.x)*t;r.y+=(end.y-p.y)*t;r.z+=(end.z-p.z)*t;
            r.rot=interpolateRotation(p.rot,end.rot,t);
        }
        return r;
    });
}
export function samplePoses(frames: TrajectoryFrame[], seconds: number, out: Float64Array): void {
    const poses=sampleFullPoses(frames,seconds);if(poses.length)writePoses(poses,out);
}
/** Playback takes local presentation seconds, never server wall-clock timestamps. */
export class AuthorityPlayback {
    frames: TrajectoryFrame[] = [];
    poses: BallPose[] = [];
    duration = -1;
    complete = false;
    seconds = 0;
    rendered = false;
    private cursor = -1;
    attach(frames: TrajectoryFrame[], duration: number, complete: boolean, preserve = false): void {
        this.frames = frames; this.duration = duration; this.complete = complete;
        if (!preserve) { this.seconds = 0; this.cursor = -1; this.rendered = false; }
        else this.cursor = this.rendered ? upper(frames, this.seconds) - 1 : -1;
    }
    seek(seconds: number): void {
        this.seconds = Math.max(0, Math.min(seconds, this.frames.length ? this.frames[this.frames.length - 1].time : 0));
        this.cursor = upper(this.frames, this.seconds) - 1; this.rendered = true;
    }
    sample(seconds: number, out: Float64Array): TrajectoryFrame[] {
        if (!this.frames.length) return [];
        // An incomplete prediction must pause at its available prefix, never extrapolate.
        const limit = this.frames[this.frames.length - 1].time;
        this.seconds = Math.max(this.complete ? this.seconds : 0, Math.min(limit, Math.max(this.seconds, seconds, 0)));
        this.poses=sampleFullPoses(this.frames,this.seconds);
        writePoses(this.poses,out);
        const next = upper(this.frames, this.seconds), events: TrajectoryFrame[] = [];
        for (let i = this.cursor + 1; i < next; i++) if (this.frames[i].kind !== 'SAMPLE' && this.frames[i].kind !== 'STATE_CHANGE') events.push(this.frames[i]);
        this.cursor = Math.max(this.cursor, next - 1); this.rendered = true;
        return events;
    }
    /** Retain the interpolation predecessor and adjust the relative event cursor. */
    prune(): void {
        const count = Math.max(0, upper(this.frames, this.seconds) - 1);
        if (count) { this.frames.splice(0, count); this.cursor -= count; }
    }
    get ended(): boolean { return this.complete && this.duration >= 0 && this.seconds >= this.duration; }
}
