// Supabase Edge Function: aladin-music-catalog
// Configure ALADIN_TTB_KEY as an Edge Function secret. Do not commit the key.
const cors={"Access-Control-Allow-Origin":"https://kimtaehoon765.github.io","Access-Control-Allow-Headers":"authorization, apikey, x-client-info, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
function validBarcode(code:unknown):code is string {
  if(typeof code!=="string"||!/^\d{8}(?:\d{4}(?:\d{1,2})?)?$/.test(code))return false;
  let sum=0;for(let i=code.length-2,j=0;i>=0;i--,j++)sum+=Number(code[i])*(j%2===0?3:1);
  return (10-sum%10)%10===Number(code.at(-1));
}
const safeText=(s:unknown,n=250)=>String(s??"").replace(/<[^>]*>/g,"").trim().slice(0,n);
const safeHttps=(s:unknown)=>{try{const u=new URL(String(s??""));return u.protocol==="https:"&&!u.username&&!u.password?u.href:"";}catch{return "";}};
Deno.serve(async req=>{
  if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
  if(req.method!=="POST")return reply({error:"Method not allowed"},405);
  const auth=req.headers.get("Authorization");
  if(!auth?.startsWith("Bearer "))return reply({error:"Login required"},401);
  try{
    const base=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY");
    if(!base||!anon)return reply({error:"Supabase configuration missing"},500);
    const check=await fetch(base+"/rest/v1/rpc/is_collection_admin",{method:"POST",headers:{Authorization:auth,apikey:anon,"Content-Type":"application/json"},body:"{}",signal:AbortSignal.timeout(5000)});
    if(!check.ok||await check.json()!==true)return reply({error:"Administrator required"},403);
    const body=await req.json();
    if(!validBarcode(body?.barcode))return reply({error:"Invalid barcode"},400);
    const key=Deno.env.get("ALADIN_TTB_KEY");
    if(!key)return reply({error:"알라딘 API 키 미설정 (ALADIN_TTB_KEY)"},503);
    const url=new URL("https://www.aladin.co.kr/ttb/api/ItemSearch.aspx");
    url.search=new URLSearchParams({ttbkey:key,Query:body.barcode,QueryType:"Keyword",SearchTarget:"Music",MaxResults:"20",start:"1",Cover:"Big",output:"JS",Version:"20131101"}).toString();
    const response=await fetch(url,{headers:{Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(12000)});
    if(!response.ok)return reply({error:"알라딘 API HTTP "+response.status},502);
    const data=await response.json();
    if(!Array.isArray(data.item))return reply({error:"알라딘 응답 형식 오류 또는 검색 제한"},502);
    const items=data.item.map((x:Record<string,unknown>)=>({
      title:safeText(x.title),artist:safeText(x.author,200),label:safeText(x.publisher,150),
      year:/^\d{4}/.test(String(x.pubDate??""))?String(x.pubDate).slice(0,4):"",
      barcode:safeText(x.isbn13||x.isbn,20),cover:safeHttps(x.cover),link:safeHttps(x.link)
    })).filter((x:{title:string;barcode:string})=>x.title&&x.barcode===body.barcode);
    return reply({items,matched:items.length,total:Number(data.totalResults)||0});
  }catch{return reply({error:"알라딘 API 연결 또는 응답 처리 실패"},502);}
});
