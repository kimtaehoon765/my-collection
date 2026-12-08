const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const code=stripTypeScriptTypes(fs.readFileSync('supabase/functions/barcode-catalog/index.ts','utf8'));
function harness({admin=true,status=200}={}){
 let handler;const calls=[];
 vm.runInNewContext(code,{Deno:{env:{get:k=>k==='SUPABASE_URL'?'https://test.supabase.co':'anon'},serve:f=>handler=f},Response,URL,AbortSignal,Date,fetch:async(url,opts)=>{calls.push([String(url),opts]);return String(url).includes('/rpc/')?new Response(JSON.stringify(admin)) : new Response(JSON.stringify({items:[{title:'Test',brand:'Brand',upc:'036000291452',images:['https://example.com/a.jpg'],unexpected:'do not forward'}]}),{status});}});
 const request=(barcode,auth=true)=>handler(new Request('https://test.supabase.co/functions/v1/barcode-catalog',{method:'POST',headers:auth?{Authorization:'Bearer test'}:{},body:JSON.stringify({barcode})}));
 return {request,calls};
}
test('proxy rejects unauthenticated and unauthorized requests without upstream call',async()=>{
 const x=harness();assert.equal((await x.request('036000291452',false)).status,401);assert.equal(x.calls.length,0);
 const y=harness({admin:false});assert.equal((await y.request('036000291452')).status,403);assert.equal(y.calls.length,1);
});
test('proxy validates checksum and blocks arbitrary URL paths',async()=>{
 const x=harness();for(const invalid of ['036000291453','https://example.com','123'])assert.equal((await x.request(invalid)).status,400);
 assert.equal(x.calls.length,3);assert(x.calls.every(c=>c[0].includes('/rpc/')));
});
test('valid request fixed provider, no auth header leak, filtered fields and rate limit',async()=>{
 const x=harness();const res=await x.request('036000291452');assert.equal(res.status,200);assert.equal(res.headers.get('access-control-allow-origin'),'*');const d=await res.json();assert.equal(d.items[0].title,'Test');assert.equal(d.items[0].unexpected,undefined);
 assert.equal(x.calls[1][0],'https://api.upcitemdb.com/prod/trial/lookup?upc=036000291452');assert.equal(x.calls[1][1].headers.Authorization,undefined);assert.equal((await x.request('036000291452')).status,429);
});
test('cover-only save updates cover_url, not private or ranking records',()=>{
 const s=fs.readFileSync('index.html','utf8'), body=s.slice(s.indexOf('  async function saveExistingCoverOnly('),s.indexOf('  async function saveAlbum('));
 assert.match(body,/update\(\{cover_url\}\)\.eq\('id',record\.id\)/);assert.doesNotMatch(body,/album_private|play_count|recordPlay/);
 assert.match(body,/update\.is\('cover_url',null\)/);assert.match(body,/catalogCoverSelection\.identity!==albumCoverIdentity\(\)/);assert.match(s,/functions\.invoke\('barcode-catalog'/);
});
