const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const load=require('../../tests/simulation/load-ts.cjs')(),root=path.resolve(__dirname,'..');
const art=load(path.join(root,'assets/scripts/TableArtworkGeometry'));
const layout=load(path.join(root,'assets/scripts/GameLayout'));
const {pocketClip,aboveClothRadius,ballVisible}=load(path.join(root,'assets/scripts/PocketDisplay'));
const {available,createCore}=require('../../tests/simulation/client-wasm.cjs');
const geometry=async()=>{const core=await createCore();return new Float64Array(core.memory.buffer,core.practice_table_geometry(),128);};
test('approved artwork bytes and original UUIDs match; table scales uniformly at all portrait sizes',()=>{
 const file=path.join(root,'assets/resources/table3/table3-art.png');
 assert.equal(crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'),'b6aff67cbd89c23283789ad252e402d46c7ac1b16209c19e71c916361b16c52f');
 assert.equal(JSON.parse(fs.readFileSync(file+'.meta')).uuid,'987654be-1684-4c02-a0b5-386485cb9052');
 const slot=path.join(root,'assets/resources/hud-balls/slot-empty.png');
 assert.equal(crypto.createHash('sha256').update(fs.readFileSync(slot)).digest('hex'),'ea79d6933996bdab0721ca0eea4d5affd91290a69b7b67d3605312645524d0b1');
 assert.equal(JSON.parse(fs.readFileSync(slot+'.meta')).uuid,'58e78e0c-e4af-5599-ad06-65dbaae60766');
 for(const w of [138,216,250,280,290]){const size=art.tableArtworkSize(w);assert(Math.abs(size.width/1448-size.height/2608)<1e-12);}
});
test('artwork pocket centres align with the runtime geometry within one design pixel',{skip:!available},async()=>{
 const g=await geometry(),w=layout.compactHostLayout(4).tableWidth,s=w/g[1];
 for(const p of art.TABLE_ARTWORK.pockets){const at=80+p.id*8,a=art.artworkPoint(p.x,p.y,w,4);assert(Math.hypot(a.x-g[at]*s,a.y-g[at+1]*s)<1,`pocket ${p.id}`);}
 // Straight cloth edge in the source is at x=144/1304, y=144/2464.
 const edge=art.artworkPoint(144,144,w,4);assert(Math.abs(edge.x+.477*s)<1);assert(Math.abs(edge.y-.955*s)<1);
});
test('sphere cap remains continuous at drop start, shrinks below cloth and vanishes only after full submersion',{skip:!available},async()=>{
 const r=.028575;assert.equal(aboveClothRadius(r,0),r);assert.equal(aboveClothRadius(r,-r),r);
 assert(Math.abs(aboveClothRadius(r,-1.5*r)-r*Math.sqrt(.75))<1e-12);
 assert.equal(aboveClothRadius(r,-2*r),0);assert.equal(aboveClothRadius(r,-10*r),0);
 const g=await geometry();
 for(let id=0;id<6;id++){const p={state:3,pocket:id,z:0};assert(pocketClip(p,g,250));assert(ballVisible(p));p.z=-.4;assert(ballVisible(p));p.state=4;assert(!ballVisible(p));assert.equal(pocketClip(p,g,250),undefined);}
});

test('H5 comparison viewport accepts measured host height while preserving default portrait preview',()=>{
 assert.equal(layout.portraitPreviewHeight(''),844);
 assert.equal(layout.portraitPreviewHeight('?previewHeight=829.833333'),829.833333);
 for(const q of ['?previewHeight=0','?previewHeight=NaN','?previewHeight=1201'])assert.equal(layout.portraitPreviewHeight(q),844);
});
