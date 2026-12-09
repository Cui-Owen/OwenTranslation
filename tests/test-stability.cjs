'use strict';
// Translation stability checks: once a paragraph is translated (bilingual or
// translation-only), benign mutations, S(M) ancestor sweeps, host English
// resets, and pre-wrap styling must never flip it back to English or blank it.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),vm=require('node:vm');
const {Patch}=require('../scripts/patch-lib.cjs');
const extension=path.resolve(__dirname,'..','extension');
const code=fs.readFileSync(path.join(extension,'content_main.js'),'utf8');
const p=new Patch('content_main.js',code);
let count=0;
const test=(name,run)=>{run();count++;console.log('PASS stability: '+name);};

// 1. Extract and execute the shipped mixed-mode nowrap detector (zqe).
const nwNode=p.nodes('FunctionDeclaration').find(n=>{
 const t=p.text(n);
 return t.includes('.whiteSpace||""')&&t.includes('.textOverflow')&&t.includes('scrollWidth');
});
test('shipped mixed-mode nowrap detector ignores pre-wrap/pre-line and unclipped boxes',()=>{
 assert.ok(nwNode,'nowrap detector found');
 const fn=vm.runInNewContext(`(${p.text(nwNode)})`);
 // X Articles & X tweets use white-space: pre-wrap with default text-overflow: clip.
 assert.equal(fn({whiteSpace:'pre-wrap',textOverflow:'clip',overflow:'visible',overflowX:'visible'},{scrollWidth:566,clientWidth:566}),false);
 assert.equal(fn({whiteSpace:'pre-line',textOverflow:'clip',overflow:'visible',overflowX:'visible'},{scrollWidth:566,clientWidth:566}),false);
 assert.equal(fn({whiteSpace:'nowrap',textOverflow:'clip',overflow:'visible',overflowX:'visible'},{scrollWidth:100,clientWidth:100}),false);
 // Genuine single-line truncated / clipped / overflowing boxes still trigger.
 assert.equal(fn({whiteSpace:'nowrap',textOverflow:'ellipsis',overflow:'hidden',overflowX:'hidden'},{scrollWidth:100,clientWidth:100}),true);
 assert.equal(fn({whiteSpace:'nowrap',textOverflow:'clip',overflow:'hidden',overflowX:'hidden'},{scrollWidth:100,clientWidth:100}),true);
 assert.equal(fn({whiteSpace:'nowrap',textOverflow:'clip',overflow:'visible',overflowX:'visible'},{scrollWidth:240,clientWidth:100}),true);
 assert.equal(fn({whiteSpace:'pre',textOverflow:'clip',overflow:'hidden',overflowX:'hidden'},{scrollWidth:100,clientWidth:100}),true);
});

// 2. Extract and execute shipped owenKeepTranslatedParagraph / owenSyncParagraphSnap helpers.
const helperNames=['owenWrapperReady','owenCollectTextNodes','owenNormTextNodes','owenSyncParagraphSnap','owenKeepTranslatedParagraph'];
const helperSrc=helperNames.map(name=>{
 const fn=p.functions(name)[0];
 assert.ok(fn,`helper ${name} exists in content_main.js`);
 return p.text(fn);
}).join('\n');
const ctx=vm.createContext({});
vm.runInContext(helperSrc,ctx);

function makeNode(tag,children=[],attrs={}){
 const classes=new Set((attrs.class||'').split(/\s+/).filter(Boolean));
 const attrMap=new Map(Object.entries(attrs));
 const node={
  nodeType:1,tagName:tag.toUpperCase(),isConnected:true,childNodes:[],
  classList:{contains:c=>classes.has(c)},
  hasAttribute:k=>attrMap.has(k),
  setAttribute:(k,v)=>attrMap.set(k,String(v)),
  getAttribute:k=>attrMap.get(k)??null,
  querySelector:()=>null,
  contains(target){
   if(target===this)return true;
   return this.childNodes.some(c=>c===target||(c.contains&&c.contains(target)));
  }
 };
 for(const c of children)node.childNodes.push(c);
 return node;
}
function makeText(val){return {nodeType:3,isConnected:true,nodeValue:val};}

test('intact in-place translation-only paragraph is retained without revert',()=>{
 const t1=makeText('中文译文');
 const el=makeNode('p',[makeNode('span',[t1])],{'data-imt-p':'1','data-imt-translation-only':'1'});
 const para={state:'translation',imtTranslationOnlyTextBackup:{items:[{node:t1,value:'Hello world',mapValue:'中文译文',owenWritten:'中文译文'}]}};
 el.paragraphs=[para];
 ctx.owenSyncParagraphSnap(el,para);
 let marked=0;
 assert.equal(ctx.owenKeepTranslatedParagraph(el,()=>{marked++;}),true);
 assert.equal(marked,0);
 assert.equal(t1.nodeValue,'中文译文');
});

