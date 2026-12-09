'use strict';
const assert=require('node:assert/strict');
const routing=require('../scripts/routing/routing-core.js');

const tests=[];
function test(name,fn){tests.push({name,fn});}

test('mapUsageScene routes translation scenes and bypasses verify/text_side',()=>{
 assert.equal(routing.mapUsageScene('web_page'),'translationService');
 assert.equal(routing.mapUsageScene('ai_context'),'translationService');
 assert.equal(routing.mapUsageScene('input'),'inputTranslationService');
 assert.equal(routing.mapUsageScene('mouse_hover'),'mouseHoverTranslationService');
 assert.equal(routing.mapUsageScene('subtitle_video'),'subtitleTranslateService');
 assert.equal(routing.mapUsageScene('subtitle_file'),'subtitleTranslateService');
 assert.equal(routing.mapUsageScene('selection'),'selectionTranslation');
 assert.equal(routing.mapUsageScene('verify'),null);
 assert.equal(routing.mapUsageScene('text_side'),null);
});

test('parseCooldownHintMs parses Codex/Magpie wall-clock UTC offset and relative hints',()=>{
 // 2026-12-06 10:36:00 UTC+11 => 2026-12-05T23:36:00Z
 const now=Date.parse('2026-12-05T23:36:00Z');
 const err={errorCode:429,message:'429: ChatGPT: The usage limit has been reached (out of its allowance: not asked again before 12:53 UTC+11)'};
 const ms=routing.parseCooldownHintMs(err,now);
 // 12:53 - 10:36 = 2h 17m = 137 minutes = 8,220,000 ms
 assert.equal(ms,137*60*1000);

 const rel=routing.parseCooldownHintMs({errorCode:429,message:'Rate limit exceeded, retry after 45 seconds'},now);
 assert.equal(rel,45*1000);

 const retryHeader=routing.parseCooldownHintMs({errorCode:429,message:'Too many requests',retryAfter:90},now);
 assert.equal(retryHeader,90*1000);
});

test('classifyError distinguishes abort, quota, auth, transient, and hard non-retryable errors',()=>{
 assert.deepEqual(
  {kind:routing.classifyError({name:'AbortError',message:'The user aborted a request'}).kind,failover:routing.classifyError({name:'AbortError',message:'The user aborted a request'}).failover},
  {kind:'abort',failover:false}
 );
 assert.equal(routing.classifyError({name:'AbortError',message:'Request timeout after 15000ms'}).kind,'transient');
 assert.equal(routing.classifyError({errorCode:429,message:'usage limit reached'}).kind,'quota');
 assert.equal(routing.classifyError({errorCode:402,message:'Insufficient balance'}).kind,'quota');
 assert.equal(routing.classifyError({errorCode:401,message:'Invalid API key'}).kind,'auth');
 assert.equal(routing.classifyError({errorCode:503,message:'Service unavailable'}).kind,'transient');
 assert.equal(routing.classifyError({errorCode:-999,message:'Failed to fetch'}).kind,'transient');

 assert.equal(routing.isHardNonRetryableError({errorCode:401,message:'Unauthorized'}),true);
 assert.equal(routing.isHardNonRetryableError({errorCode:402,message:'Payment required'}),true);
 assert.equal(routing.isHardNonRetryableError({errorCode:429,message:'The usage limit has been reached (out of its allowance)'}),true);
 assert.equal(routing.isHardNonRetryableError({errorCode:503,message:'Temporary overload'}),false);
});

