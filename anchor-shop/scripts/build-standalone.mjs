import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {seedProducts,adminSeed} from '../lib/seed.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const cache=join(root,'outputs','standalone-assets');mkdirSync(cache,{recursive:true});
async function dataUrl(url){
 const key=createHash('sha256').update(url).digest('hex'),file=join(cache,key+'.txt');
 if(existsSync(file))return readFileSync(file,'utf8');
 const response=await fetch(url);if(!response.ok)throw new Error('Asset download failed: '+response.status+' '+url);
 const mime=response.headers.get('content-type')?.split(';')[0];if(!mime?.startsWith('image/')&&!mime?.includes('font')&&!mime?.includes('octet-stream'))throw new Error('Unexpected asset type: '+mime);
 const result=`data:${mime};base64,${Buffer.from(await response.arrayBuffer()).toString('base64')}`;writeFileSync(file,result);return result;
}
let html=readFileSync(join(root,'public','index.html'),'utf8');
let css=readFileSync(join(root,'public','style.css'),'utf8');
const fontImport=css.match(/@import url\('([^']+)'\);/);
if(fontImport){
 let bundledFonts='';
 for(const fontUrl of ['https://cdn.jsdelivr.net/npm/@fontsource/prata/400.css','https://cdn.jsdelivr.net/npm/@fontsource-variable/manrope/index.css']){
  const response=await fetch(fontUrl);if(!response.ok)throw new Error('Font stylesheet unavailable: '+response.status);let fontCss=await response.text();
  const matches=[...fontCss.matchAll(/url\((['"]?)([^)'"\s]+)\1\)/g)];
  for(const match of matches)fontCss=fontCss.split(match[0]).join('url('+await dataUrl(new URL(match[2],fontUrl).href)+')');
  bundledFonts+=fontCss+'\n';
 }
 bundledFonts=bundledFonts.replaceAll('Manrope Variable','Manrope');
 css=css.replace(fontImport[0],()=>bundledFonts);
}
const pictures=[...new Set([...html.matchAll(/src="(https:[^"]+)"/g)].map(m=>m[1]).concat(seedProducts.map(p=>p.image)))];
const images=new Map(await Promise.all(pictures.map(async url=>[url,await dataUrl(url)])));
for(const [url,data] of images)html=html.split(url).join(data);
const seeds=seedProducts.map(p=>({...p,image:images.get(p.image)}));
const runtime=readFileSync(join(root,'lib','local-shop.mjs'),'utf8').replace(/^export /gm,'');
let app=readFileSync(join(root,'public','app.js'),'utf8');
const overrides={
 ru:{season:'Локальная версия · данные в этом браузере',registerNote:'Профиль будет сохранён в этом браузере.',checkout:'Сохранить заказ',checkoutNote:'Заказ сохраняется только в этом браузере и не отправляется в магазин.',orderIntro:'Это локальная версия магазина. Сохрани заказ для примера; данные не отправляются продавцу, оплата не производится.',submitOrder:'Сохранить заказ',orderSuccess:'Заказ сохранён',orderSuccessNote:'Этот заказ доступен в личном кабинете только в текущем браузере. В магазин он не отправлен.',deliveryText:'В этой локальной версии можно сохранить пример заказа. Доставка, отправка заявки продавцу и оплата не подключены.',privacyText:'Профили, хеши паролей, товары и заказы сохраняются в хранилище этого браузера. Они не отправляются на сервер. Вход администратора демонстрационный и не обеспечивает серверную защиту.',privacyText2:'Тема, язык, избранное и корзина также хранятся в браузере. Очистка данных браузера удалит сохранённые сведения. Файл index.html сам по себе не содержит внесённые тобой изменения.',storageUnavailable:'Хранилище недоступно. Открой файл в обычном окне Chrome или Edge и разреши сохранение данных.',storageFull:'В хранилище браузера нет места. Попробуй загрузить фото меньшего размера.'},
 en:{season:'Local edition · saved in this browser',registerNote:'Your profile will be saved in this browser.',checkout:'Save order',checkoutNote:'This order is saved only in this browser. It is not sent to the shop.',orderIntro:'This is the local edition. Save a sample order; nothing is sent to a seller and no payment is collected.',submitOrder:'Save order',orderSuccess:'Order saved',orderSuccessNote:'This order is available in your account in this browser only. It has not been sent to the shop.',deliveryText:'This local edition lets you save a sample order. Delivery, sending requests to a seller and payment are not connected.',privacyText:'Profiles, password hashes, products and orders are stored in this browser. No data is sent to a server. The administrator login is a local demonstration, not a server security boundary.',privacyText2:'Theme, language, favourites and your bag are also stored in this browser. Clearing browser data removes your saved records. The index.html file itself does not include your edits.',storageUnavailable:'Browser storage is unavailable. Open this file in a regular Chrome or Edge window and allow storage.',storageFull:'Browser storage is full. Try a smaller image.'}
};
const apiPattern=/async function api\(path,options=\{\}\)\{[^\r\n]+\}/;
if(!apiPattern.test(app))throw new Error('API adapter not found');
app=app.replace(apiPattern,()=>`const api=createLocalShop({seedProducts:${JSON.stringify(seeds)},adminSeed:${JSON.stringify(adminSeed)}});`);
const marker='const t=(key)=>';if(!app.includes(marker))throw new Error('Translation insertion point not found');
app=app.replace(marker,()=>`for(const [language,values]of Object.entries(${JSON.stringify(overrides)}))Object.assign(strings[language],values);\n${marker}`);
app=app.split("p.image.startsWith('/media/')").join("p.image.startsWith('data:')");
const favicon='data:image/svg+xml,'+encodeURIComponent(readFileSync(join(root,'public','favicon.svg'),'utf8'));
html=html.replace('href="/favicon.svg"',()=>`href="${favicon}"`)
 .replace('<link rel="stylesheet" href="/style.css">',()=>`<style>\n${css}\n</style>`)
 .replace(/\s*<script src="\/app.js" defer><\/script>/,'');
const safeScript=(runtime+'\n'+app).replace(/<\/script/gi,'<\\/script');
html=html.replace('</body>',()=>`<script>\n${safeScript}\n</script>\n</body>`);
writeFileSync(join(root,'index.html'),html);
console.log(`Standalone index.html built: ${(Buffer.byteLength(html)/1024/1024).toFixed(2)} MB, ${images.size} embedded images, no server required.`);
