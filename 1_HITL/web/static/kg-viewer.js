/* Node IDs and coordinates belong to the graph identified by its digest. */
const kgStages = {mesh:'메시', function_space:'함수공간', weak_form:'약형', boundary_conditions:'경계조건', solve:'풀이', postprocess:'후처리'};
const kgStatus = {pending:'대기', retrieving:'검색 중', generating:'코드 생성 중', executing:'실행 중', passed:'통과', failed:'실패'};
const kgGraphs = new Map();
let currentGraphView;

function kgFetch(cache, url) {
  if (!cache.has(url)) {
    const response = fetch(url).then(r => {
      if (!r.ok) throw new Error('실행 기록 또는 해당 버전의 KG를 불러올 수 없습니다.');
      return r.json();
    }).catch(error => { cache.delete(url); throw error; });
    cache.set(url, response);
  }
  return cache.get(url);
}

function runGraphView(run) {
  if (currentGraphView?.id !== run.id) {
    currentGraphView?.destroy();
    currentGraphView = new RunGraphView(run.id);
  }
  currentGraphView.update(run);
  return currentGraphView.panel;
}

// Match retrieval's stage-wide expansion from the union of Procedure Top 3 hits.
function expansionWave(graph,active,queries){
  const index=new Map(graph.nodes.map(([id],i)=>[id,i]));
  const seeds=new Set();
  for(const query of queries){
    if(!query.top_3.length)throw new Error('검색 순위 기록이 비어 있습니다.');
    for(const {id} of query.top_3.slice(0,3)){
      if(!index.has(id)||!active.has(id))throw new Error('검색 순위와 KG 노드 기록이 일치하지 않습니다.');
      seeds.add(index.get(id));
    }
  }

  const neighbors=graph.nodes.map(()=>[]);
  const links=graph.edges.filter(([a,b])=>active.has(graph.nodes[a][0]) && active.has(graph.nodes[b][0]));
  for(const [a,b,kind] of links){
    neighbors[a].push([b,kind]);
    neighbors[b].push([a,kind]);
  }
  const hold=1100;
  const arrivals=new Map(Array.from(seeds,i=>[i,0]));
  const paths=[],traced=new Set(),frontier=new Set();
  const edgeKey=(a,b)=>Math.min(a,b)+'/'+Math.max(a,b);
  let last=hold;

  function travel(parent,children,departure){
    children.forEach((child,i)=>{
      if(arrivals.has(child))return;
      const begin=departure+650*i/Math.max(1,children.length-1);
      const end=begin+700;
      arrivals.set(child,end);
      paths.push({a:parent,b:child,start:begin,end,travels:true});
      traced.add(edgeKey(parent,child));
      last=Math.max(last,end);
    });
  }
  for(const seed of seeds){
    const children=[];
    for(const [child,kind] of neighbors[seed]){
      children.push(child);
      if(kind==='FEEDS'&&!seeds.has(child))frontier.add(child);
    }
    travel(seed,children,hold);
  }
  const definitions=['HAS_ARGUMENT','HAS_RETURN','HAS_TYPE'];
  for(const parent of frontier){
    const children=neighbors[parent].filter(([,kind])=>definitions.includes(kind)).map(([child])=>child);
    travel(parent,children,arrivals.get(parent)+150);
  }
  if(!seeds.size || arrivals.size!==active.size)
    throw new Error('검색 기록에서 확장 경로를 확인할 수 없습니다.');
  for(const [a,b] of links){
    if(traced.has(edgeKey(a,b)))continue;
    const begin=Math.max(hold,arrivals.get(a)+250,arrivals.get(b)+250);
    paths.push({a,b,start:begin,end:begin+400,travels:false});
    last=Math.max(last,begin+400);
  }
  return {seeds,arrivals,paths,duration:last+650};
}

