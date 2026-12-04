import {createServer} from 'node:http';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync,writeFileSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join,extname} from 'node:path';
import {handleApi,handleMedia,json,HttpError} from './lib/api.mjs';
const root=fileURLToPath(new URL('.',import.meta.url));
mkdirSync(join(root,'data'),{recursive:true});
const sqlite=new DatabaseSync(process.env.ANCHOR_DB||join(root,'data','shop.sqlite'));
sqlite.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
sqlite.exec('CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY)');
if(!sqlite.prepare('SELECT name FROM _migrations WHERE name=?').get('0000_anchor')){
 sqlite.exec('BEGIN');try{sqlite.exec(readFileSync(join(root,'drizzle','0000_anchor.sql'),'utf8'));sqlite.prepare('INSERT INTO _migrations VALUES (?)').run('0000_anchor');sqlite.exec('COMMIT');}catch(e){sqlite.exec('ROLLBACK');throw e;}
}
function statement(sql,args=[]){return {bind(...values){return statement(sql,values);},async all(){return {results:sqlite.prepare(sql).all(...args)};},async first(){return sqlite.prepare(sql).get(...args)||null;},async run(){const r=sqlite.prepare(sql).run(...args);return {meta:{changes:Number(r.changes)}};},sql,args};}
const DB={prepare:statement,async batch(statements){sqlite.exec('BEGIN IMMEDIATE');try{const r=statements.map(s=>({meta:{changes:Number(sqlite.prepare(s.sql).run(...s.args).changes)}}));sqlite.exec('COMMIT');return r;}catch(e){sqlite.exec('ROLLBACK');throw e;}}};
const uploads=process.env.ANCHOR_UPLOADS||join(root,'data','uploads');mkdirSync(uploads,{recursive:true});
const validKey=key=>/^[a-f0-9-]+\.(jpg|png|webp)$/.test(key);
const BUCKET={async put(key,bytes){if(!validKey(key))throw new Error('Invalid image key');writeFileSync(join(uploads,key),bytes);},async get(key){if(!validKey(key)||!existsSync(join(uploads,key)))return null;return {body:readFileSync(join(uploads,key))};}};
const mime={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{
 try{
  const url=new URL(req.url,'http://'+req.headers.host);let response;
  if(url.pathname.startsWith('/api/')){
   const request=new Request(url,{method:req.method,headers:req.headers,...(!['GET','HEAD'].includes(req.method)?{body:req,duplex:'half'}:{})});
   try{response=await handleApi(request,{DB,BUCKET,CLIENT_IP:req.socket.remoteAddress});}catch(e){if(!(e instanceof HttpError))console.error(e);response=json({error:e instanceof HttpError?e.message:'serverError'},e.status||500);}
  }else if(url.pathname.startsWith('/media/')){
   response=await handleMedia(new Request(url,{method:req.method}),{BUCKET});
  }else {
   const paths={'/':'index.html','/style.css':'style.css','/app.js':'app.js','/favicon.svg':'favicon.svg'};
   const file=paths[url.pathname];
   response=file?new Response(readFileSync(join(root,'public',file)),{headers:{'Content-Type':mime[extname(file)]}}):new Response('Not found',{status:404});
  }
  res.writeHead(response.status,{...Object.fromEntries(response.headers),'X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'SAMEORIGIN'});res.end(Buffer.from(await response.arrayBuffer()));
 }catch(e){console.error(e);res.writeHead(500);res.end('Server error');}
});
server.listen(Number(process.env.PORT)||3000,'127.0.0.1',()=>console.log('Anchor Shop: http://127.0.0.1:'+(Number(process.env.PORT)||3000)));
