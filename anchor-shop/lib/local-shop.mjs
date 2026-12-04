// Browser-only edition. These accounts are a local demonstration, not a server security boundary.
const stores=['users','products','orders','settings'];
const publicUser=u=>u?{id:u.id,name:u.name,login:u.login,role:u.role}:null;
const hex=bytes=>[...new Uint8Array(bytes)].map(n=>n.toString(16).padStart(2,'0')).join('');
const uniqueId=()=>crypto.randomUUID?.()||hex(crypto.getRandomValues(new Uint8Array(16)));
async function localPassword(password,salt){
 const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(password),'PBKDF2',false,['deriveBits']);
 return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode(salt),iterations:100000,hash:'SHA-256'},key,256));
}
export function createBrowserStorage(seedProducts,adminSeed){
 let connection;
 const open=()=>connection??=new Promise((resolve,reject)=>{
  if(!globalThis.indexedDB){reject(new Error('storageUnavailable'));return;}
  const request=indexedDB.open('anchor-shop-standalone-v1',1);
  request.onupgradeneeded=()=>{
   const db=request.result;
   for(const name of stores)db.createObjectStore(name,{keyPath:'id'});
   request.transaction.objectStore('users').put({id:'anchor-admin',login:'admin',name:'Администратор',role:'admin',...adminSeed,created_at:Date.now()});
   const products=request.transaction.objectStore('products');
   seedProducts.forEach((p,index)=>products.put({...p,active:1,created_at:Date.now()+index}));
  };
  request.onerror=()=>{connection=null;reject(new Error('storageUnavailable'));};
  request.onblocked=()=>reject(new Error('storageUnavailable'));
  request.onsuccess=()=>{request.result.onversionchange=()=>{request.result.close();connection=null;};resolve(request.result);};
 });
 return async work=>{
  const db=await open();
  return new Promise((resolve,reject)=>{
   const tx=db.transaction(stores,'readwrite'),snapshot={};let remaining=stores.length,result,failure;
   tx.oncomplete=()=>resolve(result);
   tx.onerror=()=>reject(failure||new Error(tx.error?.name==='QuotaExceededError'?'storageFull':'storageUnavailable'));
   tx.onabort=()=>reject(failure||new Error('storageUnavailable'));
   for(const name of stores){const request=tx.objectStore(name).getAll();request.onsuccess=()=>{
    snapshot[name]=request.result;
    if(--remaining)return;
    try{result=work({
     all:name=>snapshot[name],
     get:(name,id)=>snapshot[name].find(row=>row.id===id),
     put:(name,row)=>{tx.objectStore(name).put(row);const index=snapshot[name].findIndex(r=>r.id===row.id);if(index<0)snapshot[name].push(row);else snapshot[name][index]=row;}
    });}catch(error){failure=error;tx.abort();}
   };}
  });
 };
}
export function createLocalShop({seedProducts,adminSeed,storage=createBrowserStorage(seedProducts,adminSeed)}){
 let queue=Promise.resolve();
 const fail=code=>{throw new Error(code);};
 const api=async(path,{method='GET',body:b={}}={})=>{
  let credentials;
  if(path==='/auth/login'||path==='/auth/register'){
   const login=String(b.login||'').trim().toLowerCase();
   if(!/^[a-z0-9_.@+-]{3,100}$/.test(login)||typeof b.password!=='string'||b.password.length<8||b.password.length>128)fail('invalidCredentials');
   if(path==='/auth/register'){
    if(typeof b.name!=='string'||!b.name.trim()||b.name.length>80)fail('invalidInput');
    const salt=hex(crypto.getRandomValues(new Uint8Array(16)));
    credentials={login,salt,password:await localPassword(b.password,salt)};
   }else{
    const user=await storage(s=>s.all('users').find(u=>u.login===login));
    const hash=await localPassword(b.password,user?.salt||adminSeed.salt);
    if(!user||hash!==user.password)fail('invalidCredentials');credentials=user;
   }
  }
  return storage(s=>{
   const user=s.get('users',s.get('settings','session')?.userId);
   const requireUser=()=>{if(!user)fail('signIn');};
   const requireAdmin=()=>{requireUser();if(user.role!=='admin')fail('forbidden');};
   const products=()=>s.all('products').filter(p=>p.active!==0);
   if(path==='/me'&&method==='GET')return {user:publicUser(user)};
   if(path==='/products'&&method==='GET')return {products:products()};
   if(path==='/auth/login'||path==='/auth/register'){
    if(method!=='POST')fail('method');let account;
    if(path==='/auth/register'){
     if(s.all('users').some(u=>u.login===credentials.login))fail('loginTaken');
     account={...credentials,id:uniqueId(),name:b.name.trim(),role:'customer',created_at:Date.now()};s.put('users',account);
    }else account=s.get('users',credentials.id);
    s.put('settings',{id:'session',userId:account.id});return {user:publicUser(account)};
   }
   if(path==='/auth/logout'&&method==='POST'){s.put('settings',{id:'session',userId:null});return {ok:true};}
   if(path==='/profile'&&method==='PATCH'){
    requireUser();if(typeof b.name!=='string'||!b.name.trim()||b.name.length>80)fail('invalidInput');
    const updated={...user,name:b.name.trim()};s.put('users',updated);return {user:publicUser(updated)};
   }
   if(path==='/orders'){
    requireUser();
    if(method==='GET')return {orders:s.all('orders').filter(o=>o.user_id===user.id).sort((a,b)=>b.created_at-a.created_at)};
    if(method==='POST'){
     if(!Array.isArray(b.items)||!b.items.length||b.items.length>30||typeof b.name!=='string'||!b.name.trim()||b.name.length>100||typeof b.phone!=='string'||!/^[+\d\s()-]{7,25}$/.test(b.phone)||typeof b.address!=='string'||b.address.trim().length<8||b.address.length>500)fail('invalidInput');
     const items=[],quantities=new Map(),seen=new Set();let total=0;
     for(const i of b.items){
      const p=products().find(p=>p.id===i.id),variant=JSON.stringify([i.id,i.size,i.color]);
      if(!p||!p.sizes.includes(i.size)||!p.colors.includes(i.color)||!Number.isInteger(i.quantity)||i.quantity<1||i.quantity>10||seen.has(variant))fail('invalidInput');
      seen.add(variant);quantities.set(p.id,(quantities.get(p.id)||0)+i.quantity);
      if(quantities.get(p.id)>p.stock)fail('outOfStock');
      items.push({id:p.id,name:p.name,name_en:p.name_en,image:p.image,size:i.size,color:i.color,quantity:i.quantity,price:p.price});total+=p.price*i.quantity;
     }
     const order={id:uniqueId(),user_id:user.id,items,total,customer:{name:b.name.trim(),phone:b.phone.trim(),address:b.address.trim()},status:'new',created_at:Date.now()};
     s.put('orders',order);for(const [id,quantity]of quantities){const p=s.get('products',id);s.put('products',{...p,stock:p.stock-quantity});}
     return {id:order.id,total};
    }
   }
   if(path.startsWith('/admin/')){
    requireAdmin();
    if(path==='/admin/images'&&method==='POST'){
     const match=String(b.image||'').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
     if(!match)fail('invalidImage');if(match[2].length>2400000)fail('tooLarge');
     let bytes;try{bytes=Uint8Array.from(atob(match[2]),c=>c.charCodeAt(0));}catch{fail('invalidImage');}
     if(bytes.length>1800000)fail('tooLarge');
     const signature=String.fromCharCode(...bytes.slice(0,12));
     if(!(match[1]==='jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:match[1]==='png'?signature.startsWith('\x89PNG\r\n\x1a\n'):signature.startsWith('RIFF')&&signature.slice(8)==='WEBP'))fail('invalidImage');
     return {url:b.image};
    }
    if(path==='/admin/products'&&method==='GET')return {products:products().sort((a,b)=>b.created_at-a.created_at)};
    const productMatch=path.match(/^\/admin\/products\/([a-zA-Z0-9-]+)$/);
    if((path==='/admin/products'&&method==='POST')||(productMatch&&method==='PUT')){
     const old=productMatch?s.get('products',productMatch[1]):null;if(productMatch&&(!old||old.active===0))fail('notFound');
     for(const key of ['name','name_en','description','description_en'])if(typeof b[key]!=='string'||!b[key].trim()||b[key].length>(key.startsWith('description')?3000:100))fail('invalidInput');
     if(!['tshirts','hoodies','trousers','shirts','outerwear','accessories','knitwear'].includes(b.category)||!['unisex','women','men'].includes(b.gender)||!['','new','sale','bestseller'].includes(b.tag)||!Number.isInteger(b.price)||b.price<1||b.price>10000000||!Number.isInteger(b.stock)||b.stock<0||b.stock>10000||(b.old_price!==null&&(!Number.isInteger(b.old_price)||b.old_price<=b.price||b.old_price>10000000)))fail('invalidInput');
     if(!Array.isArray(b.sizes)||!b.sizes.length||b.sizes.length>7||b.sizes.some(z=>!['XS','S','M','L','XL','XXL','ONE SIZE'].includes(z))||!Array.isArray(b.colors)||!b.colors.length||b.colors.length>8||b.colors.some(z=>!/^#[a-f0-9]{6}$/i.test(z)))fail('invalidInput');
     if(typeof b.image!=='string'||!(/^https:\/\//.test(b.image)||/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(b.image)))fail('invalidImage');
     const p={id:old?.id||uniqueId(),name:b.name.trim(),name_en:b.name_en.trim(),description:b.description.trim(),description_en:b.description_en.trim(),category:b.category,gender:b.gender,tag:b.tag,price:b.price,old_price:b.old_price,stock:b.stock,image:b.image,sizes:b.sizes,colors:b.colors,active:1,created_at:old?.created_at||Date.now()};s.put('products',p);return {product:p,ok:true};
    }
    if(productMatch&&method==='DELETE'){const p=s.get('products',productMatch[1]);if(!p||p.active===0)fail('notFound');s.put('products',{...p,active:0});return {ok:true};}
    if(path==='/admin/orders'&&method==='GET')return {orders:s.all('orders').sort((a,b)=>b.created_at-a.created_at)};
    const orderMatch=path.match(/^\/admin\/orders\/([a-zA-Z0-9-]+)$/);
    if(orderMatch&&method==='PATCH'){
     if(!['new','confirmed','shipped','completed'].includes(b.status))fail('invalidInput');const o=s.get('orders',orderMatch[1]);if(!o)fail('notFound');s.put('orders',{...o,status:b.status});return {ok:true};
    }
   }
   fail('notFound');
  });
 };
 return (path,options)=>{const task=queue.then(()=>api(path,options));queue=task.catch(()=>{});return task;};
}