class RunGraphView {
  constructor(id) {
    this.id = id;
    this.trace = new Map();
    this.active = new Set();
    this.resetCamera();
    this.panel = el('section','kg-panel');
    this.panel.setAttribute('aria-label','단계별 API 지식 그래프');
    this.heading = el('h4','','API 지식 그래프');
    this.follow = this.button('현재 단계로', () => { this.manual = null; this.update(this.run); });
    const header = el('div','kg-heading');
    header.append(this.heading, this.follow);
    this.steps = el('div','kg-steps');
    const stages=el('section','kg-stage-panel');
    const caption=el('div','kg-stage-caption');
    this.count=el('span');
    caption.append(el('strong','','단계 진행'),this.count);
    this.meter=el('div','kg-meter');
    this.meter.setAttribute('role','progressbar');
    this.meter.setAttribute('aria-label','성공한 코드 생성 단계');
    this.meter.setAttribute('aria-valuemin','0');
    this.meter.setAttribute('aria-valuemax',String(Object.keys(kgStages).length));
    this.fill=el('div','kg-meter-fill');this.meter.append(this.fill);
    const rail=el('div','kg-rail');
    rail.append(this.meter,this.steps);stages.append(caption,rail);
    this.buttons = new Map();
    for (const [index, name] of Object.keys(kgStages).entries()) {
      const b = this.button('', () => {
        this.manual=name;
        if(this.stage===name && this.wave)this.replay();
        this.update(this.run);
      });
      const status = el('small');
      b.append(el('span','kg-step-number',String(index+1)),el('span','kg-step-name',kgStages[name]),status);
      this.buttons.set(name, {b,status});
      this.steps.append(b);
    }
    this.canvas = el('canvas');
    this.canvas.setAttribute('aria-label','전체 KG. 밝은 노드는 선택한 단계에서 사용한 노드입니다.');
    this.context = this.canvas.getContext('2d');
    const area = el('div','kg-area');
    const nav = el('div','kg-nav');
    nav.append(this.button('−',()=>this.zoom(1/1.35),'축소'),this.button('＋',()=>this.zoom(1.35),'확대'),
               this.button('전체 보기',()=>{this.resetCamera();this.draw();}));
    this.note = el('p','kg-note');
    this.note.setAttribute('role','status');
    const replay=this.button('다시 재생',()=>this.replay(),'확장 애니메이션 다시 재생');
    nav.append(replay);this.replayButton=replay;
    area.append(this.canvas, nav, this.note);
    this.detail = el('output','kg-detail');
    const body=el('div','kg-body');
    body.append(area,stages);
    this.panel.append(header,body,this.detail);
    this.motion=matchMedia('(prefers-reduced-motion: reduce)');
    this.onMotionChange=()=>{
      this.replayButton.disabled=!this.wave;
      if(this.motion.matches)this.fillAnimation?.finish();
      this.draw();
    };
    this.motion.addEventListener('change',this.onMotionChange);
    this.visibility=new IntersectionObserver(([entry])=>{
      this.visible=entry.isIntersecting;
      if(this.visible && this.startTime===null)this.replay();
      else this.draw();
    });
    this.visibility.observe(this.canvas);
    this.bindCanvas();
    this.resize = new ResizeObserver(()=>this.draw());
    this.resize.observe(this.canvas);
  }

  button(text,action,label=text) {
    const b=el('button','',text);
    b.type='button';
    if(label)b.setAttribute('aria-label',label);
    b.onclick=action;
    return b;
  }

  destroy(){
    this.key=null;
    this.resize.disconnect();this.visibility.disconnect();
    this.motion.removeEventListener('change',this.onMotionChange);
    this.fillAnimation?.cancel();
    cancelAnimationFrame(this.frame);clearTimeout(this.timer);
  }

