// Look up tab and picture viewer for sacks.html. Loaded after the page's own script and shares its helpers ($, ls, call, post, say, saved, jobs).
'use strict';
/* ---- look up: search, sort, big pictures ---- */
const TYPE_NAME = {Jute:'Jute (burlap)',Sisal:'Sisal'};
let order=[];   // ids in the order shown, for next / previous
const styleById = id => saved.find(x=>x.id===id);
function drawList(){
  const all=[...jobs.map(j=>({...j,pending:true})),...saved].filter((x,i,a)=>a.findIndex(y=>y.id===x.id)===i), live=all.filter(x=>x.status!=='Removed');
  $('tlook').textContent=`Look up (${live.length})`; if (!document.body.classList.contains('look')) return;
  const words=$('find').value.toLowerCase().split(/\s+/).filter(Boolean), by=$('sort').value, num=x=>+(/\d+$/.exec(x.code)||[0])[0];
  const hit=x=>{ const hay=[x.code,x.country,TYPE_NAME[x.type]||'type not set',x.size,x.desc].join(' ').toLowerCase(); return words.every(w=>hay.includes(w)); };
  const ty=x=>x.type?TYPE_NAME[x.type]:'Type not set', c=(a,b)=>(a||'').localeCompare(b||'');
  const sorts={country:(a,b)=>c(a.country,b.country)||c(ty(a),ty(b))||num(a)-num(b),type:(a,b)=>c(ty(a),ty(b))||c(a.country,b.country)||num(a)-num(b),newest:(a,b)=>c(b.at,a.at)};
  const show=all.filter(hit).sort((a,b)=>(a.status==='Removed')-(b.status==='Removed')||sorts[by](a,b)); order=show.filter(x=>!x.pending).map(x=>x.id);
  const head=x=>x.status==='Removed'?'Removed':by==='country'?x.country:by==='type'?ty(x):''; let last=''; const out=[], count={}; show.forEach(x=>count[head(x)]=(count[head(x)]||0)+1);
  for (const x of show){ const h=head(x); if (h && h!==last) { const e=document.createElement('h2'); e.textContent=`${h} (${count[h]})`; out.push(e); last=h; } out.push(card(x)); }
  if (!out.length) { const e=document.createElement('p'); e.textContent=all.length?'Nothing matches that search.':'No styles yet.'; out.push(e); }
  $('list').replaceChildren(...out);
}
function card(x){
  const d=document.createElement('div'); d.className='it'+(x.status==='Removed'?' gone':''); d.dataset.code=x.code;
  const p=document.createElement('button'); p.className='ph'; p.setAttribute('aria-label',`Open ${x.code} photos`); const im=new Image(); im.alt=''; const th=x.thumb||ls.get('thumbs',{})[x.id]; if (th) im.src=th; p.append(im);
  if (!x.pending) { p.onclick=()=>openStyle(x.id); im.dataset.f=fileId(x.front)||fileId(x.back)||''; if (im.dataset.f) seen.observe(im); }
  const m=document.createElement('div'), b=document.createElement('strong'), sm=document.createElement('small'); b.textContent=x.code; sm.textContent=[x.country,x.type?TYPE_NAME[x.type]:'',(+x.qtyA||+x.qtyB)?`A ${x.qtyA||0}, B ${x.qtyB||0}`:x.pending?'':'No count yet',x.desc,x.pending?(x.err||'uploading'):''].filter(Boolean).join(' · '); m.append(b,sm); d.append(p,m);
  if (!x.pending && !x.type && x.status!=='Removed') d.append(typeButtons(x));
  return d;
}
function typeButtons(x){ const t=document.createElement('div'); t.className='ty'; for (const k of Object.keys(TYPE_NAME)) { const b=document.createElement('button'); b.textContent=k; b.classList.toggle('on',x.type===k); b.onclick=()=>change(x.id,{type:k}); t.append(b); } return t; }
async function change(id, what){   // shows at once, and goes back if the save fails
  const x=styleById(id); if (!x) return false; const old={}; for (const k in what) old[k]=x[k]; Object.assign(x,what); redraw();
  try{ await post('/sacks/edit',{id,...what}); ls.set('styles',saved); return true; }
  catch(e){ const y=styleById(id); if (y) Object.assign(y,old); redraw(); const t=`Could not save ${x.code}: ${e.message}`; say(t); vsay(t); if (e.status===401) { authBad=true; askPin(); } return false; }
}
/* counts save themselves a moment after the last tap */
const due={}; function count(id,k,v){ const x=styleById(id); if (!x) return; const d=due[id]||(due[id]={what:{},old:{qtyA:x.qtyA,qtyB:x.qtyB}}); d.what['qty'+k]=v; x['qty'+k]=v; vsay('Saving…'); clearTimeout(d.t); d.t=setTimeout(()=>saveCount(id),800); }
async function saveCount(id){ const d=due[id], x=styleById(id); if (!d) return; delete due[id]; d.busy=true; due['*'+id]=d;
  try{ await post('/sacks/edit',{id,...d.what}); ls.set('styles',saved); if (V.id===id&&!due[id]) { vsay('Saved'); setTimeout(()=>{ if ($('vmsg').textContent==='Saved') vsay(''); },1000); } drawList(); }
  catch(e){ if (!due[id]) { const y=styleById(id); if (y) Object.assign(y,d.old); redraw(); } const m=`Count for ${x?x.code:'that style'} did not save: ${e.message}. Enter it again.`; say(m); vsay(m); if (e.status===401) { authBad=true; askPin(); } } finally { delete due['*'+id]; } }
