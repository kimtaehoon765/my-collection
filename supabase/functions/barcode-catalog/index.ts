const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, x-client-info, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
let nextRequest=0;
function validCode(code:unknown):code is string{
 if(typeof code!=="string"||!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code))return false;
 let sum=0;for(let i=code.length-2,j=0;i>=0;i--,j++)sum+=Number(code[i])*(j%2===0?3:1);
 return (10-sum%10)%10===Number(code.at(-1));
}
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="POST")return reply({error:"Method not allowed"},405);
 const auth=req.headers.get("Authorization");if(!auth?.startsWith("Bearer "))return reply({error:"Login required"},401);
 try{
  const base=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_ANON_KEY");
  if(!base||!key)return reply({error:"Configuration error"},500);
  const check=await fetch(base+"/rest/v1/rpc/is_collection_admin",{method:"POST",headers:{Authorization:auth,apikey:key,"Content-Type":"application/json"},body:"{}",signal:AbortSignal.timeout(5000)});
  if(!check.ok||await check.json()!==true)return reply({error:"Administrator required"},403);
  const b=await req.json();if(!validCode(b?.barcode))return reply({error:"Invalid barcode"},400);
  if(Date.now()<nextRequest)return reply({error:"Please retry after 10 seconds"},429);
  nextRequest=Date.now()+10000;
  const url=new URL("https://api.upcitemdb.com/prod/trial/lookup");url.searchParams.set("upc",b.barcode);
  const res=await fetch(url,{headers:{Accept:"application/json"},signal:AbortSignal.timeout(12000),redirect:"error"});
  if(!res.ok)return reply({error:"UPC catalog HTTP "+res.status},res.status===429?429:502);
  const data=await res.json();if(!Array.isArray(data.items))return reply({error:"Invalid response"},502);
  return reply({items:data.items.slice(0,20).map((x:Record<string,unknown>)=>({title:x.title,brand:x.brand,upc:x.upc,ean:x.ean,images:Array.isArray(x.images)?x.images.slice(0,1):[]}))});
 }catch{return reply({error:"Catalog connection failed"},502);}
});
