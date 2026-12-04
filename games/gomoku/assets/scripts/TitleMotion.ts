export type TitleKeyframe = { time: number; x: number; y: number; scale: number; angle: number; strength: number };
export type TitleAnimationResource = { schema: 1; id: string; duration: number; loop: true;
    canvas: { width: number; height: number };
    sprites: { id: string; key: string; width: number; height: number }[];
    trails: { id: string; x: number; y: number; dx: number; dy: number; width: number; alpha: number }[];
    root: TitleKeyframe[]; stone: TitleKeyframe[] };
export function validateTitleAnimation(value: unknown): TitleAnimationResource {
    const data = value as TitleAnimationResource;
    if (!data || data.schema !== 1 || data.id !== 'gomoku.lobby-title' || data.loop !== true ||
        !Number.isFinite(data.duration) || data.duration <= 0 || data.duration > 10 ||
        data.canvas?.width !== 600 || data.canvas?.height !== 400 ||
        !Array.isArray(data.sprites) || data.sprites.length !== 2 ||
        data.sprites[0].id !== 'title' || data.sprites[0].key !== 'UI029:title' ||
        data.sprites[1].id !== 'flying-black' || data.sprites[1].key !== 'UI004:stone-black' ||
        data.sprites.some(s => !Number.isFinite(s.width) || !Number.isFinite(s.height) || s.width<=0 || s.height<=0 || s.width>600 || s.height>400) ||
        !Array.isArray(data.trails) || data.trails.length !== 2 || data.trails[0].id !== 'white' || data.trails[1].id !== 'black' ||
        data.trails.some(t => !['x','y','dx','dy','width','alpha'].every(k=>Number.isFinite((t as any)[k])) || Math.hypot(t.dx,t.dy)<=0 || Math.abs(t.x+t.dx)>300 || Math.abs(t.y+t.dy)>200 || t.width<=0 || t.width>60 || t.alpha<0 || t.alpha>80)) throw Error('Invalid lobby title animation resource');
    for (const track of [data.root,data.stone]) {
        if (!Array.isArray(track) || track.length<2 || track.length>100 || track[0].time!==0 || track[track.length-1].time!==data.duration ||
            track.some((f,i)=>!['time','x','y','scale','angle','strength'].every(k=>Number.isFinite((f as any)[k])) ||
                Math.abs(f.x)>300 || Math.abs(f.y)>220 || Math.abs(f.angle)>90 || f.scale<.9 || f.scale>1.1 || f.strength<0 || f.strength>1 || i>0 && f.time<=track[i-1].time) ||
            ['x','y','scale','angle','strength'].some(k=>(track[0] as any)[k]!==(track[track.length-1] as any)[k])) throw Error('Invalid/seamed lobby title track');
    }
    return data;
}
export function sampleTitleTrack(track: TitleKeyframe[], duration: number, elapsed: number): TitleKeyframe {
    const time = ((elapsed % duration) + duration) % duration;
    const next = track.findIndex(f=>f.time>time);
    const a = track[Math.max(0,next-1)], b = track[next<0?track.length-1:next];
    const ratio = (time-a.time)/(b.time-a.time);
    const t = (1-Math.cos(Math.PI*ratio))/2;
    return { time, x:a.x+(b.x-a.x)*t, y:a.y+(b.y-a.y)*t, scale:a.scale+(b.scale-a.scale)*t,
        angle:a.angle+(b.angle-a.angle)*t, strength:a.strength+(b.strength-a.strength)*t };
}
