// Render the same code-native animation resource as a portable transparent
// WebP and matte GIF. These previews are not duplicated in the Cocos Bundle.
const fs=require('node:fs/promises'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const sharp=require('sharp');
const root=path.resolve(__dirname,'..');
const ts=require(path.join(root,'games/gomoku/node_modules/typescript'));
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
async function main(){
  const source=await fs.readFile(path.join(root,'config/gomoku/lobby-title.animation.json'));
  const module={exports:{}};
  vm.runInNewContext(ts.transpileModule(await fs.readFile(path.join(root,'games/gomoku/assets/scripts/TitleMotion.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText,{module,exports:module.exports,Math,Number,Error});
  const {validateTitleAnimation,sampleTitleTrack}=module.exports;
  const spec=validateTitleAnimation(JSON.parse(source));
  const files={'UI029:title':'UI029-title.png','UI004:stone-black':'UI004-stone-black.png'};
  const images={},textures={};
  for(const [key,file] of Object.entries(files)){
    const bytes=await fs.readFile(path.join(root,'games/gomoku/assets/resources/images',file));
    images[key]='data:image/png;base64,'+bytes.toString('base64');textures[key]=hash(bytes);
  }
  const out=path.join(root,'work/gomoku/title-preview');await fs.mkdir(out,{recursive:true});
  const width=600,height=400,fps=20,count=Math.round(spec.duration*fps),raw=[];
  function trail(item,strength){
    const len=Math.hypot(item.dx,item.dy),nx=-item.dy/len,ny=item.dx/len;
    let svg='';
    for(const softness of [1,.65,.3])for(let j=0;j<20;j++){
      const a=j/20,b=(j+1)/20,wa=(3+item.width*a)*softness/2,wb=(3+item.width*b)*softness/2;
      const points=[[item.dx*a+nx*wa,item.dy*a+ny*wa],[item.dx*b+nx*wb,item.dy*b+ny*wb],[item.dx*b-nx*wb,item.dy*b-ny*wb],[item.dx*a-nx*wa,item.dy*a-ny*wa]].map(([x,y])=>`${x},${-y}`).join(' ');
      const alpha=Math.round(item.alpha*(1-a)*(1-a)/3)/255*strength;
      svg+=`<polygon points="${points}" fill="rgb(228,240,255)" opacity="${alpha}"/>`;
    }
    return svg;
  }
  for(let i=0;i<count;i++){
    const motion=sampleTitleTrack(spec.root,spec.duration,i/fps),stone=sampleTitleTrack(spec.stone,spec.duration,i/fps);
    const [white,black]=spec.trails;
    let svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="-300 -200 600 400"><g transform="translate(${motion.x} ${-motion.y}) rotate(${-motion.angle}) scale(${motion.scale})">`;
    svg+=`<g transform="translate(${white.x} ${-white.y})">${trail(white,motion.strength)}</g>`;
    svg+=`<g transform="translate(${stone.x} ${-stone.y}) rotate(${50-stone.angle})">${trail(black,stone.strength)}</g>`;
    for(const item of spec.sprites){
      const transform=item.id==='flying-black'?`translate(${stone.x} ${-stone.y}) rotate(${-stone.angle}) scale(${stone.scale})`:'';
      svg+=`<image href="${images[item.key]}" x="${-item.width/2}" y="${-item.height/2}" width="${item.width}" height="${item.height}" preserveAspectRatio="none" transform="${transform}"/>`;
    }
    svg+='</g></svg>';
    const image=sharp(Buffer.from(svg));
    if(i===0)await image.clone().png().toFile(path.join(out,'lobby-title-poster.png'));
    raw.push(await image.ensureAlpha().raw().toBuffer());
  }
  const input=()=>sharp(Buffer.concat(raw),{raw:{width,height:height*count,channels:4,pageHeight:height}});
  const webp=path.join(out,'lobby-title.webp'),gif=path.join(out,'lobby-title.gif');
  const delay=Array(count).fill(50);
  await input().webp({lossless:true,loop:0,delay}).toFile(webp);
  await input().flatten({background:'#1c2833'}).gif({loop:0,delay,colours:128,dither:0}).toFile(gif);
  for(const file of [webp,gif]){
    const metadata=await sharp(file,{animated:true}).metadata();
    if(metadata.pages!==count||metadata.pageHeight!==height||metadata.delay?.length!==count||metadata.delay.some(d=>d!==50))throw Error('Animation export lost frames or timing');
  }
  await fs.writeFile(path.join(out,'lobby-title.json'),JSON.stringify({source:'config/gomoku/lobby-title.animation.json',sourceSha256:hash(source),textures,fps,frames:count,duration:spec.duration,loop:true,width,height,webpSha256:hash(await fs.readFile(webp)),gifSha256:hash(await fs.readFile(gif)),origin:'local preview of generated game textures and animation'},null,2)+'\n');
  console.log(`Rendered ${count} frames / ${spec.duration}s: ${webp} and ${gif}`);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
