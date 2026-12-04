import {adminSeed, seedProducts} from './seed.mjs';
const hex = b => Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const digest = async s => hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)));
async function passwordHash(password,salt) {
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode(salt),iterations:100000,hash:'SHA-256'},key,256));
}
function equal(a,b) {let d=a.length^b.length;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
export class HttpError extends Error {constructor(status,code){super(code);this.status=status;}}
const fail=(status,code)=>{throw new HttpError(status,code);};
export const json=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...headers}});
const all=async(db,sql,...args)=>(await db.prepare(sql).bind(...args).all()).results;
const first=(db,sql,...args)=>db.prepare(sql).bind(...args).first();
const run=(db,sql,...args)=>db.prepare(sql).bind(...args).run();
const safeUser=u=>u?{id:u.id,login:u.login,name:u.name,role:u.role}:null;
const product=p=>({...p,sizes:JSON.parse(p.sizes),colors:JSON.parse(p.colors)});
const cookie=(token,request,maxAge=604800)=>`anchor_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${new URL(request.url).protocol==='https:'?'; Secure':''}`;
const initCache=new WeakMap();
export async function handleMedia(request,env){
 const path=new URL(request.url).pathname;
 if(!['GET','HEAD'].includes(request.method)||!/^\/media\/[a-f0-9-]+\.(jpg|png|webp)$/.test(path))return new Response('Not found',{status:404});
 const key=path.slice(7),object=await env.BUCKET.get(key);
 if(!object)return new Response('Not found',{status:404});
 const type=key.endsWith('.jpg')?'jpeg':key.split('.').pop();
 return new Response(request.method==='HEAD'?null:object.body,{headers:{'Content-Type':'image/'+type,'Cache-Control':'public, max-age=31536000, immutable'}});
}
async function initialize(db) {
 if(!initCache.has(db))initCache.set(db,(async()=>{
  await run(db,'INSERT OR IGNORE INTO users (id,login,name,password,salt,role,created_at) VALUES (?,?,?,?,?,?,?)','anchor-admin','admin','Администратор',adminSeed.password,adminSeed.salt,'admin',Date.now());
  await db.batch(seedProducts.map(p=>db.prepare('INSERT OR IGNORE INTO products (id,name,name_en,category,gender,price,old_price,image,description,description_en,sizes,colors,tag,stock,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(p.id,p.name,p.name_en,p.category,p.gender,p.price,p.old_price,p.image,p.description,p.description_en,JSON.stringify(p.sizes),JSON.stringify(p.colors),p.tag,p.stock,Date.now())));
 })().catch(e=>{initCache.delete(db);throw e;}));
 await initCache.get(db);
}
async function body(request){
 if(Number(request.headers.get('content-length'))>2800000)fail(413,'tooLarge');
 let bytes=0;const chunks=[];if(!request.body)return {};
 for await(const chunk of request.body){bytes+=chunk.byteLength;if(bytes>2800000)fail(413,'tooLarge');chunks.push(chunk);}
 const data=new Uint8Array(bytes);let i=0;for(const c of chunks){data.set(c,i);i+=c.length;}
 try{return JSON.parse(new TextDecoder().decode(data));}catch{fail(400,'invalidInput');}
}
async function rateLimit(db,key) {
 const now=Date.now();
 await run(db,'INSERT INTO rate_limits (key,attempts,expires_at) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN expires_at < ? THEN 1 ELSE attempts+1 END, expires_at=CASE WHEN expires_at < ? THEN excluded.expires_at ELSE expires_at END',key,now+900000,now,now);
 const entry=await first(db,'SELECT attempts FROM rate_limits WHERE key=?',key);
 if(entry.attempts>20)fail(429,'tooMany');
}
function validateProduct(b){
 const categories=['tshirts','hoodies','trousers','shirts','outerwear','accessories','knitwear'];
 const text=(v,max,min=1)=>typeof v==='string'&&v.trim().length>=min&&v.length<=max;
 if(!text(b.name,100)||!text(b.name_en,100)||!categories.includes(b.category)||!['women','men','unisex'].includes(b.gender)||!Number.isInteger(b.price)||b.price<1||b.price>10000000||!Number.isInteger(b.stock)||b.stock<0||b.stock>10000)fail(400,'invalidInput');
 if(b.old_price!==null&&(!Number.isInteger(b.old_price)||b.old_price<=b.price||b.old_price>10000000))fail(400,'invalidInput');
 if(!text(b.description,3000)||!text(b.description_en,3000)||!['','new','sale','bestseller'].includes(b.tag))fail(400,'invalidInput');
 if(!Array.isArray(b.sizes)||!b.sizes.length||b.sizes.length>10||b.sizes.some(s=>!['XS','S','M','L','XL','XXL','ONE SIZE'].includes(s)))fail(400,'invalidInput');
 if(!Array.isArray(b.colors)||!b.colors.length||b.colors.length>8||b.colors.some(c=>!/^#[0-9a-f]{6}$/i.test(c)))fail(400,'invalidInput');
 if(!text(b.image,2048)||!(/^https:\/\//.test(b.image)||/^\/media\/[a-f0-9-]+\.(jpg|png|webp)$/.test(b.image)))fail(400,'invalidImage');
 return b;
}
export async function handleApi(request,env){
 const db=env.DB;await initialize(db);
 const url=new URL(request.url),path=url.pathname,method=request.method;
 if(!['GET','HEAD'].includes(method)){
  const origin=request.headers.get('origin');
  if(origin&&origin!==url.origin)fail(403,'forbidden');
  if(!request.headers.get('content-type')?.includes('application/json'))fail(415,'invalidInput');
 }
 const token=request.headers.get('cookie')?.match(/(?:^|;\s*)anchor_session=([a-f0-9]+)/)?.[1];
 const user=token?await first(db,'SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>?',await digest(token),Date.now()):null;
 if(path==='/api/me'&&method==='GET')return json({user:safeUser(user)});
 if(path==='/api/products'&&method==='GET')return json({products:(await all(db,'SELECT * FROM products WHERE active=1 ORDER BY created_at,id')).map(product)});
 if(path==='/api/auth/register'||path==='/api/auth/login'){
  if(method!=='POST')fail(405,'method');
  const b=await body(request),login=String(b.login||'').trim().toLowerCase();
  await rateLimit(db,'auth:'+ (request.headers.get('cf-connecting-ip')||env.CLIENT_IP||'local'));
  if(!/^[a-z0-9_.@+-]{3,100}$/.test(login)||typeof b.password!=='string'||b.password.length<8||b.password.length>128)fail(400,'invalidCredentials');
  let account=await first(db,'SELECT * FROM users WHERE login=?',login);
  if(path.endsWith('register')){
   if(account)fail(409,'loginTaken');
   if(typeof b.name!=='string'||!b.name.trim()||b.name.length>80)fail(400,'invalidInput');
   const salt=random(),id=crypto.randomUUID();
   try{await run(db,'INSERT INTO users (id,login,name,password,salt,role,created_at) VALUES (?,?,?,?,?,?,?)',id,login,b.name.trim(),await passwordHash(b.password,salt),salt,'customer',Date.now());}catch(e){if(String(e).includes('UNIQUE'))fail(409,'loginTaken');throw e;}
   account=await first(db,'SELECT * FROM users WHERE id=?',id);
  }else {
   const computed=await passwordHash(b.password,account?.salt||adminSeed.salt);
   if(!account||!equal(computed,account.password))fail(401,'invalidCredentials');
  }
  const session=random();
  await run(db,'DELETE FROM sessions WHERE expires_at<?',Date.now());
  await run(db,'INSERT INTO sessions (token,user_id,expires_at) VALUES (?,?,?)',await digest(session),account.id,Date.now()+604800000);
  return json({user:safeUser(account)},200,{'Set-Cookie':cookie(session,request)});
 }
 if(path==='/api/auth/logout'&&method==='POST'){
  if(token)await run(db,'DELETE FROM sessions WHERE token=?',await digest(token));
  return json({ok:true},200,{'Set-Cookie':cookie('',request,0)});
 }
 if(path==='/api/profile'&&method==='PATCH'){
  if(!user)fail(401,'signIn');const b=await body(request);
  if(typeof b.name!=='string'||!b.name.trim()||b.name.length>80)fail(400,'invalidInput');
  await run(db,'UPDATE users SET name=? WHERE id=?',b.name.trim(),user.id);
  return json({user:{...safeUser(user),name:b.name.trim()}});
 }
 if(path==='/api/orders'){
  if(!user)fail(401,'signIn');
  if(method==='GET')return json({orders:(await all(db,'SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC',user.id)).map(o=>({...o,items:JSON.parse(o.items),customer:JSON.parse(o.customer)}))});
  if(method==='POST'){
   const b=await body(request);await rateLimit(db,'orders:'+user.id);
   if(!Array.isArray(b.items)||!b.items.length||b.items.length>30||typeof b.name!=='string'||!b.name.trim()||b.name.length>100||typeof b.phone!=='string'||!/^[+\d\s()-]{7,25}$/.test(b.phone)||typeof b.address!=='string'||b.address.trim().length<8||b.address.length>500)fail(400,'invalidInput');
   const items=[],seen=new Set(),quantities=new Map();let total=0;
   for(const item of b.items){
    const p=await first(db,'SELECT * FROM products WHERE id=? AND active=1',String(item.id));
    const variant=JSON.stringify([item.id,item.size,item.color]);
    if(!p||!JSON.parse(p.sizes).includes(item.size)||!JSON.parse(p.colors).includes(item.color)||!Number.isInteger(item.quantity)||item.quantity<1||item.quantity>10||seen.has(variant))fail(400,'invalidInput');
    seen.add(variant);quantities.set(p.id,(quantities.get(p.id)||0)+item.quantity);if(p.stock<quantities.get(p.id))fail(409,'outOfStock');
    items.push({id:p.id,name:p.name,name_en:p.name_en,image:p.image,size:item.size,color:item.color,quantity:item.quantity,price:p.price});total+=p.price*item.quantity;
   }
   const id=crypto.randomUUID(),now=Date.now();
   // The insert and decrements share one transaction. Each stock predicate is rechecked atomically.
   const stockEntries=[...quantities];
   const predicates=stockEntries.map(()=>'(SELECT stock FROM products WHERE id=? AND active=1)>=?').join(' AND ');
   const stockArgs=stockEntries.flat();
   const results=await db.batch([
    db.prepare(`INSERT INTO orders (id,user_id,items,total,customer,status,created_at) SELECT ?,?,?,?,?,?,? WHERE ${predicates}`).bind(id,user.id,JSON.stringify(items),total,JSON.stringify({name:b.name.trim(),phone:b.phone.trim(),address:b.address.trim()}),'new',now,...stockArgs),
    ...stockEntries.map(([productId,quantity])=>db.prepare('UPDATE products SET stock=stock-? WHERE id=? AND EXISTS (SELECT 1 FROM orders WHERE id=?)').bind(quantity,productId,id))
   ]);
   if(!results[0].meta.changes)fail(409,'outOfStock');
   return json({id,total},201);
  }
 }
 if(path.startsWith('/api/admin/')){
  if(!user)fail(401,'signIn');if(user.role!=='admin')fail(403,'forbidden');
  if(path==='/api/admin/images'&&method==='POST'){
   const b=await body(request),match=String(b.image||'').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
   if(!match)fail(400,'invalidImage');
   let bytes;try{bytes=Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0));}catch{fail(400,'invalidImage');}
   if(bytes.length>1800000)fail(413,'tooLarge');
   const type=match[1],signature=String.fromCharCode(...bytes.slice(0,12));
   const valid=type==='jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:type==='png'?signature.startsWith('\x89PNG\r\n\x1a\n'):signature.startsWith('RIFF')&&signature.slice(8)==='WEBP';
   if(!valid)fail(400,'invalidImage');
   const key=crypto.randomUUID()+'.'+(type==='jpeg'?'jpg':type);
   await env.BUCKET.put(key,bytes,{httpMetadata:{contentType:'image/'+type}});
   return json({url:'/media/'+key},201);
  }
  if(path==='/api/admin/products'&&method==='GET')return json({products:(await all(db,'SELECT * FROM products WHERE active=1 ORDER BY created_at DESC')).map(product)});
  if(path==='/api/admin/products'&&method==='POST'){
   const b=validateProduct(await body(request)),id=crypto.randomUUID();
   await run(db,'INSERT INTO products (id,name,name_en,category,gender,price,old_price,image,description,description_en,sizes,colors,tag,stock,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',id,b.name.trim(),b.name_en.trim(),b.category,b.gender,b.price,b.old_price,b.image,b.description.trim(),b.description_en.trim(),JSON.stringify(b.sizes),JSON.stringify(b.colors),b.tag,b.stock,Date.now());
   return json({product:product(await first(db,'SELECT * FROM products WHERE id=?',id))},201);
  }
  const match=path.match(/^\/api\/admin\/products\/([a-zA-Z0-9-]+)$/);
  if(match){
   const p=await first(db,'SELECT id FROM products WHERE id=? AND active=1',match[1]);if(!p)fail(404,'notFound');
   if(method==='DELETE'){await run(db,'UPDATE products SET active=0 WHERE id=?',p.id);return json({ok:true});}
   if(method==='PUT'){
    const b=validateProduct(await body(request));
    await run(db,'UPDATE products SET name=?,name_en=?,category=?,gender=?,price=?,old_price=?,image=?,description=?,description_en=?,sizes=?,colors=?,tag=?,stock=? WHERE id=?',b.name.trim(),b.name_en.trim(),b.category,b.gender,b.price,b.old_price,b.image,b.description.trim(),b.description_en.trim(),JSON.stringify(b.sizes),JSON.stringify(b.colors),b.tag,b.stock,p.id);
    return json({ok:true});
   }
  }
  if(path==='/api/admin/orders'&&method==='GET')return json({orders:(await all(db,'SELECT * FROM orders ORDER BY created_at DESC')).map(o=>({...o,items:JSON.parse(o.items),customer:JSON.parse(o.customer)}))});
  const order=path.match(/^\/api\/admin\/orders\/([a-zA-Z0-9-]+)$/);
  if(order&&method==='PATCH'){
   const b=await body(request);if(!['new','confirmed','shipped','completed'].includes(b.status))fail(400,'invalidInput');
   await run(db,'UPDATE orders SET status=? WHERE id=?',b.status,order[1]);return json({ok:true});
  }
 }
 fail(404,'notFound');
}