  update(run){
    this.run=run;
    const current=run.current_stage || run.stages[0].name;
    const stage=this.manual || current;
    const completed=run.stages.filter(s=>s.status==='passed').length;
    this.meter.setAttribute('aria-valuenow',String(completed));
    this.count.textContent=completed+' / '+run.stages.length;
    if(completed!==this.completed){
      const from=getComputedStyle(this.fill).transform;
      const to='scaleY('+completed/run.stages.length+')';
      this.fillAnimation?.cancel();
      this.fill.style.transform=to;
      if(this.completed!==undefined && !this.motion.matches){
        this.fillAnimation=this.fill.animate([{transform:from},{transform:to}],{duration:650,easing:'ease-out'});
      }
      this.completed=completed;
    }
    this.follow.hidden=!this.manual || !['queued','running'].includes(run.status);
    this.steps.setAttribute('aria-label','표시할 해석 단계');
    for(const s of run.stages){
      const {b,status}=this.buttons.get(s.name);
      const label=(kgStatus[s.status]||s.status)+(s.attempt>0?' · '+(s.attempt+1)+'회':'');
      if(status.textContent!==label)status.textContent=label;
      b.setAttribute('aria-pressed',String(s.name===stage));
      b.dataset.status=s.status;
    }
    const retrieval=run.settings.retrieval;
    const assets=retrieval.assets;
    const shared=retrieval.graph_scope==='all_stages';
    const version=shared?assets['api_graph.json']:modelConfig.codegen_retrieval.assets['api_graph.json'];
    const recorded=(stage==='postprocess' && assets['postprocess_api_graph.json']) || assets['api_graph.json'];
    const replay=version!==recorded;
    this.heading.textContent=replay?'API 지식 그래프 · 공통 KG로 재검색':'API 지식 그래프';
    const dir=(run.stages.findIndex(s=>s.name===stage)+1)+'_'+stage+'/';
    const files=new Set((run.artifacts||[]).map(a=>a.path));
    const ready=files.has(dir+'graph_ids.json') && files.has(dir+'retrieval.json');
    const state=run.stages.find(s=>s.name===stage).status;
    const key=[stage,version,ready,ready?'':state].join('/');
    if(this.key===key)return;
    this.key=key;this.stage=stage;
    this.displayStage(stage,version,dir,ready,state,key,replay);
  }

  async displayStage(stage,version,dir,ready,state,key,replay){
    cancelAnimationFrame(this.frame);clearTimeout(this.timer);
    this.active=new Set();this.selected='';this.hover='';this.wave=null;this.startTime=null;this.replayButton.disabled=true;
    if(version!==this.version){this.graph=null;this.resetCamera();}
    this.version=version;
    this.note.textContent='그래프 불러오는 중…';this.note.hidden=false;
    this.draw();
    try{
      if(!version)throw new Error('이 실행에 KG 버전 기록이 없습니다.');
      const base='/api/codegen/artifact/'+this.run.session_id+'/'+this.id+'/'+dir;
      const graph=await kgFetch(kgGraphs,'/api/codegen/graph/'+version);
      let ids={},queries=[];
      if(ready){
        if(replay){
          const url='/api/codegen/graph-replay/'+[this.run.session_id,this.id,stage,version].join('/');
          ({ids,queries}=await kgFetch(this.trace,url));
        }else{
          const [recordedIds,ranking]=await Promise.all([
            kgFetch(this.trace,base+'graph_ids.json'),kgFetch(this.trace,base+'retrieval.json')
          ]);
          ids=recordedIds;queries=ranking.queries;
        }
      }
      if(this.key!==key)return;
      this.graph=graph;
      this.active=new Set(Object.keys(ids));
      this.note.textContent=state==='pending'?'단계 시작 대기 중':state==='retrieving'?'KG 검색 중…':'이 단계의 검색 기록이 없습니다.';
      this.note.hidden=ready;
      if(ready){
        this.wave=expansionWave(graph,this.active,queries);
        this.replayButton.disabled=false;
        if(this.visible)this.startTime=performance.now();
      }
      this.draw();
    }catch(error){
      if(this.key!==key)return;
      this.key=null;
      this.note.textContent=error.message;this.note.hidden=false;
    }
  }

  replay(){
    this.startTime=this.visible?performance.now():null;
    this.draw();
  }

  resetCamera(){this.scale=1;this.dx=0;this.dy=0;}
  zoom(factor,x=0,y=0){
    const next=Math.min(10,Math.max(1,this.scale*factor));
    this.dx=x+(this.dx-x)*next/this.scale;
    this.dy=y+(this.dy-y)*next/this.scale;
    this.scale=next;
    if(next===1)this.resetCamera();
    this.draw();
  }