function redraw(){ const y=scrollY; drawList(); scrollTo(0,y); if (V.id && !$('view').hidden) drawInfo(); }

/* pictures: small ones for the wall, full ones for the viewer; kept on the phone after the first look */
const fileId = u => (/\/d\/([\w-]+)/.exec(u||'')||[])[1] || '';
const pics = {}; let picQ=[], picN=0;
function pic(f, size){ const k=f+(size||''); return pics[k] || (pics[k]=new Promise((ok,no)=>{ picQ[size?'push':'unshift']({f,size,ok,no}); pumpPics(); }).catch(e=>{ delete pics[k]; throw e; })); }
function pumpPics(){ while (picN<4 && picQ.length) { const j=picQ.shift(); picN++; loadPic(j.f,j.size).then(j.ok,j.no).finally(()=>{ picN--; pumpPics(); }); } }
async function loadPic(f, size){
  const at=`${API}/sacks/img?f=${f}${size?'&size='+size:''}`; let store=null; try{ store=await caches.open('sack-pics'); const h=await store.match(at); if (h) return URL.createObjectURL(await h.blob()); }catch(e){ store=null; }
  for (let n=0;;n++) try{ const r=await fetch(at,{headers:{'X-Auth-Token':ls.get('key','')}}); if (!r.ok) { const d=await r.json().catch(()=>({})); const e=new Error(d.detail||'Error '+r.status); e.status=r.status; throw e; }
      const b=await r.blob(); if (store) await store.put(at,new Response(b,{headers:{'Content-Type':b.type}})).catch(()=>{}); return URL.createObjectURL(b); }
    catch(e){ if (e.status===401) { authBad=true; askPin(); throw e; } if (n>=2) throw e instanceof TypeError ? new Error('No connection') : e; await new Promise(r=>setTimeout(r,1000*(n+1))); }
}
const seen = new IntersectionObserver(es=>es.forEach(e=>{ if (!e.isIntersecting) return; seen.unobserve(e.target); const im=e.target; pic(im.dataset.f,'thumb').then(u=>{ im.src=u; }).catch(()=>{ im.alt='Photo did not load. Tap to try again.'; }); }),{rootMargin:'300px'});

