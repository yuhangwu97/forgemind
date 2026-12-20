// Local read-only service desk export with short-lived client credentials.
// For a private workstation only. Production customers supply their own IdP.
import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [file, keyFile] = process.argv.slice(2);
if (!isAbsolute(file || "") || !isAbsolute(keyFile || ""))
  throw Error("Provide absolute paths to the coverage database and a private key");
const key = readFileSync(keyFile, "utf8").trim();
if (!/^[a-f0-9]{64}$/.test(key)) throw Error("Use a dedicated hex key of 32 bytes");
const basic = "Basic " + Buffer.from("service-desk:"+key).toString("base64");
const leases = new Map();
const ttl = 30;
const db = new DatabaseSync(file, {readOnly:true,allowExtension:false,timeout:500});
db.exec("PRAGMA query_only=ON;PRAGMA trusted_schema=OFF");
const lookup = db.prepare("SELECT project_id, level, remaining FROM contracts WHERE contract_id=?");
const active = (name, time) => (leases.get(name) || 0) > time;
const http = createServer({requestTimeout:5000},async (req,res)=>{
  const send=(code,data)=>res.writeHead(code,{"Content-Type":"application/json","Cache-Control":"no-store"}).end(JSON.stringify(data));
  const auth=req.headers.authorization || "";
  const now = Date.now();
  if(req.headers.origin || req.headers.host!=="127.0.0.1:18892") return send(403,{error:"denied"});
  if(req.method==="POST" && req.url==="/oauth/token"){
    if(Buffer.byteLength(auth)!==Buffer.byteLength(basic)||!timingSafeEqual(Buffer.from(auth),Buffer.from(basic)))
      return send(401,{error:"invalid_client"});
    if(!req.headers["content-type"]?.startsWith("application/x-www-form-urlencoded"))
      return send(415,{error:"invalid_request"});
    let body="";
    try {
      for await (const chunk of req){
        body+=chunk;
        if(body.length>256) return send(413,{error:"invalid_request"});
      }
    } catch {return res.destroy()}
    const params=new URLSearchParams(body);
    if(params.get("grant_type")!=="client_credentials" || params.get("scope")!=="coverage.read")
      return send(400,{error:"invalid_scope"});
    for (const name of leases.keys()) if(!active(name,now)) leases.delete(name);
    if (leases.size>=64) return send(429,{error:"busy"});
    const token=randomBytes(32).toString("hex");
    leases.set("Bearer "+token,Date.now()+ttl*1000);
    console.log(new Date().toISOString(),"issued",ttl);
    return send(200,{token_type:"Bearer",access_token:token,expires_in:ttl,scope:"coverage.read"});
  }
  if(!active(auth,now))return send(401,{error:"unauthorized"});
  const id=/^\/contracts\/([a-zA-Z0-9_-]{1,48})$/.exec(req.url)?.[1];
  if(req.method!=="GET"||!id)return send(404,{error:"not_found"});
  try{
    const row=lookup.get(id);
    if(!row)return send(404,{error:"not_found"});
    if(typeof row.project_id!=="string" || !row.project_id.trim() || row.project_id.length>100 || typeof row.level!=="string" || !row.level.trim() || !Number.isSafeInteger(row.remaining))
      return send(422,{error:"invalid_contract"});
    return send(200,row);
  }catch{return send(503,{error:"unavailable"})}
});
http.listen(18892,"127.0.0.1");