  bindCanvas(){
    const c=this.canvas;
    const location=e=>{const r=c.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top];};
    c.addEventListener('wheel',e=>{
      e.preventDefault();
      const [x,y]=location(e);
      this.zoom(e.deltaY<0?1.15:1/1.15,x-c.clientWidth/2,y-c.clientHeight/2);
    },{passive:false});
    c.onpointerdown=e=>{
      if(e.button!==0)return;
      this.drag={x:e.clientX,y:e.clientY,dx:this.dx,dy:this.dy,moved:false};
      c.setPointerCapture(e.pointerId);
    };
    c.onpointermove=e=>{
      if(this.drag){
        const x=e.clientX-this.drag.x,y=e.clientY-this.drag.y;
        if(Math.hypot(x,y)>3)this.drag.moved=true;
        if(this.drag.moved){this.dx=this.drag.dx+x;this.dy=this.drag.dy+y;this.hover='';this.draw();}
      }else{
        const hit=this.hit(...location(e));
        if(hit!==this.hover){this.hover=hit;this.draw();}
      }
    };
    c.onpointerup=e=>{
      if(this.drag && !this.drag.moved){
        this.selected=this.hit(...location(e));
      }
      this.drag=null;this.draw();
    };
    c.onpointercancel=()=>{this.drag=null;};
    c.onpointerleave=()=>{this.hover='';this.draw();};
  }

  hit(x,y){
    let id='',nearest=64;
    this.points?.forEach(([px,py],i)=>{
      const distance=(px-x)**2+(py-y)**2;
      if(distance<nearest){nearest=distance;id=this.graph.nodes[i][0];}
    });
    return id;
  }

  draw(){
    cancelAnimationFrame(this.frame);clearTimeout(this.timer);
    const c=this.canvas,ctx=this.context,w=c.clientWidth,h=c.clientHeight;
    if(!w||!h||!ctx)return;
    const dpr=Math.min(2,devicePixelRatio||1);
    if(c.width!==Math.round(w*dpr)||c.height!==Math.round(h*dpr)){
      c.width=Math.round(w*dpr);c.height=Math.round(h*dpr);
    }
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
    let detail='';
    if(!this.graph){this.points=[];this.backdropKey=null;this.detail.hidden=true;return;}
    const {nodes}=this.graph;
    // Cache the unlit topology so animation frames only repaint the small active neighborhood.
    const view=[this.version,w,h,dpr,this.scale,this.dx,this.dy].join('/');
    if(view!==this.backdropKey){
      this.backdropKey=view;
      const layer=this.backdrop=document.createElement('canvas');
      layer.width=c.width;layer.height=c.height;
      const bg=layer.getContext('2d');bg.scale(dpr,dpr);
      this.points=nodes.map(n=>[w/2+this.dx+(n[3]-.5)*(w-36)*this.scale,
        h/2+this.dy+(n[4]-.5)*(h-68)*this.scale]);
      bg.beginPath();
      for(const [a,b] of this.graph.edges){bg.moveTo(...this.points[a]);bg.lineTo(...this.points[b]);}
      bg.strokeStyle='rgba(146,169,193,.19)';bg.lineWidth=.7;bg.stroke();
      bg.beginPath();
      for(const [x,y] of this.points){bg.moveTo(x+1.3,y);bg.arc(x,y,1.3,0,Math.PI*2);}
      bg.fillStyle='#657e92';bg.fill();
    }
    ctx.drawImage(this.backdrop,0,0,w,h);
    const points=this.points;
    const now=performance.now();
    const time=this.startTime===null?0:now-this.startTime;
    const wave=this.wave;
    const reduced=this.motion.matches;
    const labels=[];
    for(const path of wave?.paths||[]){
      if(time<path.start || (reduced && time<path.end))continue;
      const fraction=Math.min(1,(time-path.start)/(path.end-path.start));
      const [sx,sy]=points[path.a],[ex,ey]=points[path.b];
      if(fraction===1 || !path.travels){
        ctx.beginPath();ctx.moveTo(sx,sy);ctx.lineTo(ex,ey);
        ctx.strokeStyle='rgba(68,208,183,.52)';ctx.lineWidth=1;
        ctx.stroke();
      }
      if(path.travels && !reduced && time<path.end+300){
        // Reveal only the traveled segment. Its leading edge reaches the node at path.end.
        const x=sx+(ex-sx)*fraction,y=sy+(ey-sy)*fraction;
        const light=1-Math.max(0,time-path.end)/300;
        const gradient=ctx.createLinearGradient(sx,sy,x,y);
        gradient.addColorStop(0,'#32c7a7');
        gradient.addColorStop(.7,'#65edc9');
        gradient.addColorStop(1,'#d6fff2');
        ctx.beginPath();ctx.moveTo(sx,sy);ctx.lineTo(x,y);
        ctx.strokeStyle=gradient;
        ctx.globalAlpha=.20*light;ctx.lineWidth=5;ctx.stroke();
        ctx.globalAlpha=light;ctx.lineWidth=1.8;ctx.stroke();
        ctx.beginPath();ctx.arc(x,y,2.2*light,0,2*Math.PI);
        ctx.fillStyle='#ccfff1';ctx.fill();ctx.globalAlpha=1;
      }
    }
    const focus=this.hover||this.selected;
    for(let i=0;i<nodes.length;i++){
      const [id,name,kind]=nodes[i],seed=wave?.seeds.has(i);
      const age=time-(wave?.arrivals.get(i)??Infinity);
      if(age<0 && id!==focus)continue;
      const [x,y]=points[i];
      const light=(reduced || age<0)?0:Math.max(0,1-age/(seed?730:600));
      const radius=age<0?1.3:(seed?4.7:2.95)+light*(seed?3:1.8);
      if(light>.01){
        const haloRadius=radius+(seed?16:9)*light;
        const halo=ctx.createRadialGradient(x,y,0,x,y,haloRadius);
        const rgb=seed?'255,196,77':'49,245,198';
        halo.addColorStop(0,'rgba('+rgb+',.75)');halo.addColorStop(1,'rgba('+rgb+',0)');
        ctx.fillStyle=halo;ctx.beginPath();ctx.arc(x,y,haloRadius,0,Math.PI*2);ctx.fill();
      }
      ctx.beginPath();ctx.arc(x,y,radius,0,Math.PI*2);
      ctx.fillStyle=age<0?'#637b90':seed?'#ffd074':'#49debf';ctx.fill();
      if(id===focus){
        detail=name+' · '+kind;
        ctx.beginPath();ctx.arc(x,y,radius+3,0,Math.PI*2);ctx.strokeStyle='white';ctx.lineWidth=1.5;ctx.stroke();
      }
      if(seed||id===focus)labels.push({x,y,name:name.split('::')[0].split('.').pop(),focus:id===focus});
    }
    if(this.detail.textContent!==detail)this.detail.textContent=detail;
    this.detail.hidden=!detail;
    // Keep direct-hit labels readable where neighborhoods overlap.
    ctx.font='11px system-ui';const boxes=[];
    for(const label of labels.sort((a,b)=>Number(b.focus)-Number(a.focus))){
      const width=ctx.measureText(label.name).width+10;
      const x=Math.min(w-width-3,Math.max(3,label.x+7)),y=label.y-15;
      if(label.x<0||label.x>w||y<0||y+16>h||boxes.some(b=>x<b.x+b.width && x+width>b.x && Math.abs(y-b.y)<16))continue;
      boxes.push({x,y,width});
      ctx.fillStyle='rgba(15,32,48,.92)';ctx.fillRect(x,y,width,16);
      ctx.fillStyle=label.focus?'#fff':'#ffe2a0';ctx.fillText(label.name,x+5,y+12);
    }
    if(wave && this.visible && this.panel.isConnected){
      if(reduced && time<wave.duration)this.timer=setTimeout(()=>this.draw(),160);
      if(!reduced && time<wave.duration)this.frame=requestAnimationFrame(()=>this.draw());
    }
  }
}
