const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('index.html','utf8');
const code=source.slice(source.indexOf('  async function optimizeAlbumCover('),source.indexOf('  const optimizeCover='));
function harness(width,height,encode){
  const attempts=[];let closed=0;
  const context=vm.createContext({createImageBitmap:async()=>({width,height,close(){closed++;}}),document:{createElement(){return {getContext(){return {fillRect(){},drawImage(){}}},toBlob(callback,type,quality){attempts.push([this.width,this.height,type,quality]);callback(encode(this.width,this.height,quality,type));}};}}});
  vm.runInContext(code,context);
  return {attempts,closed:()=>closed,run:(file={type:'image/png',size:1000})=>context.optimizeAlbumCover(file)};
}
test('square and portrait covers maintain proportions and never upscale',async()=>{
  for(const [w,h,expected] of [[1200,1200,[300,300]],[600,900,[200,300]],[80,120,[80,120]]]){
    const x=harness(w,h,()=>({type:'image/webp',size:12000}));assert.equal((await x.run()).size,12000);assert.deepEqual(x.attempts[0].slice(0,2),expected);assert.equal(x.closed(),1);
  }
});
test('compresses quality and then dimensions until actual encoded bytes fit',async()=>{
  const x=harness(1200,1200,(w,h,q)=>({type:'image/webp',size:w<=260&&q<=.62?19999:20001}));
  assert.equal((await x.run()).size,19999);assert.deepEqual(x.attempts.at(-1).slice(0,2),[260,260]);assert.equal(x.closed(),1);
});
test('rejects oversize, unsupported encoder and input instead of uploading',async()=>{
  const x=harness(300,300,()=>({type:'image/webp',size:20001}));await assert.rejects(x.run(),/20KB/);assert.equal(x.closed(),1);
  const y=harness(300,300,()=>({type:'image/png',size:1000}));await assert.rejects(y.run(),/WebP/);assert.equal(y.closed(),1);
  await assert.rejects(y.run({type:'image/gif',size:100}),/JPG/);
  await assert.rejects(y.run({type:'image/jpeg',size:21*1024*1024}),/20MB/);
});
test('album save uploads only optimized WebP; other photo workflows retain their encoder',()=>{
  assert.match(source,/const optimized=await optimizeAlbumCover\(file\);\s*uploadedCover=await managedUpload\('album-covers',[^\n]+\.webp[^\n]+optimized,optimized,true\)/);
  assert.match(source,/const optimizeCover=file=>resizePhoto\(file,900/);
  assert.match(source,/const optimized=await optimizeCover\(file\);\s*const uploaded=await managedUpload/);
  assert.match(source,/loading="lazy" referrerpolicy="no-referrer" decoding="async"/);
});