/* viewer: tap or pinch to zoom, drag to move, swipe for the next sack */
const V={id:null,srcs:[],side:0,s:1,x:0,y:0,n:0}, stage=$('stage'), vimg=$('vimg'); const vsay=t=>{ $('vmsg').textContent=t||''; };
function openView(o){ const was=!$('view').hidden; Object.assign(V,{id:null,side:0},o); $('view').hidden=false; document.body.style.overflow='hidden'; if (!was) history.pushState({view:1},''); $('vprev').hidden=$('vnext').hidden=!V.id; $('vtitle').textContent=V.title; drawInfo(); showSide(V.side); }
function openStyle(id, side){ const x=styleById(id); if (!x) return; openView({id,side:side||0,title:`${x.code}  ${x.country}`,srcs:[x.front,x.back].map(u=>fileId(u)?()=>pic(fileId(u)):null)}); }
function closeView(){ $('view').hidden=true; document.body.style.overflow=''; V.id=null; vimg.removeAttribute('src'); }
addEventListener('popstate',()=>{ if (!$('view').hidden) closeView(); }); $('vclose').onclick=()=>history.back();
async function showSide(i){ if (!V.srcs[i]) i=V.srcs[i?0:1]?(i?0:1):i; V.side=i; $('vf').classList.toggle('on',i===0); $('vb').classList.toggle('on',i===1); $('vf').disabled=!V.srcs[0]; $('vb').disabled=!V.srcs[1]; fit(); vimg.removeAttribute('src'); const n=++V.n; vsay(V.srcs[i]?'Loading…':'No photo'); if (!V.srcs[i]) return;
  try{ const u=await V.srcs[i](); if (n!==V.n) return; vimg.src=u; await vimg.decode().catch(()=>{}); if (n===V.n) vsay(''); }catch(e){ if (n===V.n) vsay('Photo did not load: '+e.message); } }
