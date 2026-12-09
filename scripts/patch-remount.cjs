'use strict';
const assert=require('node:assert/strict');

// Keep translated paragraphs steady in their target language under dynamic DOM
// churn (React SPAs such as X Articles / X timelines and flatmates.com.au):
// 1. Remount stand-in (owenReuseRemounted): when a site rebuilds unchanged
//    bilingual DOM in the same mutation batch, show the translation via ::after
//    until the fresh translation lands.
// 2. Live-translation retention (owenKeepTranslatedParagraph):
//    - Prevents S(M) reusedRoots from treating in-place translation-only
//      paragraphs (data-imt-translation-only="1", no .target-wrapper child) as
//      missing translations and reverting them via s2().
//    - Prevents benign mutations inside [data-imt-p="1"] from triggering s2()
//      when the translated text or bilingual source text has not changed.
//    - If the host/React resets text nodes inside a translated paragraph back
//      to the exact original source text, re-applies the target text in-place
//      synchronously before paint (and re-binds replaced text nodes so Restore
//      still returns the original cleanly).
//    - Keeps existing translations instead of letting stable-window wipe them
//      to English and abandon them.
// 3. Fixes s2() cleanup ordering so classic-replacement translation-only
//    paragraphs restore rootNodes before removing .target-wrapper (instead of
//    blanking the paragraph to "").
// 4. Guards self-update detection in Pde() and synchronously before await hge()
//    in yge().

const RUNTIME=`function owenReuseRemounted(records){const W="immersive-translate-target-wrapper",A="data-owen-reuse",P='[data-imt-p="1"],['+A+"]",done=w=>!w.hasAttribute("data-immersive-translate-loading-id")&&!w.querySelector('[class*="loading"],[class*="error"]'),source=el=>{let s="";const walk=n=>{for(const c of n.childNodes)c.nodeType===3?s+=c.data:c.nodeType===1&&!c.classList.contains(W)&&walk(c)};return walk(el),s.replace(/\\s+/g," ").trim()},removed=new Map;for(const r of records)for(const n of r.removedNodes){if(n.nodeType!==1)continue;for(const p of n.matches(P)?[n,...n.querySelectorAll(P)]:n.querySelectorAll(P)){const ws=[...p.querySelectorAll("."+W)].filter(w=>w.closest(P)===p&&!w.parentElement.closest("."+W)&&done(w)),shown=ws.length?ws.map(w=>"\\n"+w.textContent.trim()).join(""):p.getAttribute(A),text=shown&&source(p);text&&removed.set(p.tagName+"|"+text,shown)}}if(!removed.size)return;if(!document.getElementById("owen-reuse-style")){const s=document.createElement("style");s.id="owen-reuse-style",s.textContent="["+A+"]::after{content:attr("+A+");white-space:pre-line}",(document.head||document.documentElement).append(s)}for(const r of records)for(const n of r.addedNodes){if(n.nodeType!==1||!n.isConnected)continue;for(const el of [n,...n.querySelectorAll("*")]){const shown=el.querySelector("."+W)?null:removed.get(el.tagName+"|"+source(el));if(!shown)continue;el.setAttribute(A,shown);let timer;const drop=()=>{watch.disconnect(),clearTimeout(timer),el.removeAttribute(A)},watch=new MutationObserver(()=>{[...el.querySelectorAll("."+W)].some(done)&&drop()});watch.observe(el,{childList:!0,subtree:!0}),timer=setTimeout(drop,5e3)}}}
function owenWrapperReady(w){return!!w&&w.nodeType===1&&!w.hasAttribute("data-immersive-translate-loading-id")&&!w.querySelector('[class*="loading"],[class*="error"]')}
function owenCollectTextNodes(el,skip){const out=[],W="immersive-translate-target-wrapper",walk=n=>{for(const c of n.childNodes){if(c.nodeType===3){if(!c.immersive&&(c.nodeValue||"").trim()&&(!skip||!skip.has(c)))out.push(c)}else if(c.nodeType===1){if(c.immersive||c.formatHtml||c.classList.contains(W)||c.tagName==="SCRIPT"||c.tagName==="STYLE")continue;walk(c)}}};return walk(el),out}
function owenNormTextNodes(nodes){let s="";for(const n of nodes)s+=" "+(n.nodeValue||"");return s.replace(/\\s+/g," ").trim()}
function owenSyncParagraphSnap(el,para){if(!el||el.nodeType!==1)return;if(!para||para.state==="original"){delete el.owenSourceSnap,delete el.owenOutsideSnap;return}const ps=Array.isArray(el.paragraphs)?el.paragraphs:[para];if(ps.some(p=>p.state==="dual")){el.owenSourceSnap=owenNormTextNodes(owenCollectTextNodes(el));return}const known=new Set;for(const p of ps)for(const it of p.imtTranslationOnlyTextBackup?.items||[])it?.node&&known.add(it.node);el.owenOutsideSnap=owenNormTextNodes(owenCollectTextNodes(el,known))}
function owenKeepTranslatedParagraph(el,markSelf){if(!el||el.nodeType!==1||!el.isConnected)return!1;const ps=el.paragraphs;if(!Array.isArray(ps)||!ps.length)return!1;let hasDual=!1,hasInPlace=!1;const known=new Set,reapply=[],rebind=[];for(const p of ps){if(!p||p.error)return!1;if(p.state==="translation"&&p.imtTranslationOnlyTextBackup?.items?.length){hasInPlace=!0;const items=p.imtTranslationOnlyTextBackup.items;const disconnected=items.some(it=>!it?.node||!it.node.isConnected||!el.contains(it.node));if(disconnected){if(ps.length!==1)return!1;const live=owenCollectTextNodes(el);if(live.length!==items.length)return!1;for(let k=0;k<items.length;k++){const it=items[k],ln=live[k],cur=(ln.nodeValue||"").trim(),written=(it.owenWritten??it.mapValue??"").trim(),orig=(it.value||"").trim();if(cur!==written&&cur!==orig)return!1;known.add(ln),rebind.push({it,node:ln}),cur===orig&&orig!==written&&reapply.push({node:ln,written:it.owenWritten??it.mapValue??""})}}else{for(const it of items){known.add(it.node);const cur=(it.node.nodeValue||"").trim(),written=(it.owenWritten??it.mapValue??"").trim(),orig=(it.value||"").trim();if(cur===written)continue;if(cur===orig&&orig!==written){reapply.push({node:it.node,written:it.owenWritten??it.mapValue??""});continue}return!1}}}else if(p.state==="translation"){const w=p.targetNodes?.[0];if(!w||!w.isConnected||!el.contains(w)||!owenWrapperReady(w))return!1}else if(p.state==="dual"){hasDual=!0;const w=p.targetNodes?.[0];if(!w||!w.isConnected||!el.contains(w)||!owenWrapperReady(w))return!1}else return!1}if(hasDual){if(typeof el.owenSourceSnap!=="string")return!1;if(owenNormTextNodes(owenCollectTextNodes(el))!==el.owenSourceSnap)return!1}else{if(typeof el.owenOutsideSnap==="string"&&owenNormTextNodes(owenCollectTextNodes(el,known))!==el.owenOutsideSnap)return!1;if(typeof el.owenOutsideSnap!=="string"&&owenCollectTextNodes(el,known).length>0)return!1}if(rebind.length)for(const r of rebind)r.it.node=r.node;if(reapply.length){markSelf&&markSelf(el);for(const r of reapply)r.node.nodeValue=r.written;hasInPlace&&!el.hasAttribute("data-imt-translation-only")&&el.setAttribute("data-imt-translation-only","1")}return!0}
`;

