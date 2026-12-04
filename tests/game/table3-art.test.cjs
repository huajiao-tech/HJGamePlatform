const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../..'),ts=require(path.join(root,'work/tools/CocosCreator.app/Contents/Resources/resources/3d/engine/node_modules/typescript'));
class Color {
 constructor(r=0,g=0,b=0,a=255){Object.assign(this,{r,g,b,a});}
 fromHEX(hex){this.r=parseInt(hex.slice(1,3),16);this.g=parseInt(hex.slice(3,5),16);this.b=parseInt(hex.slice(5,7),16);return this;}
}
class Graphics {
 constructor(){this.commands=[];this.path=[];}
 clear(){this.commands=[];this.path=[];}
 moveTo(x,y){this.path.push(['M',x,y]);} lineTo(x,y){this.path.push(['L',x,y]);} close(){this.path.push(['Z']);}
 rect(...v){this.path.push(['R',...v]);} roundRect(...v){this.path.push(['Q',...v]);}
 circle(x,y,r){this.ellipse(x,y,r,r);} ellipse(...v){this.path.push(['E',...v]);}
 fill(){this.commands.push({path:this.path,color:this.fillColor,fill:true});this.path=[];}
 stroke(){this.commands.push({path:this.path,color:this.strokeColor,fill:false,width:this.lineWidth});this.path=[];}
}
const cache={};function load(name){if(cache[name])return cache[name];const m={exports:{}};
 const js=ts.transpileModule(fs.readFileSync(path.join(root,'game/assets/scripts',name+'.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText;
 vm.runInNewContext(js,{module:m,exports:m.exports,require:id=>id==='cc'?{Color,Graphics}:id==='./GameLayout'?load('GameLayout'):{}});return cache[name]=m.exports;
}
// Independent pixel fixture from the approved reference, rather than a scaled
// bitmap. C++ table3 tests separately verify the exported metre-space geometry.
const edges=[[24,0,266,0],[266,0,277,-11],[301,13,290,24],[290,24,290,270],[290,270,296,276],[296,304,290,310],
 [290,310,290,556],[290,556,301,567],[277,591,266,580],[266,580,24,580],[24,580,13,591],[-11,567,0,556],
 [0,556,0,310],[0,310,-6,304],[-6,276,0,270],[0,270,0,24],[0,24,-11,13],[13,-11,24,0]];
const wells=[[-7,-7,17.5],[297,-7,17.5],[-17,290,15.5],[307,290,15.5],[-7,587,17.5],[297,587,17.5]];
const g=new Float64Array(128),u=1.27/290;g.set([3,1.27,2.54,.0381,18,6,4,8]);
edges.forEach((e,i)=>g.set(e.map(v=>v*u),8+i*4));wells.forEach(([x,y,r],i)=>g.set([x*u,y*u,r*u,r*u,0,0,0,0],80+i*8));
const near=(a,b)=>assert(Math.abs(a-b)<1e-8,`${a} != ${b}`);
// Exercise the built candidate when present: no independent artwork geometry
// may silently replace a different Native/Wasm table.
const wasm=path.join(root,'build/wasm/billiards-core.wasm');
if(fs.existsSync(wasm)){
 const c=new WebAssembly.Instance(new WebAssembly.Module(fs.readFileSync(wasm)),{}).exports;
 assert.equal(c.practice_reset_config(4,3),1);
 const actual=new Float64Array(c.memory.buffer,c.practice_table_geometry(),128);
 for(let i=8;i<80;i++)near(actual[i],g[i]);
 for(let i=0;i<6;i++)for(let j=0;j<4;j++)near(actual[80+i*8+j],g[80+i*8+j]);
 g.set(actual);
}
const {drawTable}=load('TableArt'),ink=new Graphics();drawTable(ink,290,580,.0381/u,362,652,g,true);
const holes=ink.commands.filter(c=>c.fill&&c.color.r===1&&c.color.g===7&&c.color.b===9);
assert.equal(holes.length,6,'black appears only in six circular wells');
holes.forEach((c,i)=>{assert.equal(c.path.length,1);assert.equal(c.path[0][0],'E');
 const [,x,y,rx,ry]=c.path[0];near(x,wells[i][0]-145);near(y,wells[i][1]-290);near(rx,wells[i][2]);near(ry,wells[i][2]);});
const frame=ink.commands.find(c=>c.path[0]?.[0]==='Q');
assert.deepEqual(frame.path[0].slice(1,5),[-181,-326,362,652],'outer frame exactly matches the reference');
const {TABLE3_REFERENCE,tableRailRatio}=load('GameLayout');near(tableRailRatio(3),36/290);
assert.equal(TABLE3_REFERENCE.cornerSupport,28);assert.equal(TABLE3_REFERENCE.sideSupport,26);
for(const c of ink.commands)for(const p of c.path)for(const n of p.slice(1))assert(Number.isFinite(n),'finite artwork');
if(process.env.TABLE_ART_EXPORT)fs.writeFileSync(process.env.TABLE_ART_EXPORT,JSON.stringify({width:362,height:652,commands:ink.commands}));
console.log('PASS table3 reference: 290x580 cloth, 36px frame, exact six well centres/diameters, integrated support proportions, finite drawing');