$('vf').onclick=()=>showSide(0); $('vb').onclick=()=>showSide(1);
function step(d){ const i=order.indexOf(V.id); if (i<0||!order[i+d]) return; openStyle(order[i+d],V.side); } $('vprev').onclick=()=>step(-1); $('vnext').onclick=()=>step(1);
function put(){ const w=stage.clientWidth,h=stage.clientHeight; V.s=Math.max(1,Math.min(8,V.s)); V.x=Math.min(0,Math.max(w-w*V.s,V.x)); V.y=Math.min(0,Math.max(h-h*V.s,V.y)); vimg.style.transform=`translate(${V.x}px,${V.y}px) scale(${V.s})`; }
function fit(){ V.s=1; V.x=V.y=0; put(); }
function zoomAt(px,py,s){ s=Math.max(1,Math.min(8,s)); V.x=px-(px-V.x)*s/V.s; V.y=py-(py-V.y)*s/V.s; V.s=s; put(); }
const P=new Map(); let g=null; const at=e=>{ const r=stage.getBoundingClientRect(); return {x:e.clientX-r.left,y:e.clientY-r.top}; };
stage.onpointerdown=e=>{ try{ stage.setPointerCapture(e.pointerId); }catch(x){} P.set(e.pointerId,at(e)); if (P.size===1) g={t:Date.now(),a:at(e),moved:0,multi:false}; else if (g) g.multi=true; };
stage.onpointermove=e=>{ const o=P.get(e.pointerId); if (!o) return; const n=at(e); if (P.size===2) { const q=[...P].find(([k])=>k!==e.pointerId)[1], d0=Math.hypot(o.x-q.x,o.y-q.y)||1, d1=Math.hypot(n.x-q.x,n.y-q.y); V.x+=(n.x-o.x)/2; V.y+=(n.y-o.y)/2; zoomAt((n.x+q.x)/2,(n.y+q.y)/2,V.s*d1/d0); } else if (V.s>1) { V.x+=n.x-o.x; V.y+=n.y-o.y; put(); } P.set(e.pointerId,n); if (g) g.moved=Math.max(g.moved,Math.hypot(n.x-g.a.x,n.y-g.a.y)); };
stage.onpointerup=stage.onpointercancel=e=>{ if (!P.delete(e.pointerId) || P.size || !g) return; const n=at(e), dx=n.x-g.a.x, q=g; g=null; if (e.type==='pointercancel' || q.multi) return; if (q.moved<10 && Date.now()-q.t<500) { if (V.s>1) fit(); else zoomAt(n.x,n.y,3); } else if (V.s===1 && V.id && Math.abs(dx)>60 && Math.abs(dx)>2*Math.abs(n.y-q.a.y)) step(dx<0?1:-1); };
stage.addEventListener('wheel',e=>{ e.preventDefault(); const n=at(e); zoomAt(n.x,n.y,V.s*(e.deltaY<0?1.25:.8)); },{passive:false});
addEventListener('keydown',e=>{ if ($('view').hidden || /INPUT|SELECT/.test(e.target.tagName)) return; if (e.key==='Escape') history.back(); if (e.key==='ArrowLeft') step(-1); if (e.key==='ArrowRight') step(1); });
function drawInfo(){ const box=$('vinfo'), x=V.id&&styleById(V.id); if (!x) { box.replaceChildren(); return; }
  const line=document.createElement('div'); line.textContent=[x.desc,x.size,x.status==='Removed'?'REMOVED':''].filter(Boolean).join(' · ');
  const row=document.createElement('div'); row.className='row'; row.append(...['A','B'].map(k=>{ const w=document.createElement('div'), l=document.createElement('label'), i=document.createElement('input'); l.textContent=k+' count'; i.inputMode='numeric'; i.id='v'+k; i.value=+x['qty'+k]||''; i.placeholder='0'; l.append(i);
    const set=v=>{ if (!/^\d{0,5}$/.test(v)) { vsay('Counts must be whole numbers.'); return; } i.value=v; count(x.id,k,v||'0'); }; i.oninput=()=>set(i.value.trim());
    const r=document.createElement('div'); r.className='row'; for (const n of [-1,1,10]) { const b=document.createElement('button'); b.textContent=(n>0?'+':'−')+Math.abs(n); b.setAttribute('aria-label',`${b.textContent} ${k}`); b.onclick=()=>set(String(Math.min(99999,Math.max(0,(+i.value||0)+n)))); r.append(b); } w.append(l,r); return w; }));
  const act=document.createElement('div'); act.className='row'; const btn=(t,f)=>{ const b=document.createElement('button'); b.textContent=t; b.onclick=async()=>{ b.disabled=true; try{ await f(); ls.set('styles',saved); }catch(e){ vsay(`Could not change ${x.code}: ${e.message}`); } redraw(); }; act.append(b); };
  if (x.front&&x.back&&x.status!=='Removed') btn('Flip',async()=>{ const r=await post('/sacks/swap',{id:x.id}), y=styleById(x.id); y.front=r.front; y.back=r.back; if (V.id===x.id) openStyle(x.id,V.side); });
  btn(x.status==='Removed'?'Undo remove':'Remove',async()=>{ const st=x.status==='Removed'?'Active':'Removed'; await post('/sacks/status',{id:x.id,status:st}); styleById(x.id).status=st; });
  const ty=typeButtons(x); ty.style.cssText='padding:4px 0!important'; box.replaceChildren(line,ty,row,act); }
$('find').oninput=drawList; $('sort').value=ls.get('sort','country'); $('sort').onchange=()=>{ ls.set('sort',$('sort').value); drawList(); };
function tab(look){ document.body.classList.toggle('look',look); $('tlook').classList.toggle('on',look); $('tadd').classList.toggle('on',!look); drawList(); scrollTo(0,0); } $('tlook').onclick=()=>{ tab(true); if (ls.get('key','')) loadList(); }; $('tadd').onclick=()=>tab(false);

/* start the page (last, so everything above exists) */
(async()=>{ try{ jobs=((await tx('jobs','readonly',s=>s.getAll()))||[]).sort((a,b)=>a.at.localeCompare(b.at)); }catch(e){ memOnly=true; say('This browser cannot store photos (private mode?). Keep this page open until uploads finish.'); }
  drawRecent(); draw(); drawList(); drawBar(); if(navigator.storage&&navigator.storage.persist) navigator.storage.persist().catch(()=>{});
  if(!ls.get('key','')) return askPin(); run(); loadList(); })();