test('host resetting text back to exact original English snaps back to Chinese synchronously',()=>{
 const t1=makeText('Hello world');
 const el=makeNode('p',[makeNode('span',[t1])],{'data-imt-p':'1'});
 const para={state:'translation',imtTranslationOnlyTextBackup:{items:[{node:t1,value:'Hello world',mapValue:'中文译文',owenWritten:'中文译文'}]}};
 el.paragraphs=[para];
 el.owenOutsideSnap='';
 let marked=0;
 assert.equal(ctx.owenKeepTranslatedParagraph(el,()=>{marked++;}),true);
 assert.equal(marked,1);
 assert.equal(t1.nodeValue,'中文译文');
 assert.equal(el.getAttribute('data-imt-translation-only'),'1');
});

test('host replacing child span with fresh original-English span re-binds and re-applies Chinese',()=>{
 const oldT=makeText('中文译文');oldT.isConnected=false;
 const newT=makeText('Hello world');
 const el=makeNode('p',[makeNode('span',[newT])],{'data-imt-p':'1'});
 const item={node:oldT,value:'Hello world',mapValue:'中文译文',owenWritten:'中文译文'};
 const para={state:'translation',imtTranslationOnlyTextBackup:{items:[item]}};
 el.paragraphs=[para];
 el.owenOutsideSnap='';
 let marked=0;
 assert.equal(ctx.owenKeepTranslatedParagraph(el,()=>{marked++;}),true);
 assert.equal(marked,1);
 assert.equal(item.node,newT,'backup item re-bound to live text node for clean restore');
 assert.equal(newT.nodeValue,'中文译文');
});

test('genuinely new text or appended Show-more text is NOT suppressed',()=>{
 const t1=makeText('Completely different article text');
 const el=makeNode('p',[makeNode('span',[t1])],{'data-imt-p':'1','data-imt-translation-only':'1'});
 const para={state:'translation',imtTranslationOnlyTextBackup:{items:[{node:t1,value:'Hello world',mapValue:'中文译文',owenWritten:'中文译文'}]}};
 el.paragraphs=[para];
 el.owenOutsideSnap='';
 assert.equal(ctx.owenKeepTranslatedParagraph(el,()=>{}),false,'changed text allows re-translation');

 const t2=makeText('中文译文');
 const extra=makeText('Appended after Show more');
 const el2=makeNode('p',[makeNode('span',[t2]),makeNode('span',[extra])],{'data-imt-p':'1','data-imt-translation-only':'1'});
 const para2={state:'translation',imtTranslationOnlyTextBackup:{items:[{node:t2,value:'Hello world',mapValue:'中文译文',owenWritten:'中文译文'}]}};
 el2.paragraphs=[para2];
 el2.owenOutsideSnap='';
 assert.equal(ctx.owenKeepTranslatedParagraph(el2,()=>{}),false,'appended Show-more text allows re-translation');
});

test('classic-replacement and bilingual paragraphs retain intact translations and detect source edits',()=>{
 const w=makeNode('font',[makeText('中文译文')],{class:'immersive-translate-target-wrapper'});
 const classicEl=makeNode('blockquote',[w],{'data-imt-p':'1'});
 const classicPara={state:'translation',targetNodes:[w]};
 classicEl.paragraphs=[classicPara];
 ctx.owenSyncParagraphSnap(classicEl,classicPara);
 assert.equal(ctx.owenKeepTranslatedParagraph(classicEl,()=>{}),true);
 classicEl.childNodes.push(makeNode('span',[makeText('Expanded quote')]));
 assert.equal(ctx.owenKeepTranslatedParagraph(classicEl,()=>{}),false);

 const src=makeText('Source text');
 const dw=makeNode('font',[makeText('中文译文')],{class:'immersive-translate-target-wrapper'});
 const dualEl=makeNode('p',[makeNode('span',[src]),dw],{'data-imt-p':'1'});
 const dualPara={state:'dual',targetNodes:[dw]};
 dualEl.paragraphs=[dualPara];
 ctx.owenSyncParagraphSnap(dualEl,dualPara);
 assert.equal(ctx.owenKeepTranslatedParagraph(dualEl,()=>{}),true);
 src.nodeValue='Edited source text';
 assert.equal(ctx.owenKeepTranslatedParagraph(dualEl,()=>{}),false);
});

test('shipped content_main.js wires S(M), s2, Pde, and dynamic observer guards',()=>{
 // S(M) recognizes live in-place translation-only paragraphs via owenKeepTranslatedParagraph.
 assert.match(code,/owenKeepTranslatedParagraph\(\w+,\w+\)\)continue;/);
 // s2 restores translation-only paragraphs before removing target wrappers.
 const s2=p.functions('s2')[0];
 assert.ok(s2,'s2 function exists');
 const s2Src=p.text(s2);
 const restoreAt=s2Src.indexOf('"original"');
 const removeAt=s2Src.indexOf('.remove()');
 assert.ok(restoreAt>0&&removeAt>restoreAt,'s2 restores translation-only rootNodes before removing wrappers');
 // Pde calls Tg self-update marker.
 const pde=p.functions('Pde')[0];
 assert.ok(pde&&p.text(pde).includes('Tg('),'Pde marks self-update');
 // Dynamic observer captures self-updates synchronously before await hge.
 assert.ok(code.includes('owenSkipRecs'),'synchronous self-update capture present');
});

console.log(`PASS ${count} stability checks`);
