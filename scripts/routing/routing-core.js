(function(root){
'use strict';

const SCENE_KEYS=Object.freeze([
  'translationService',
  'inputTranslationService',
  'mouseHoverTranslationService',
  'subtitleTranslateService',
  'selectionTranslation'
]);

const DEFAULT_PRIMARY_CONCURRENCY=4;
const MIN_PRIMARY_CONCURRENCY=1;
const MAX_PRIMARY_CONCURRENCY=20;
const MIN_COOLDOWN_MS=15*1000;
const MAX_COOLDOWN_MS=6*3600*1000;
const LEASE_TTL_MS=120*1000;
const PROBE_TTL_MS=30*1000;
const QUOTA_BACKOFF_MS=[60*1000,180*1000,600*1000,900*1000];
const TRANSIENT_BACKOFF_MS=[15*1000,45*1000,120*1000,300*1000];
const AUTH_COOLDOWN_MS=300*1000;
const OTHER_COOLDOWN_MS=15*1000;

function clamp(n,lo,hi){
  const v=Number(n);
  if(!Number.isFinite(v))return lo;
  return Math.min(hi,Math.max(lo,v));
}

function mapUsageScene(usageScene){
  const u=String(usageScene||'web_page');
  if(u==='verify'||u==='text_side')return null;
  if(u==='input')return 'inputTranslationService';
  if(u==='mouse_hover')return 'mouseHoverTranslationService';
  if(u==='subtitle_video'||u==='subtitle_file'||u==='subtitle')return 'subtitleTranslateService';
  if(u==='selection')return 'selectionTranslation';
  if(u==='web_page'||u==='html'||u==='epub'||u==='text_page'||u==='ai_context'||u==='ai_writing'||!usageScene){
    return 'translationService';
  }
  return 'translationService';
}

function isAIServiceConfig(config,serviceId){
  const s=config?.translationServices?.[serviceId];
  if(!s||typeof s!=='object')return false;
  const aiTypes=new Set(['ai','magpie','openai','claude','gemini','deepseek','openrouter','ollama','custom-ai','openai-custom','claude-custom','qianfan','qianfan2','aliyun-bailian','qwen','kimi','doubao','hunyuan','tokenhub','siliconcloud','lingyiwanwu','grok','mimo','plamo','groq','azure-openai','zhipu']);
  return aiTypes.has(s.type)||aiTypes.has(s.extends)||aiTypes.has(serviceId);
}

function normalizeSceneConfig(raw){
  if(!raw||typeof raw!=='object')return null;
  const fallbacks=[];
  const seen=new Set();
  const list=Array.isArray(raw.fallbacks)?raw.fallbacks:[];
  for(const item of list){
    const service=typeof item==='string'?item:item?.service;
    if(typeof service!=='string'||!service.trim()||seen.has(service))continue;
    seen.add(service);
    fallbacks.push({service,assist:Boolean(typeof item==='object'&&item?.assist)});
  }
  const ov=raw.overflow&&typeof raw.overflow==='object'?raw.overflow:{};
  return {
    fallbacks,
    overflow:{
      enabled:Boolean(ov.enabled),
      primaryConcurrency:Math.round(clamp(ov.primaryConcurrency??DEFAULT_PRIMARY_CONCURRENCY,MIN_PRIMARY_CONCURRENCY,MAX_PRIMARY_CONCURRENCY))
    }
  };
}

function resolveRoutePlan(ctx,primaryService,opts={}){
  const config=ctx?.config;
  if(!config||typeof config!=='object'||!primaryService)return null;
  const sceneKey=mapUsageScene(opts.usageScene??ctx?.usageScene);
  if(!sceneKey)return null;

  const scenes=config.owenRouting?.scenes;
  if(!scenes||typeof scenes!=='object')return null;

  let sceneCfg=normalizeSceneConfig(scenes[sceneKey]);
  // Non-default scenes that inherit the default translation service also inherit
  // the default scene's backup routes unless explicitly configured.
  if((!sceneCfg||sceneCfg.fallbacks.length===0)&&sceneKey!=='translationService'){
    const inheritsDefault=
      sceneKey==='selectionTranslation'
        ? (!config.generalRule?.selectionTranslation?.service||primaryService===config.translationService)
        : (!config[sceneKey]||config[sceneKey]==='inherit'||config[sceneKey]===config.translationService);
    if(inheritsDefault){
      sceneCfg=normalizeSceneConfig(scenes.translationService);
    }
  }
  if(!sceneCfg||sceneCfg.fallbacks.length===0)return null;

  const services=config.translationServices||{};
  const requireAI=Boolean(opts.requireAI);
  const fallbacks=[];
  for(const entry of sceneCfg.fallbacks){
    if(entry.service===primaryService)continue;
    const svc=services[entry.service];
    if(!svc||typeof svc!=='object')continue;
    if(requireAI&&!isAIServiceConfig(config,entry.service))continue;
    fallbacks.push({service:entry.service,assist:Boolean(entry.assist)});
  }
  if(fallbacks.length===0)return null;

  return {
    sceneKey,
    primary:primaryService,
    fallbacks,
    overflow:sceneCfg.overflow
  };
}

function parseUtcOffsetMinutes(token){
  if(!token)return null;
  const m=/^([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(token.trim());
  if(!m)return null;
  const sign=m[1]==='-'?-1:1;
  const hours=Number(m[2]);
  const mins=Number(m[3]||0);
  if(hours>14||mins>59)return null;
  return sign*(hours*60+mins);
}

function parseCooldownHintMs(err,now=Date.now()){
  const data=err?.data||err?.cause?.data||{};
  const rawRetryAfter=err?.retryAfter??data?.retryAfter??data?.headers?.['retry-after']??data?.headers?.['Retry-After'];
  if(rawRetryAfter!=null){
    const secs=Number(rawRetryAfter);
    if(Number.isFinite(secs)&&secs>0)return clamp(secs*1000,MIN_COOLDOWN_MS,MAX_COOLDOWN_MS);
    const parsedDate=Date.parse(String(rawRetryAfter));
    if(Number.isFinite(parsedDate)&&parsedDate>now)return clamp(parsedDate-now,MIN_COOLDOWN_MS,MAX_COOLDOWN_MS);
  }

  const msg=String(err?.message||err?.cause?.message||err||'');
  if(!msg)return null;

  // Match wall-clock hints such as: "not asked again before 12:53 UTC+11" or "until 08:30 GMT-5"
  const clock=/(?:before|until|after)\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:(?:UTC|GMT)\s*([+-]\d{1,2}(?::?\d{2})?)|UTC|GMT)?/i.exec(msg);
  if(clock){
    const h=Number(clock[1]),min=Number(clock[2]),sec=Number(clock[3]||0);
    if(h>=0&&h<=23&&min>=0&&min<=59&&sec>=0&&sec<=59){
      const hasUtcTag=/(?:UTC|GMT)/i.test(clock[0]);
      const offsetMin=clock[4]?parseUtcOffsetMinutes(clock[4]):(hasUtcTag?0:-(new Date(now).getTimezoneOffset()));
      if(offsetMin!==null){
        // Compute today's date in the target timezone offset.
        const shifted=new Date(now+offsetMin*60*1000);
        const y=shifted.getUTCFullYear(),mo=shifted.getUTCMonth(),d=shifted.getUTCDate();
        let targetMs=Date.UTC(y,mo,d,h,min,sec)-offsetMin*60*1000;
        if(targetMs<=now-60*1000)targetMs+=24*3600*1000;
        const delta=targetMs-now;
        if(delta>0&&delta<=MAX_COOLDOWN_MS)return clamp(delta,MIN_COOLDOWN_MS,MAX_COOLDOWN_MS);
      }
    }
  }

  // Match relative hints such as: "retry after 45s", "try again in 5 minutes", "wait 2 hours"
  const rel=/(?:retry[- ]?after|try again in|wait|in)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|secs|seconds?|m|min|mins|minutes?|h|hr|hrs|hours?)\b/i.exec(msg);
  if(rel){
    const amount=Number(rel[1]);
    const unit=rel[2].toLowerCase();
    if(Number.isFinite(amount)&&amount>0){
      let mult=1000;
      if(unit.startsWith('ms')||unit.startsWith('milli'))mult=1;
      else if(unit.startsWith('m'))mult=60*1000;
      else if(unit.startsWith('h'))mult=3600*1000;
      return clamp(Math.round(amount*mult),MIN_COOLDOWN_MS,MAX_COOLDOWN_MS);
    }
  }

  return null;
}

function extractErrorInfo(err){
  const status=Number(err?.errorCode??err?.status??err?.cause?.errorCode??err?.cause?.status??NaN);
  const name=String(err?.name||err?.cause?.name||'');
  const message=String(err?.message||err?.cause?.message||(typeof err==='string'?err:'')||'');
  return {status:Number.isFinite(status)?status:0,name,message};
}

function classifyError(err,now=Date.now()){
  const {status,name,message}=extractErrorInfo(err);
  const isTimeout=/timeout|timed out|ETIMEDOUT/i.test(message);
  if((name==='AbortError'||/aborted/i.test(message))&&!isTimeout){
    return {kind:'abort',failover:false,status,message,retryAfterMs:null};
  }
  const quotaMsg=/429|rate.?limit|too many requests|usage limit|quota|allowance|not asked again|insufficient.?balance|credit|billing/i.test(message);
  if(status===429||status===402||quotaMsg){
    return {kind:'quota',failover:true,status:status||429,message,retryAfterMs:parseCooldownHintMs(err,now)};
  }
  if(status===401||status===403||/unauthorized|invalid.?api.?key|authentication|forbidden/i.test(message)){
    return {kind:'auth',failover:true,status:status||401,message,retryAfterMs:null};
  }
  if(status>=500||status===408||status===-999||isTimeout||/failed to fetch|network|ECONNREFUSED|ECONNRESET|socket|gateway|unavailable|overloaded|bad gateway|service unavailable/i.test(message)){
    return {kind:'transient',failover:true,status,message,retryAfterMs:null};
  }
  return {kind:'other',failover:true,status,message,retryAfterMs:null};
}

function isHardNonRetryableError(err){
  const {status,message}=extractErrorInfo(err);
  if(status===401||status===402||status===403)return true;
  if(status===429&&/usage limit|quota|allowance|not asked again|insufficient|credit|billing/i.test(message))return true;
  return false;
}

function createRouterState(opts={}){
  const clock=typeof opts.now==='function'?opts.now:()=>Date.now();
  const leaseTtlMs=opts.leaseTtlMs??LEASE_TTL_MS;
  const probeTtlMs=opts.probeTtlMs??PROBE_TTL_MS;
  const services=new Map();
  const leases=new Map();
  let seq=0;

  function ensure(id){
    let s=services.get(id);
    if(!s){
      s={
        inFlight:0,
        consecutiveFailures:0,
        cooldownUntil:0,
        probingLeaseId:null,
        probingStartedAt:0,
        lastError:'',
        lastKind:'',
        lastFailureAt:0
      };
      services.set(id,s);
    }
    return s;
  }

  function sweep(now){
    for(const [leaseId,lease] of leases.entries()){
      if(now-lease.createdAt>leaseTtlMs){
        const s=services.get(lease.service);
        if(s){
          s.inFlight=Math.max(0,s.inFlight-1);
          if(s.probingLeaseId===leaseId){
            s.probingLeaseId=null;
            s.probingStartedAt=0;
          }
        }
        leases.delete(leaseId);
      }
    }
    for(const s of services.values()){
      if(s.probingLeaseId&&now-s.probingStartedAt>probeTtlMs){
        s.probingLeaseId=null;
        s.probingStartedAt=0;
      }
    }
  }

  function stateOf(s,now){
    if(s.cooldownUntil<=0)return 'closed';
    if(now<s.cooldownUntil)return 'open';
    return 'half_open';
  }

  function isAvailable(id,now){
    const s=ensure(id);
    const st=stateOf(s,now);
    if(st==='closed')return {ok:true,probe:false};
    if(st==='half_open'&&!s.probingLeaseId)return {ok:true,probe:true};
    return {ok:false,probe:false,cooldownUntil:s.cooldownUntil};
  }

  function grant(serviceId,role,isProbe,now,ownerTabId){
    const s=ensure(serviceId);
    const leaseId=`r-${++seq}-${now}`;
    s.inFlight+=1;
    if(isProbe){
      s.probingLeaseId=leaseId;
      s.probingStartedAt=now;
    }
    leases.set(leaseId,{service:serviceId,createdAt:now,ownerTabId:ownerTabId??null,isProbe});
    return {leaseId,service:serviceId,role};
  }

  function acquire(req={}){
    const now=req.now??clock();
    sweep(now);
    const primary=req.primary;
    const fallbacks=Array.isArray(req.fallbacks)?req.fallbacks:[];
    const exclude=new Set(Array.isArray(req.exclude)?req.exclude:[]);
    const overflow=req.overflow||{enabled:false,primaryConcurrency:DEFAULT_PRIMARY_CONCURRENCY};
    const softCap=Math.round(clamp(overflow.primaryConcurrency??DEFAULT_PRIMARY_CONCURRENCY,MIN_PRIMARY_CONCURRENCY,MAX_PRIMARY_CONCURRENCY));

    const chain=[];
    if(primary&&!exclude.has(primary))chain.push({service:primary,isPrimary:true,assist:true});
    for(const f of fallbacks){
      const id=typeof f==='string'?f:f?.service;
      if(!id||exclude.has(id)||chain.some(c=>c.service===id))continue;
      chain.push({service:id,isPrimary:false,assist:Boolean(typeof f==='object'&&f?.assist)});
    }
    if(chain.length===0)return null;

    const available=[];
    const cooling=[];
    for(const item of chain){
      const avail=isAvailable(item.service,now);
      if(avail.ok)available.push({...item,probe:avail.probe});
      else cooling.push({...item,cooldownUntil:avail.cooldownUntil});
    }

    let chosen=null;
    let role='primary';

    if(available.length>0){
      const lead=available[0];
      const leadState=ensure(lead.service);
      // Overflow assist: only trigger when overflow is enabled, the lead service
      // is not probing (a single probe should run on lead), and lead's inFlight
      // has reached softCap. Only healthy assist=true backups participate.
      if(overflow.enabled&&!lead.probe&&leadState.inFlight>=softCap){
        const assistPool=available.slice(1).filter(x=>x.assist&&!x.probe);
        if(assistPool.length>0){
          // Pick the least-loaded healthy assist service; if all assist services
          // are at least as busy as lead, pick the overall least-loaded across
          // [lead, ...assistPool] so throughput balances evenly without starving.
          let bestAssist=assistPool[0];
          for(const cand of assistPool.slice(1)){
            if(ensure(cand.service).inFlight<ensure(bestAssist.service).inFlight){
              bestAssist=cand;
            }
          }
          if(ensure(bestAssist.service).inFlight<=leadState.inFlight){
            chosen=bestAssist;
            role='assist';
          }
        }
      }
      if(!chosen){
        chosen=lead;
        role=lead.probe?'probe':(lead.isPrimary?'primary':'fallback');
      }
    }else{
      // Every non-excluded service is cooling down (or mid-probe): pick the one
      // whose cooldown expires soonest as a last resort so the user still gets a try.
      cooling.sort((a,b)=>(a.cooldownUntil||0)-(b.cooldownUntil||0));
      chosen=cooling[0];
      role='last_resort';
    }

    const granted=grant(chosen.service,role,Boolean(chosen.probe),now,req.ownerTabId);
    return {
      ...granted,
      remainingCount:Math.max(0,chain.length-1)
    };
  }

  function release(req={}){
    const now=req.now??clock();
    const leaseId=req.leaseId;
    const lease=leaseId?leases.get(leaseId):null;
    const serviceId=lease?.service||req.service;
    if(leaseId)leases.delete(leaseId);
    if(!serviceId)return {ok:false};

    const s=ensure(serviceId);
    if(lease)s.inFlight=Math.max(0,s.inFlight-1);
    if(leaseId&&s.probingLeaseId===leaseId){
      s.probingLeaseId=null;
      s.probingStartedAt=0;
    }

    if(req.ok){
      s.consecutiveFailures=0;
      s.cooldownUntil=0;
      s.lastError='';
      s.lastKind='';
      return {ok:true,state:'closed'};
    }

    if(req.error){
      const info=classifyError(req.error,now);
      if(info.kind==='abort'){
        return {ok:true,state:stateOf(s,now),ignored:'abort'};
      }
      s.consecutiveFailures+=1;
      s.lastError=info.message.slice(0,240);
      s.lastKind=info.kind;
      s.lastFailureAt=now;

      let cooldownMs=0;
      if(info.kind==='quota'){
        cooldownMs=info.retryAfterMs??QUOTA_BACKOFF_MS[Math.min(s.consecutiveFailures-1,QUOTA_BACKOFF_MS.length-1)];
      }else if(info.kind==='auth'){
        cooldownMs=AUTH_COOLDOWN_MS;
      }else if(info.kind==='transient'){
        cooldownMs=TRANSIENT_BACKOFF_MS[Math.min(s.consecutiveFailures-1,TRANSIENT_BACKOFF_MS.length-1)];
      }else if(s.consecutiveFailures>=2){
        cooldownMs=OTHER_COOLDOWN_MS;
      }
      if(cooldownMs>0){
        s.cooldownUntil=Math.max(s.cooldownUntil,now+cooldownMs);
      }
      return {ok:true,state:stateOf(s,now),kind:info.kind,cooldownUntil:s.cooldownUntil};
    }

    return {ok:true,state:stateOf(s,now)};
  }

  function reset(serviceId){
    if(serviceId){
      const s=services.get(serviceId);
      if(s){
        s.consecutiveFailures=0;
        s.cooldownUntil=0;
        s.probingLeaseId=null;
        s.probingStartedAt=0;
        s.lastError='';
        s.lastKind='';
      }
      return true;
    }
    for(const s of services.values()){
      s.consecutiveFailures=0;
      s.cooldownUntil=0;
      s.probingLeaseId=null;
      s.probingStartedAt=0;
      s.lastError='';
      s.lastKind='';
    }
    return true;
  }

  function cleanupTab(tabId){
    if(!Number.isInteger(tabId))return 0;
    let removed=0;
    for(const [leaseId,lease] of leases.entries()){
      if(lease.ownerTabId===tabId){
        const s=services.get(lease.service);
        if(s){
          s.inFlight=Math.max(0,s.inFlight-1);
          if(s.probingLeaseId===leaseId){
            s.probingLeaseId=null;
            s.probingStartedAt=0;
          }
        }
        leases.delete(leaseId);
        removed+=1;
      }
    }
    return removed;
  }

  function peek(req={}){
    const now=req.now??clock();
    sweep(now);
    const primary=req.primary;
    const fallbacks=Array.isArray(req.fallbacks)?req.fallbacks:[];
    const chain=[];
    if(primary)chain.push(primary);
    for(const f of fallbacks){
      const id=typeof f==='string'?f:f?.service;
      if(id&&!chain.includes(id))chain.push(id);
    }
    for(const id of chain){
      const s=services.get(id);
      if(!s||stateOf(s,now)!=='open')return id;
    }
    return chain[0]||null;
  }

  function status(now=clock()){
    sweep(now);
    const out={};
    for(const [id,s] of services.entries()){
      const st=stateOf(s,now);
      const remainingMs=st==='open'?Math.max(0,s.cooldownUntil-now):0;
      if(st==='closed'&&s.inFlight===0&&!s.lastError)continue;
      out[id]={
        state:st,
        inFlight:s.inFlight,
        cooldownUntil:s.cooldownUntil,
        remainingMs,
        consecutiveFailures:s.consecutiveFailures,
        lastError:s.lastError,
        lastKind:s.lastKind
      };
    }
    return out;
  }

  return {acquire,release,reset,cleanupTab,peek,status};
}

function cloneSentence(s){
  if(!s||typeof s!=='object')return s;
  const copy={...s};
  if(Array.isArray(s.glossaries))copy.glossaries=s.glossaries.map(g=>g&&typeof g==='object'?{...g}:g);
  if(s.variables&&typeof s.variables==='object')copy.variables={...s.variables};
  return copy;
}

function filterTempConfigForFallback(tempConfig,isFallback,isLastAttempt){
  let next=tempConfig&&typeof tempConfig==='object'?{...tempConfig}:undefined;
  if(isFallback&&next){
    // Never leak primary-provider credentials or endpoints to a fallback service.
    for(const k of ['apiUrl','url','APIKEY','authKey','model','models','type','extends','headerConfigs','bodyConfigs','systemPrompt','prompt','multiplePrompt','subtitlePrompt','proModel']){
      delete next[k];
    }
  }
  if(!isLastAttempt){
    // Fast failover: avoid burning 3x exponential retries on a failing route
    // when another backup route is ready right behind it.
    next={...(next||{}),retry:1};
  }
  return next;
}

function resolveChunkSize(config,serviceId){
  const s=config?.translationServices?.[serviceId]||{};
  const ai=isAIServiceConfig(config,serviceId);
  const raw=ai
    ?(s.aiBatch?.itemsPerRequest??s.maxTextGroupLengthPerRequest??4)
    :(s.maxTextGroupLengthPerRequest??8);
  return Math.round(clamp(raw,1,8));
}

function serializeErrorForRpc(err){
  const {status,name,message}=extractErrorInfo(err);
  const retryAfter=err?.retryAfter??err?.data?.retryAfter;
  return {
    name,
    message,
    errorCode:status,
    status,
    ...(retryAfter!=null?{retryAfter}:{})
  };
}

async function executeRoutedTranslation({e,t,n,r,i,o,origRun,rpc}){
  const primary=t?.translationService||t?.config?.translationService;
  const plan=resolveRoutePlan(t,primary);
  if(!plan||!Array.isArray(e?.sentences)||e.sentences.length===0){
    return await origRun(e,t,n,r,i,o);
  }

  const origSentences=e.sentences.map(cloneSentence);
  const results=Array(origSentences.length);

  async function runChunk(indices){
    let pending=indices.slice();
    const tried=[];
    let lastErrorByIndex=new Map();
    const maxAttempts=1+plan.fallbacks.length;

    for(let attempt=0;attempt<maxAttempts&&pending.length>0;attempt++){
      if(e.signal?.aborted){
        const abortErr=e.signal.reason||Object.assign(new Error('Aborted'),{name:'AbortError'});
        for(const idx of pending)n&&n(abortErr,null,origSentences[idx]);
        return;
      }

      let ticket=null;
      try{
        ticket=await rpc('owenRouteAcquire',{
          primary:plan.primary,
          fallbacks:plan.fallbacks,
          overflow:plan.overflow,
          exclude:tried
        });
      }catch{
        ticket=null;
      }

      const serviceId=ticket?.service||[plan.primary,...plan.fallbacks.map(f=>f.service)].find(id=>!tried.includes(id));
      if(!serviceId)break;
      tried.push(serviceId);

      const isFallback=serviceId!==plan.primary;
      const isLastAttempt=(ticket?ticket.remainingCount===0:tried.length>=maxAttempts);
      const attemptSentences=pending.map(idx=>cloneSentence(origSentences[idx]));
      const attemptCtx={...t,translationService:serviceId};
      const attemptTempConfig=filterTempConfigForFallback(r,isFallback,isLastAttempt);

      // Track outcomes per local position within `pending`
      const succeededLocal=new Set();
      const failedLocal=new Map();
      const bySentenceRef=new Map();
      attemptSentences.forEach((s,localPos)=>bySentenceRef.set(s,localPos));

      let thrownError=null;
      let ret=null;
      try{
        ret=await origRun(
          {...e,sentences:attemptSentences},
          attemptCtx,
          (err,translated,origSent)=>{
            let localPos=bySentenceRef.get(origSent);
            if(localPos===undefined&&origSent!=null){
              localPos=attemptSentences.findIndex((s,pos)=>!succeededLocal.has(pos)&&s.id===origSent.id);
            }
            if(localPos===undefined||localPos<0){
              if(!err&&translated)n&&n(null,translated,origSent);
              return;
            }
            const globalIdx=pending[localPos];
            if(!err&&translated){
              succeededLocal.add(localPos);
              failedLocal.delete(localPos);
              results[globalIdx]=translated;
              n&&n(null,translated,origSent||origSentences[globalIdx]);
            }else if(err){
              failedLocal.set(localPos,err);
            }
          },
          attemptTempConfig,
          i,
          o
        );
      }catch(err){
        thrownError=err;
      }

      // Some callers rely on the return array when everySentenceCallback wasn't invoked for cached/skipped items
      if(!thrownError&&Array.isArray(ret?.sentences)){
        for(let localPos=0;localPos<pending.length;localPos++){
          if(succeededLocal.has(localPos)||failedLocal.has(localPos))continue;
          const item=ret.sentences[localPos];
          if(item){
            succeededLocal.add(localPos);
            results[pending[localPos]]=item;
          }
        }
      }

      const nextPending=[];
      let sampleError=thrownError;
      for(let localPos=0;localPos<pending.length;localPos++){
        if(succeededLocal.has(localPos))continue;
        const globalIdx=pending[localPos];
        nextPending.push(globalIdx);
        const err=failedLocal.get(localPos)||thrownError;
        if(err){
          lastErrorByIndex.set(globalIdx,err);
          if(!sampleError)sampleError=err;
        }
      }

      const hasFailure=nextPending.length>0&&sampleError!=null;
      if(ticket?.leaseId){
        try{
          await rpc('owenRouteRelease',{
            leaseId:ticket.leaseId,
            service:serviceId,
            ok:!hasFailure,
            error:hasFailure?serializeErrorForRpc(sampleError):null
          });
        }catch{}
      }

      if(nextPending.length===0){
        pending=[];
        break;
      }

      const classified=sampleError?classifyError(sampleError):{kind:'other',failover:true};
      if(!classified.failover||isLastAttempt){
        pending=nextPending;
        break;
      }

      pending=nextPending;
    }

    // Flush remaining errors to caller if all routes were exhausted
    if(pending.length>0){
      for(const globalIdx of pending){
        const err=lastErrorByIndex.get(globalIdx)||new Error('Translation failed across all configured routes');
        n&&n(err,null,origSentences[globalIdx]);
      }
    }
  }

  const hasAssist=plan.fallbacks.some(f=>f.assist);
  const canSplitForOverflow=
    plan.overflow.enabled&&
    hasAssist&&
    e.forceSingleAIBatchOperation!==true&&
    !e.articleTerminologySession&&
    origSentences.length>1;

  if(canSplitForOverflow){
    const chunkSize=resolveChunkSize(t.config,plan.primary);
    if(origSentences.length>chunkSize){
      const chunks=[];
      for(let start=0;start<origSentences.length;start+=chunkSize){
        const idxs=[];
        for(let k=start;k<Math.min(start+chunkSize,origSentences.length);k++)idxs.push(k);
        chunks.push(idxs);
      }
      await Promise.all(chunks.map(runChunk));
      return {sentences:results};
    }
  }

  const allIdx=origSentences.map((_,idx)=>idx);
  await runChunk(allIdx);
  return {sentences:results};
}

async function wrapDirectTranslator({origJo,e,t,rpc}){
  const primary=e?.service;
  const requireAI=t?.usageScene==='selection'||t?.usageScene==='subtitle'||t?.usageScene==='ai_context';
  const plan=resolveRoutePlan(t,primary,{requireAI});
  if(!plan)return await origJo(e,t);

  async function runWithFailover(method,args){
    const tried=[];
    const maxAttempts=1+plan.fallbacks.length;
    let lastError=null;

    for(let attempt=0;attempt<maxAttempts;attempt++){
      let ticket=null;
      try{
        ticket=await rpc('owenRouteAcquire',{
          primary:plan.primary,
          fallbacks:plan.fallbacks,
          overflow:plan.overflow,
          exclude:tried
        });
      }catch{
        ticket=null;
      }

      const serviceId=ticket?.service||[plan.primary,...plan.fallbacks.map(f=>f.service)].find(id=>!tried.includes(id));
      if(!serviceId)break;
      tried.push(serviceId);

      const isFallback=serviceId!==plan.primary;
      const isLastAttempt=(ticket?ticket.remainingCount===0:tried.length>=maxAttempts);
      const serviceConfigs=filterTempConfigForFallback(e?.serviceConfigs,isFallback,isLastAttempt);

      try{
        const inst=await origJo({...e,service:serviceId,serviceConfigs},t);
        if(!inst||typeof inst[method]!=='function'){
          throw new Error(`Service ${serviceId} does not support ${method}`);
        }
        const out=await inst[method](...args);
        if(ticket?.leaseId){
          try{await rpc('owenRouteRelease',{leaseId:ticket.leaseId,service:serviceId,ok:true});}catch{}
        }
        return out;
      }catch(err){
        lastError=err;
        if(ticket?.leaseId){
          try{
            await rpc('owenRouteRelease',{
              leaseId:ticket.leaseId,
              service:serviceId,
              ok:false,
              error:serializeErrorForRpc(err)
            });
          }catch{}
        }
        const classified=classifyError(err);
        if(!classified.failover||isLastAttempt)throw err;
      }
    }
    throw lastError||new Error('Translation failed across all configured routes');
  }

  // Pick the preferred non-cooling service read-only so property checks like
  // `translator.isAI` and `translator.supportsGeneralAIMessage` work immediately
  // without mutating half-open probe state.
  let initialService=plan.primary;
  try{
    const picked=await rpc('owenRoutePeek',{
      primary:plan.primary,
      fallbacks:plan.fallbacks
    });
    if(picked)initialService=picked;
  }catch{}

  let base;
  try{
    base=await origJo({...e,service:initialService,serviceConfigs:initialService===plan.primary?e?.serviceConfigs:undefined},t);
  }catch{
    const fallbackSvc=plan.fallbacks[0]?.service;
    base=fallbackSvc?await origJo({...e,service:fallbackSvc,serviceConfigs:undefined},t):await origJo(e,t);
  }

  return new Proxy(base,{
    get(target,prop,receiver){
      if(prop==='sendMessage'||prop==='translate'||prop==='translateList'){
        return (...args)=>runWithFailover(prop,args);
      }
      const val=Reflect.get(target,prop,receiver);
      return typeof val==='function'?val.bind(target):val;
    }
  });
}

const api={
  SCENE_KEYS,
  DEFAULT_PRIMARY_CONCURRENCY,
  mapUsageScene,
  resolveRoutePlan,
  parseCooldownHintMs,
  classifyError,
  isHardNonRetryableError,
  createRouterState,
  executeRoutedTranslation,
  wrapDirectTranslator
};

root.OwenRoutingCore=api;
if(typeof module!=='undefined'&&module.exports)module.exports=api;
})(globalThis);