test('resolveRoutePlan supports scene inheritance, deduplication, and AI-only filtering',()=>{
 const baseConfig={
  translationService:'magpie-gpt',
  subtitleTranslateService:'inherit',
  inputTranslationService:'deepseek',
  translationServices:{
   'magpie-gpt':{type:'magpie'},
   'magpie-gemini':{type:'magpie'},
   deepseek:{type:'deepseek'},
   bing:{type:'bing'}
  },
  owenRouting:{
   scenes:{
    translationService:{
     fallbacks:[
      {service:'magpie-gpt',assist:true}, // self should be stripped
      {service:'magpie-gemini',assist:true},
      {service:'magpie-gemini',assist:false}, // duplicate stripped
      {service:'bing',assist:false},
      {service:'missing-svc',assist:true} // missing stripped
     ],
     overflow:{enabled:true,primaryConcurrency:3}
    }
   }
  }
 };

 const pagePlan=routing.resolveRoutePlan({config:baseConfig,usageScene:'web_page'},'magpie-gpt');
 assert.deepEqual(pagePlan.fallbacks,[{service:'magpie-gemini',assist:true},{service:'bing',assist:false}]);
 assert.deepEqual(pagePlan.overflow,{enabled:true,primaryConcurrency:3});

 // Subtitle inherits translationService routing because subtitleTranslateService === 'inherit'
 const subPlan=routing.resolveRoutePlan({config:baseConfig,usageScene:'subtitle_video'},'magpie-gpt');
 assert.deepEqual(subPlan.fallbacks,[{service:'magpie-gemini',assist:true},{service:'bing',assist:false}]);

 // Input picked its own distinct service without configuring its own fallbacks -> does NOT inherit
 const inputPlan=routing.resolveRoutePlan({config:baseConfig,usageScene:'input'},'deepseek');
 assert.equal(inputPlan,null);

 // requireAI strips non-AI services like bing
 const aiOnlyPlan=routing.resolveRoutePlan({config:baseConfig,usageScene:'selection'},'magpie-gpt',{requireAI:true});
 assert.deepEqual(aiOnlyPlan.fallbacks,[{service:'magpie-gemini',assist:true}]);
});

test('circuit breaker opens on 429, skips primary cross-tab, single-probes half_open, and closes on recovery',()=>{
 let now=Date.parse('2026-12-05T23:36:00Z');
 const state=routing.createRouterState({now:()=>now});
 const req={
  primary:'magpie-gpt',
  fallbacks:[{service:'magpie-gemini',assist:true},{service:'bing',assist:false}],
  overflow:{enabled:false,primaryConcurrency:4}
 };

 // 1. Initial request goes to primary
 const t1=state.acquire(req);
 assert.equal(t1.service,'magpie-gpt');
 assert.equal(t1.role,'primary');

 // 2. Primary returns 429 with reset hint (+137 min)
 const rel=state.release({
  leaseId:t1.leaseId,
  ok:false,
  error:{errorCode:429,message:'429: ChatGPT: The usage limit has been reached (out of its allowance: not asked again before 12:53 UTC+11)'}
 });
 assert.equal(rel.state,'open');
 assert.equal(rel.cooldownUntil,now+137*60*1000);

 // 3. Subsequent concurrent requests immediately skip primary (0ms wasted!)
 const t2=state.acquire(req);
 const t3=state.acquire(req);
 assert.equal(t2.service,'magpie-gemini');
 assert.equal(t2.role,'fallback');
 assert.equal(t3.service,'magpie-gemini');
 state.release({leaseId:t2.leaseId,ok:true});
 state.release({leaseId:t3.leaseId,ok:true});

 // 4. Status reflects open cooldown
 const st=state.status();
 assert.equal(st['magpie-gpt'].state,'open');
 assert.equal(st['magpie-gpt'].remainingMs,137*60*1000);

 // 5. Advance time past cooldown -> half_open allows EXACTLY ONE probe while siblings use backup
 now+=138*60*1000;
 const probe=state.acquire(req);
 assert.equal(probe.service,'magpie-gpt');
 assert.equal(probe.role,'probe');

 const sibling=state.acquire(req);
 assert.equal(sibling.service,'magpie-gemini'); // does not stampede recovering primary!
 state.release({leaseId:sibling.leaseId,ok:true});

 // 6. Probe succeeds -> primary returns to closed
 state.release({leaseId:probe.leaseId,ok:true});
 const after=state.acquire(req);
 assert.equal(after.service,'magpie-gpt');
 assert.equal(after.role,'primary');
 state.release({leaseId:after.leaseId,ok:true});
});

