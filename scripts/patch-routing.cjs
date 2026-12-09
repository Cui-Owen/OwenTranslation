'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');

// Multi-path translation routing: scene-level fallback chains, cross-tab
// circuit breaker cooldowns in background.js, and high-concurrency overflow
// assist across healthy AI backup services.

const CORE_PATH=path.join(__dirname,'routing','routing-core.js');

module.exports=ctx=>{
 const core=fs.readFileSync(CORE_PATH,'utf8');

 // 1. Background: centralized health/load state + RPC handlers + tab cleanup + F9 wrapper.
 {
  const bg=ctx.file('background.js');
  const f9Anchor='async function F9(e,t,r,n,a,i){';
  const bgPrelude=
   core+'\n'+
   'const owenRouterState=globalThis.OwenRoutingCore.createRouterState();\n'+
   'function owenRouteRpc(method,data){\n'+
   ' if(method==="owenRouteAcquire")return owenRouterState.acquire(data);\n'+
   ' if(method==="owenRouteRelease")return owenRouterState.release(data);\n'+
   ' if(method==="owenRoutePeek")return owenRouterState.peek(data);\n'+
   ' if(method==="owenRouteStatus")return owenRouterState.status();\n'+
   ' if(method==="owenRouteReset")return owenRouterState.reset(data?.service);\n'+
   ' return null;\n'+
   '}\n'+
   'async function F9(e,t,n,r,i,o){return globalThis.OwenRoutingCore.executeRoutedTranslation({e,t,n,r,i,o,origRun:__owenOrigF9,rpc:owenRouteRpc});}\n'+
   'async function __owenOrigF9(e,t,r,n,a,i){';
  bg.once(f9Anchor,bgPrelude,'routing: background state and F9 wrapper');

  const releaseRpc='else if(r==="releasePermit"){let{key:a,limit:i,meta:o}=n||{};return xE(a,i,{...o,tabId:t?.id,frameId:t?.frameId}),!0}';
  const routeRpc=
   releaseRpc+
   'else if(r==="owenRouteAcquire")return owenRouterState.acquire({...n,ownerTabId:t?.id});'+
   'else if(r==="owenRouteRelease")return owenRouterState.release(n||{});'+
   'else if(r==="owenRoutePeek")return owenRouterState.peek(n||{});'+
   'else if(r==="owenRouteStatus")return owenRouterState.status();'+
   'else if(r==="owenRouteReset")return owenRouterState.reset(n?.service);';
  bg.once(releaseRpc,routeRpc,'routing: background RPC handlers');

  const tabCleanup='function l2(e,t="tab-removed"){';
  bg.once(tabCleanup,tabCleanup+'owenRouterState.cleanupTab(e);','routing: release tab leases on tab close');
 }

 // 2. Content script: Cr batch router + jo direct AI translator failover proxy.
 {
  const cm=ctx.file('content_main.js');
  const crAnchor='async function Cr(e,t,n,r,i,o){';
  const cmPrelude=
   core+'\n'+
   'function owenRouteRpc(method,data){return Me("background",{method,data});}\n'+
   'async function Cr(e,t,n,r,i,o){return globalThis.OwenRoutingCore.executeRoutedTranslation({e,t,n,r,i,o,origRun:__owenOrigCr,rpc:owenRouteRpc});}\n'+
   'async function __owenOrigCr(e,t,n,r,i,o){';
  cm.once(crAnchor,cmPrelude,'routing: content Cr wrapper');

  const joAnchor='async function jo(e,t){';
  cm.once(
   joAnchor,
   'async function jo(e,t){return globalThis.OwenRoutingCore.wrapDirectTranslator({origJo:__owenOrigJo,e,t,rpc:owenRouteRpc});}async function __owenOrigJo(e,t){',
   'routing: content jo direct translator failover'
  );
 }

 // 3. Side panel: Xr batch router + ta direct AI translator failover proxy.
 {
  const sp=ctx.file('side-panel.js');
  const xrAnchor='async function Xr(e,t,n,r,i,o){';
  const spPrelude=
   core+'\n'+
   'function owenRouteRpc(method,data){return Ee("background",{method,data});}\n'+
   'async function Xr(e,t,n,r,i,o){return globalThis.OwenRoutingCore.executeRoutedTranslation({e,t,n,r,i,o,origRun:__owenOrigXr,rpc:owenRouteRpc});}\n'+
   'async function __owenOrigXr(e,t,n,r,i,o){';
  sp.once(xrAnchor,spPrelude,'routing: side-panel Xr wrapper');

  const taAnchor='async function ta(e,t){';
  sp.once(
   taAnchor,
   'async function ta(e,t){return globalThis.OwenRoutingCore.wrapDirectTranslator({origJo:__owenOrigTa,e,t,rpc:owenRouteRpc});}async function __owenOrigTa(e,t){',
   'routing: side-panel ta direct translator failover'
  );
 }

 // 4. Fast-fail hard non-retryable errors (401/402/403 and hard quota 429) in
 // the HTTP retry helper across all three bundles so failover does not stall.
 for(const name of ['background.js','content_main.js','side-panel.js']){
  const p=ctx.file(name);
  const m=[...p.source.matchAll(/if\((\w+)\.message\.includes\("Request timeout"\)\|\|\1\.message\.includes\("User subscription not found"\)\|\|(\w+)\|\|\1\.status===401\)throw \1;/g)];
  assert.equal(m.length,1,`${name}: HTTP retry guard`);
  const errVar=m[0][1],sVar=m[0][2];
  p.replace(
   m[0].index,
   m[0].index+m[0][0].length,
   `if(${errVar}.message.includes("Request timeout")||${errVar}.message.includes("User subscription not found")||${sVar}||${errVar}.status===401||globalThis.OwenRoutingCore?.isHardNonRetryableError?.(${errVar}))throw ${errVar};`,
   'routing: fast-fail hard quota/auth errors'
  );
 }
};

module.exports.finish=dest=>{
 for(const name of ['default_config.json','default_config.content.json']){
  const file=path.join(dest,name),config=JSON.parse(fs.readFileSync(file,'utf8'));
  config.owenRouting={scenes:{}};
  fs.writeFileSync(file,JSON.stringify(config)+'\n');
 }
};
