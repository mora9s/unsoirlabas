const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const builds=process.env.BUILDS;if(!builds)throw Error('BUILDS required');
const origin='http://localhost';
const normalize=k=>new URL(typeof k==='string'?k:k.url,origin).href;
const digest=x=>crypto.createHash('sha256').update(x).digest('hex');
async function run(scope,test){
 const stores=new Map(),reg={scope:origin+scope,active:null,installing:null,waiting:null};let barrier=null,quota=false;
 class Cache {constructor(name){this.name=name;this.data=new Map()}
  async match(k){k=normalize(k);if(barrier && this.name===barrier.name && k.endsWith('__offline_receipt__') && --barrier.remaining===0){const b=barrier;barrier=null;b.hit();await b.resume}return this.data.get(k)?.clone()}
  async put(k,v){k=normalize(k);if(quota&&k.endsWith('__offline_predecessor__'))throw new DOMException('quota','QuotaExceededError');this.data.set(k,v.clone())}
  async delete(k){return this.data.delete(normalize(k))} async keys(){return [...this.data.keys()].map(url=>({url}))}}
 const caches={async open(n){if(!stores.has(n))stores.set(n,new Cache(n));return stores.get(n)},async keys(){return [...stores.keys()]},async delete(n){return stores.delete(n)}};
 let currentBuild=1;
 function worker(i){const file=path.join(builds,String(i),scope,'offline-worker.js');const code=fs.readFileSync(file,'utf8'),listeners={};const self={registration:reg,navigator:{locks:{request:async(_,f)=>f()}},clients:{claim:async()=>{}},location:{origin},addEventListener:(n,f)=>listeners[n]=f};
 class Req extends Request{constructor(url,opts){super(normalize(url),opts)}}
 const fetch=async req=>{let p=new URL(req.url).pathname;if(p==='/')p='/index.html';if(p==='/espace-local/')p+='index.html';try{let b=fs.readFileSync(path.join(builds,String(currentBuild),p));return new Response(b,{headers:{'content-type':p.endsWith('.html')?'text/html':'application/octet-stream'}})}catch{return new Response('',{status:404})}};
 class Channel{constructor(){this.port1={close(){}};this.port2={postMessage:v=>this.port1.onmessage?.({data:v})}}}
 vm.runInNewContext(code,{self,caches,Request:Req,Response,URL,MessageChannel:Channel,fetch,setTimeout,clearTimeout,crypto,console});
 const event=async name=>{let promise;listeners[name]({waitUntil:p=>promise=p});return promise};
 return {event,postMessage:(_,ports)=>listeners.message({data:'STATUS',ports,waitUntil(){}})} }
 const version=i=>JSON.parse(fs.readFileSync(path.join(builds,String(i),scope,'offline-version.json'))).version;
 async function install(i){currentBuild=i;const w=worker(i);reg.installing=w;try{await w.event('install')}finally{reg.installing=null}return w}
 async function activate(w){reg.active=w;await w.event('activate')}
 async function snap(n){const c=await caches.open(n),out={};for(const [k,v] of [...c.data].sort())out[k]=digest(Buffer.from(await v.clone().arrayBuffer()));return out}
 const a=await install(1);await activate(a);const b=await install(2);await activate(b);
 const meta=await caches.open(version(1).replace(/[a-f0-9]{16}$/,'lineage-v1-'+(scope==='/'?'legacy':'workspace')));
 const ledgerKey=scope+'__offline_lineage__', proofKey=scope+'__offline_activation__/'+version(1);
 const old=await snap(version(1)), oldCache=await caches.open(version(1));
 const saved=[...oldCache.data].map(([k,v])=>[k,v.clone()]);
 let armed=true,hit=0, intentSeen=false;
 const metaPut=meta.put.bind(meta),metaDelete=meta.delete.bind(meta),cacheDelete=caches.delete.bind(caches);
 const fault=(point)=>{if(armed && (test===point || test==='rollback-'+point || test==='restore-interrupted-'+point || test==='previous-'+point || (test.startsWith('republish-') && point==='after-delete'))){armed=false;hit++;throw new Error('injected '+point)}};
 meta.put=async(k,v)=>{const body=await v.clone().json(),key=normalize(k);let point;
  if(key.endsWith('__offline_lineage__')){if(body.retiring){point='intent';intentSeen=true}else if(intentSeen)point='final';}
  if(key.includes('__offline_activation__/') && body.retired===true)point='revoke';
  if(point)fault('before-'+point);await metaPut(k,v);if(point)fault('after-'+point);
 };
 meta.delete=async(k)=>{if(normalize(k).includes('__offline_activation__/')){fault('before-proof-delete');const v=await metaDelete(k);fault('after-proof-delete');return v}return metaDelete(k)};
 caches.delete=async(n)=>{if(n===version(1)){fault('before-delete');const v=await cacheDelete(n);fault('after-delete');return v}return cacheDelete(n)};
 const c=await install(3);await activate(c);
 if(test.startsWith('republish-')){
  assert.equal(hit,1);assert(!(await caches.keys()).includes(version(1)));
  const superseded=await (await meta.match(ledgerKey)).json();assert.equal(superseded.retiring.name,version(1));
  const again=await install(1), newCache=await caches.open(version(1));
  const publication=(await (await newCache.match(scope+'__offline_receipt__')).json()).publication;
  assert.notEqual(publication,superseded.retiring.publication);
  const before=await snap(version(1));
  if(test==='republish-current'){
   await activate(again);assert.deepEqual(await snap(version(1)),before);
   const ledger=await (await meta.match(ledgerKey)).json();assert.equal(ledger.current,version(1));assert(!ledger.retiring);
   assert.equal((await (await meta.match(proofKey)).json()).publication,publication);
  }else{
   // The worker can already be active, but its bookkeeping may have failed.
   reg.active=again;
  }
  const d=await install(4);await activate(d);assert.deepEqual(await snap(version(1)),before);
  const ledger=await (await meta.match(ledgerKey)).json();assert.equal(ledger.current,version(4));assert.equal(ledger.previous,version(1));assert(!ledger.retiring);
  const e=await install(5);await activate(e);const keys=await caches.keys();
  assert(keys.includes(version(4))&&keys.includes(version(5)));assert(!keys.includes(version(2))&&!keys.includes(version(3)));
  if(test==='republish-current')assert(!keys.includes(version(1)));else assert.deepEqual(await snap(version(1)),before);
  console.log(JSON.stringify({scope,test,result:'PASS'}));return;
 }
 if(test.startsWith('restore-interrupted-')){assert.equal(hit,1);const restored=await caches.open(version(1));for(const [k,v] of saved)await restored.put(k,v);const ledger=await (await meta.match(ledgerKey)).json();ledger.managed.push(version(1));delete ledger.retiring;await metaPut(ledgerKey,new Response(JSON.stringify(ledger)));const d=await install(4);await activate(d);assert.deepEqual(await snap(version(1)),old);assert((await caches.keys()).includes(version(2)));console.log(JSON.stringify({scope,test,result:'PASS'}));return;}
 if(test.startsWith('previous-')){assert.equal(hit,1);reg.active=a;const d=await install(4);await activate(d);assert.deepEqual(await snap(version(1)),old);assert((await caches.keys()).includes(version(3)));const ledger=await (await meta.match(ledgerKey)).json();assert(ledger.managed.includes(version(1)));assert.equal(ledger.previous,version(1));assert(!ledger.retiring);console.log(JSON.stringify({scope,test,result:'PASS'}));return;}
 if(test.startsWith('rollback-')){assert.equal(hit,1);const again=await install(1);await activate(again);assert.deepEqual(await snap(version(1)),old);assert((await caches.keys()).includes(version(3)));const ledger=await (await meta.match(ledgerKey)).json();assert(ledger.managed.includes(version(1)));assert(!ledger.retiring);console.log(JSON.stringify({scope,test,result:'PASS'}));return;}
 if(test==='restore'){
  // Reproduce a removed cache and its old receipt, but not its old proof.
  assert(!(await caches.keys()).includes(version(1)));
  const restored=await caches.open(version(1));for(const [k,v] of saved)await restored.put(k,v);
  const ledger=await (await meta.match(ledgerKey)).json();ledger.managed.push(version(1));await metaPut(ledgerKey,new Response(JSON.stringify(ledger)));
  const d=await install(4);await activate(d);assert.deepEqual(await snap(version(1)),old);assert((await caches.keys()).includes(version(2)));console.log(JSON.stringify({scope,test,result:'PASS'}));return;
 }
 if(test==='arbitrary-missing'){
  // A missing ordinary member is not a published retirement.
  await caches.delete(version(2));const d=await install(4);await activate(d);assert((await caches.keys()).includes(version(3)));assert.equal((await (await meta.match(ledgerKey)).json()).current,version(3));console.log(JSON.stringify({scope,test,result:'PASS'}));return;
 }
 assert.equal(hit,1,'injection reached');const d=await install(4);await activate(d);
 const e=await install(5);await activate(e);
 const keys=await caches.keys();assert(!keys.includes(version(1)),'old member recovered');assert(!keys.includes(version(2)),'continued gc');assert(keys.includes(version(4))&&keys.includes(version(5)),'current and previous retained');
 console.log(JSON.stringify({scope,test,result:'PASS'}));
}
(async()=>{let fail=0;for(const scope of ['/','/espace-local/'])for(const test of ['before-intent','after-intent','before-revoke','after-revoke','before-delete','after-delete','before-final','after-final','before-proof-delete','after-proof-delete','rollback-after-intent','rollback-after-revoke','previous-after-intent','previous-after-revoke','restore-interrupted-after-delete','restore','arbitrary-missing','republish-current','republish-previous'])try{await run(scope,test)}catch(e){fail++;console.error(JSON.stringify({scope,test,result:'FAIL',error:e.stack}))}process.exitCode=fail?1:0})();