test('overflow scheduler keeps low concurrency on primary and spills high concurrency only to assist routes',()=>{
 let now=1000000;
 const state=routing.createRouterState({now:()=>now});
 const req={
  primary:'magpie-gpt',
  fallbacks:[
   {service:'magpie-gemini',assist:true},
   {service:'deepseek',assist:true},
   {service:'bing',assist:false} // failover-only! Must NEVER receive overflow!
  ],
  overflow:{enabled:true,primaryConcurrency:2}
 };

 const a1=state.acquire(req);
 const a2=state.acquire(req);
 assert.equal(a1.service,'magpie-gpt');
 assert.equal(a2.service,'magpie-gpt');

 // Primary reached soft cap (2) -> spills to least-loaded assist services
 const a3=state.acquire(req);
 const a4=state.acquire(req);
 const a5=state.acquire(req);
 assert.equal(a3.service,'magpie-gemini');
 assert.equal(a3.role,'assist');
 assert.equal(a4.service,'deepseek');
 assert.equal(a4.role,'assist');
 assert.equal(a5.service,'magpie-gemini'); // least loaded among assist (gemini=1, deepseek=1, gpt=2)
 assert.notEqual(a3.service,'bing');
 assert.notEqual(a4.service,'bing');
 assert.notEqual(a5.service,'bing');

 // Release both primary leases -> traffic immediately returns to primary
 state.release({leaseId:a1.leaseId,ok:true});
 state.release({leaseId:a2.leaseId,ok:true});
 const a6=state.acquire(req);
 assert.equal(a6.service,'magpie-gpt');
 assert.equal(a6.role,'primary');

 // Tab cleanup drops leaked leases cleanly
 const tabLease=state.acquire({...req,ownerTabId:42});
 assert.ok(tabLease.leaseId);
 assert.equal(state.cleanupTab(42),1);
});

test('executeRoutedTranslation recovers partial batch failure on 429 without re-translating succeeded sentences',async()=>{
 const state=routing.createRouterState();
 const rpc=(m,d)=>m==='owenRouteAcquire'?state.acquire(d):m==='owenRouteRelease'?state.release(d):state.peek(d);
 const ctx={
  usageScene:'web_page',
  translationService:'magpie-gpt',
  config:{
   translationService:'magpie-gpt',
   translationServices:{'magpie-gpt':{type:'magpie'},'magpie-gemini':{type:'magpie'},bing:{type:'bing'}},
   owenRouting:{
    scenes:{
     translationService:{
      fallbacks:[{service:'magpie-gemini',assist:false},{service:'bing',assist:false}],
      overflow:{enabled:false,primaryConcurrency:4}
     }
    }
   }
  }
 };

 const calls=[];
 const delivered=[];
 const res=await routing.executeRoutedTranslation({
  e:{sentences:[{id:0,text:'A'},{id:1,text:'B'},{id:2,text:'C'}]},
  t:ctx,
  n:(err,tr,orig)=>delivered.push({err,id:orig?.id,text:tr?.text}),
  r:{apiUrl:'http://primary-only',APIKEY:'secret-primary',runtimeGlossaries:['g1']},
  i:undefined,
  o:undefined,
  rpc,
  origRun:async(e,t,cb,tempCfg)=>{
   calls.push({service:t.translationService,ids:e.sentences.map(s=>s.id),tempCfg});
   if(t.translationService==='magpie-gpt'){
    // Sentence 0 succeeds, sentences 1 & 2 hit 429!
    cb(null,{...e.sentences[0],text:'A-gpt'},e.sentences[0]);
    const e429=Object.assign(new Error('429: usage limit reached'),{errorCode:429});
    cb(e429,null,e.sentences[1]);
    cb(e429,null,e.sentences[2]);
    return {sentences:[{...e.sentences[0],text:'A-gpt'},undefined,undefined]};
   }
   const out=e.sentences.map(s=>{
    const tr={...s,text:`${s.text}-${t.translationService}`};
    cb(null,tr,s);
    return tr;
   });
   return {sentences:out};
  }
 });

 // Primary ran [0,1,2], backup ONLY retried [1,2], and primary credentials were stripped!
 assert.equal(calls.length,2);
 assert.deepEqual(calls[0].ids,[0,1,2]);
 assert.equal(calls[0].tempCfg.retry,1); // fast failover when backups remain
 assert.equal(calls[1].service,'magpie-gemini');
 assert.deepEqual(calls[1].ids,[1,2]);
 assert.equal(calls[1].tempCfg.apiUrl,undefined);
 assert.equal(calls[1].tempCfg.APIKEY,undefined);
 assert.deepEqual(calls[1].tempCfg.runtimeGlossaries,['g1']);

 assert.deepEqual(res.sentences.map(s=>s.text),['A-gpt','B-magpie-gemini','C-magpie-gemini']);
 assert.equal(delivered.filter(d=>d.err).length,0);
 assert.equal(state.status()['magpie-gpt'].state,'open');
});