module.exports=ctx=>{
 const c=ctx.file('content_main.js');
 c.replace(0,0,RUNTIME,'remount & stability: helpers for remount stand-in and target-language retention');

 // 1. Record exact written nodeValue on each in-place translation-only backup item.
 c.once(
  'if(y.includes("href:")&&v&&!x){g.nodeValue=p;continue}g.nodeValue=h}let c=vqe(t,n);',
  'if(y.includes("href:")&&v&&!x){g.nodeValue=p;continue}g.nodeValue=h}for(let g of l.items)g.owenWritten=g.node.nodeValue||"";let c=vqe(t,n);',
  'stability: capture written value on in-place backup items'
 );

 // 2. Snapshot source/outside text right after a1() commits a paragraph transition.
 c.once(
  'Op=null,c?(NN(l),t.state=n,s=!0):t.insertFailedReason="handler_failed"',
  'Op=null,c?(NN(l),t.state=n,s=!0,owenSyncParagraphSnap(r,t)):t.insertFailedReason="handler_failed"',
  'stability: snapshot paragraph text on a1 commit'
 );

 // 3. Mark self-update in Pde() (article terminology live updates) so dynamic observer ignores it.
 c.once(
  'function Pde(e,t,n){let r=t.commonAncestorContainer,i=cO(t,r);if(i===null)return;',
  'function Pde(e,t,n){let r=t.commonAncestorContainer,i=cO(t,r);if(i===null)return;Tg(r);',
  'stability: mark self-update in Pde'
 );
 c.once(
  'return eO(s)===!0?(is(o.filter(u=>u!==n)),j9(n)?n:void 0):(a?.parentNode?a.parentNode.replaceChild(n,a):t1(s),is(t.rootNodes),is(o.filter(u=>u!==n)),q9(e,t,n),j9(n)?n:void 0)',
  'return eO(s)===!0?(owenSyncParagraphSnap(r,t),is(o.filter(u=>u!==n)),j9(n)?n:void 0):(a?.parentNode?a.parentNode.replaceChild(n,a):t1(s),is(t.rootNodes),is(o.filter(u=>u!==n)),owenSyncParagraphSnap(r,t),q9(e,t,n),j9(n)?n:void 0)',
  'stability: refresh paragraph snap after Pde update'
 );

 // 4. Dynamic mutation observer:
 //    - Run owenReuseRemounted before anything else.
 //    - Capture self-updates (bN) synchronously BEFORE await hge(), and keep/re-apply
 //      intact or host-reset translated paragraphs before paint so they never enter D/s2.
 const observers=c.nodes('NewExpression').filter(n=>n.callee.name==='MutationObserver'&&n.arguments[0]?.type==='ArrowFunctionExpression'&&c.text(n).includes('"dynamic_mutation_record_count"'));
 assert.equal(observers.length,1,'content_main.js: dynamic mutation observer');
 const fn=observers[0].arguments[0],rec=fn.params[0].name;
 c.replace(
  fn.body.start+1,
  fn.body.start+1,
  `try{owenReuseRemounted(${rec})}catch{}const owenSkipRecs=new Set;if(c()&&!Wr())for(const R of ${rec}){try{const P=R.target,U=P.nodeType===Node.ELEMENT_NODE?P:P.parentElement;if(!U)continue;if(bN(U)){owenSkipRecs.add(R);continue}const p=U.closest('[data-imt-p="1"]');if(p&&e.translateState!=="original"&&owenKeepTranslatedParagraph(p,Tg))owenSkipRecs.add(R)}catch{}}`,
  'stability: synchronous self-update capture and in-place retention before paint'
 );
 c.once(
  'for(let R of k)try{let P=R.target,U=P.nodeType===Node.ELEMENT_NODE?P:P.parentElement;if(!U||YQe(R,U,O,n))continue;let _=U.closest(\'[data-imt-p="1"]\');if(_){D.add(_);continue}',
  'for(let R of k)try{if(owenSkipRecs.has(R))continue;let P=R.target,U=P.nodeType===Node.ELEMENT_NODE?P:P.parentElement;if(!U||YQe(R,U,O,n))continue;let _=U.closest(\'[data-imt-p="1"]\');if(_){if(e.translateState!=="original"&&owenKeepTranslatedParagraph(_,Tg))continue;D.add(_);continue}',
  'stability: skip self-captured and intact translated paragraphs in dynamic observer'
 );

 // 5. S(M) reusedRoots: recognize live in-place translation-only paragraphs (no .target-wrapper child).
 c.once(
  'let F=D.closest(\'[data-imt-p="1"]\');if(!F||F.querySelector?.("."+Rt))continue;',
  'let F=D.closest(\'[data-imt-p="1"]\');if(!F||F.querySelector?.("."+Rt)||owenKeepTranslatedParagraph(F,Tg))continue;',
  'stability: do not mark in-place translation-only paragraphs as reusedRoots'
 );

 // 6. w() dirty-root cleanup: never wipe intact paragraphs or strand them under stable-window.
 c.once(
  'if(B===document.body&&B.hasAttribute("data-imt-p")&&L>2){i.delete(_);continue}s2(B),R.add(_),i.delete(_)',
  'if(B===document.body&&B.hasAttribute("data-imt-p")&&L>2){i.delete(_);continue}if(e.translateState!=="original"&&owenKeepTranslatedParagraph(B,Tg)){i.delete(_);continue}if(B.paragraphs?.some(q=>q.state==="translation"||q.state==="dual")&&ege(B,{enableStableWindow:e.ctx.rule.mutationConfig.paragraphStableWindow!==!1}).shouldSkip){i.delete(_);continue}s2(B),R.add(_),i.delete(_)',
  'stability: guard s2 against intact paragraphs and stable-window reversion'
 );

 // 7. s2(): restore translation-only paragraphs BEFORE removing .target-wrapper so
 //    classic-replacement paragraphs restore rootNodes cleanly instead of blanking.
 c.once(
  'let t=n=>{let r=n,i=r?.paragraphs?.length;i&&(e.querySelectorAll("."+Rt).forEach(o=>{Rc(o),o.remove()}),r.paragraphs?.forEach(o=>{o.state==="translation"&&a1(ze.ctx,o,"original")}),r.paragraphs=[],i&&n.removeAttribute("data-imt-p"),_b(n,P4))};e.querySelectorAll("[data-imt-p]").forEach(n=>{t(n)}),t(e),$n.clearMark(e,!0)',
  'let t=n=>{let r=n,i=r?.paragraphs?.length;i&&(r.paragraphs?.forEach(o=>{o.state==="translation"&&a1(ze.ctx,o,"original")}),n.querySelectorAll("."+Rt).forEach(o=>{Rc(o),o.remove()}),r.paragraphs=[],delete n.owenSourceSnap,delete n.owenOutsideSnap,n.removeAttribute("data-imt-p"),_b(n,P4))};e.querySelectorAll("[data-imt-p]").forEach(n=>{t(n)}),t(e),e.querySelectorAll("."+Rt).forEach(o=>{Rc(o),o.remove()}),$n.clearMark(e,!0)',
  'stability: restore translation-only rootNodes before removing target wrappers in s2'
 );
};