test('executeRoutedTranslation splits large batch across primary + assist in parallel when overflow is enabled',async()=>{
 const state=routing.createRouterState();
 const rpc=(m,d)=>m==='owenRouteAcquire'?state.acquire(d):m==='owenRouteRelease'?state.release(d):state.peek(d);
 const ctx={
  usageScene:'web_page',
  translationService:'magpie-gpt',
  config:{
   translationService:'magpie-gpt',
   translationServices:{
    'magpie-gpt':{type:'magpie',aiBatch:{itemsPerRequest:2}},
    'magpie-gemini':{type:'magpie',aiBatch:{itemsPerRequest:2}},
    bing:{type:'bing'}
   },
   owenRouting:{
    scenes:{
     translationService:{
      fallbacks:[{service:'magpie-gemini',assist:true},{service:'bing',assist:false}],
      overflow:{enabled:true,primaryConcurrency:2}
     }
    }
   }
  }
 };

 const usedServices=[];
 const sentences=Array.from({length:6},(_,id)=>({id,text:`S${id}`})); // 3 chunks of 2
 const res=await routing.executeRoutedTranslation({
  e:{sentences},
  t:ctx,
  n:()=>{},
  r:undefined,
  i:undefined,
  o:undefined,
  rpc,
  origRun:async(e,t,cb)=>{
   usedServices.push(t.translationService);
   await new Promise(resolve=>setTimeout(resolve,15));
   const out=e.sentences.map(s=>{
    const tr={...s,text:`${s.text}@${t.translationService}`};
    cb(null,tr,s);
    return tr;
   });
   return {sentences:out};
  }
 });

 // 2 chunks ran on magpie-gpt, 3rd spilled to magpie-gemini, never touched bing!
 assert.equal(usedServices.filter(s=>s==='magpie-gpt').length,2);
 assert.equal(usedServices.filter(s=>s==='magpie-gemini').length,1);
 assert.equal(usedServices.filter(s=>s==='bing').length,0);
 assert.equal(res.sentences.length,6);
 assert.deepEqual(res.sentences.map(s=>s.id),[0,1,2,3,4,5]);
});

test('wrapDirectTranslator fails over AI sendMessage for selection/subtitle segmentation',async()=>{
 const state=routing.createRouterState();
 const rpc=(m,d)=>m==='owenRouteAcquire'?state.acquire(d):m==='owenRouteRelease'?state.release(d):state.peek(d);
 const ctx={
  usageScene:'selection',
  translationService:'magpie-gpt',
  config:{
   translationService:'magpie-gpt',
   translationServices:{'magpie-gpt':{type:'magpie'},'magpie-gemini':{type:'magpie'},bing:{type:'bing'}},
   owenRouting:{
    scenes:{
     translationService:{
      fallbacks:[{service:'bing',assist:false},{service:'magpie-gemini',assist:true}],
      overflow:{enabled:false,primaryConcurrency:4}
     }
    }
   }
  }
 };

 const seen=[];
 const translator=await routing.wrapDirectTranslator({
  e:{service:'magpie-gpt'},
  t:ctx,
  rpc,
  origJo:async({service})=>({
   isAI:service!=='bing',
   supportsGeneralAIMessage:service!=='bing',
   async sendMessage({userPrompt}){
    seen.push(service);
    if(service==='magpie-gpt')throw Object.assign(new Error('429: usage limit reached'),{errorCode:429});
    return `ok:${service}:${userPrompt}`;
   }
  })
 });

 assert.equal(translator.isAI,true);
 const out=await translator.sendMessage({userPrompt:'hello'});
 assert.equal(out,'ok:magpie-gemini:hello');
 assert.deepEqual(seen,['magpie-gpt','magpie-gemini']); // skipped non-AI bing!
});

(async()=>{
 for(const t of tests){
  await t.fn();
  console.log('PASS routing: '+t.name);
 }
 console.log(`PASS ${tests.length} routing checks`);
})().catch(err=>{
 console.error(err);
 process.exit(1);
});
