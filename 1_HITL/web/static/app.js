const $=id=>document.getElementById(id);
const sharedStages=['classifier','functionspace','material','boundary','solver'];
const storageKey='mcpsim-selection';
const settingsKey='mcpsim-model-settings';
let modelConfig=null;
let session=null,mesh=null,busy=false,editorKey=null,viewer=null,previewMeshId=null,meshRevision=0,selectedRegions=[];
let codegenRun=null,codegenSession=null,codegenTimer=null,codegenPreview=null,codegenError='',codegenRevision=0;
const contourChoices=new Map();
function sharedSelection(){
  return {model:$('shared-model').value,reasoning:$('shared-reasoning').value};
}
function settings(){
  const {model,reasoning}=sharedSelection();
  const fixed=modelConfig.formulation_profile;
  const result={formulation_model:fixed.id,formulation_reasoning:fixed.reasoning};
  for(const stage of sharedStages){
    result[stage+'_model']=model;
    result[stage+'_reasoning']=reasoning;
  }
  return result;
}
function showSelection(model,reasoning){
  const profiles=modelConfig.model_profiles;
  const profile=profiles.find(p=>p.id===model)||profiles.find(p=>p.id===modelConfig.default_model);
  $('shared-model').value=profile.id;
  const input=$('shared-reasoning');
  const labels={none:'사용 안 함',minimal:'최소',low:'낮음',medium:'중간',high:'높음',xhigh:'매우 높음',
    enabled:profile.reasoning_max_tokens?'사용 · '+profile.reasoning_max_tokens+' 토큰':'사용'};
  input.replaceChildren(...profile.reasoning_options.map(mode=>new Option(labels[mode],mode)));
  input.value=profile.reasoning_options.includes(reasoning)?reasoning:profile.reasoning;
  $('active-model').textContent=profile.label;
}
function error(value){$('error').textContent=value?.message||'';$('error').hidden=!value;}
async function request(path,data){const r=await fetch(path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const value=await r.json();if(!r.ok){const e=new Error(value.error||`요청 실패 ${r.status}`);e.sessionId=value.session_id;throw e;}return value;}
function setBusy(value,label){busy=value;const canChat=!session||['selection_review','expert_review','function_space_review','material_review','boundary_parameter_review','boundary_value_review','solver_review'].includes(session.stage)&&!session.can_continue;for(const id of ['send','message'])$(id).disabled=value||!canChat;for(const id of ['formulation-editor','expert-approved'])if($(id))$(id).disabled=value||session.stage!=='expert_review';$('new-chat').disabled=value;$('upload-mesh').disabled=value||Boolean(session);$('mesh-file').disabled=value||Boolean(session);$('mesh-unit').disabled=value||Boolean(mesh);$('shared-model').disabled=value||!modelConfig;$('shared-reasoning').disabled=value||!modelConfig;document.querySelectorAll('[data-value-id],[data-dimensionless-id],[data-material-input],#solver-editor').forEach(input=>input.disabled=value);document.querySelectorAll('[data-unit-id]').forEach(input=>{const checkbox=input.parentElement.querySelector('[data-dimensionless-id]');input.disabled=value||!!checkbox?.checked;});$('pending').hidden=!value;if(label)$('pending-label').textContent=label;document.querySelectorAll('[data-action]').forEach(b=>b.disabled=value||b.dataset.available!=='true');$('use-boundary-region').disabled=value||!['boundary_parameter_review','boundary_value_review'].includes(session?.stage)||!selectedRegions.length;if($('use-material-region'))$('use-material-region').disabled=value||session?.stage!=='material_review'||!selectedRegions.some(r=>r.dim===3);}
function end(){const target={solver_review:'.solver-reply',boundary_value_review:'.boundary-value-reply',boundary_parameter_review:'.parameter-selection-reply',material_review:'.material-reply',function_space_review:'.functionspace-reply',expert_review:'.review-reply'}[session?.stage];const latest=target?Array.from(document.querySelectorAll(target)).at(-1):null;if(latest){latest.scrollIntoView({block:'start'});return;}$('conversation').scrollTop=$('conversation').scrollHeight;}

function button(label,available,action,cls=''){const b=el('button',cls,label);b.type='button';b.dataset.action='true';b.dataset.available=String(available);b.onclick=action;return b;}
function appendQuestion(target,response,available,valueLabels={},onChoose=null){target.append(replyText(response.question,'div','question'));const alternatives=response.options||[],recommended=response.question_type==='recommendation';if((response.question_type==='choice'||recommended)&&alternatives.length>=1){const options=el('div','options');for(const [index,option] of alternatives.entries()){const values=recommended?(option.values||[]).map(v=>(v.display_name||valueLabels[v.name]||v.name)+' = '+displayValue(v.value)+(v.unit?' '+v.unit:'')).join(' · '):'';const b=button('',available,()=>{if(onChoose){onChoose(index);return;}$('message').value=option.label+': '+option.description+(values?'\n'+values:'');$('chat-form').requestSubmit();},'secondary');b.append(replyText(option.label,'span',''));if(values)b.append(replyText(values,'div','recommendation-values'));b.append(replyText(option.description,'small',''));options.append(b);}target.append(options);if(recommended)target.append(el('p','muted',"추천값을 선택하거나 대화창에 다른 값을 입력하세요."));}else if(!response.question_type&&alternatives.length){const notes=el('div','question-notes');for(const item of alternatives){const row=el('p');row.append(replyText(item.label,'strong',''),': ',replyText(item.description,'span',''));notes.append(row);}target.append(notes);}}

function download(value,name){const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));const a=el('a');a.href=url;a.download=name+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function user(text){const n=el('section','message user');n.append(el('div','role',"나"),replyText(text,'div','bubble'));return n;}
function specView(spec){const n=el('details','spec-card'),p=spec.problem;n.append(el('summary','',"확정할 해석 사양 보기"));const summary=el('dl');for(const [label,value]of [["문제 유형",p.type],["미지수",p.unknowns.join(', ')],["선형성",p.linearity],["시간 의존성",p.time_dependence],["이력 의존성",String(p.history_dependence)],["차원",String(p.dimension)],["연성 방식",p.coupling.type]])summary.append(el('dt','',label),replyText(value,'dd',''));n.append(summary);
  const details=el('details','json');details.append(el('summary','',"해석 사양 JSON"),el('pre','',JSON.stringify(spec,null,2)));n.append(details);return n;}
function selectionExplanation(response){return response.explanation||"아래 해석 사양을 검토해 주세요.";}
function formulationView(value){const n=el('div','formulation');for(const [key,title]of [...(value.governing_equations?.length?[['governing_equations','지배방정식']]:[]),['weak_form',"약형"],['kinematics',"운동학"],['constitutive',"구성방정식"]]){const section=el('section','equation-section');section.append(el('h3','',title));const part=value[key];if(part===null)section.append(el('p','muted','해당 없음'));else if(key==='weak_form')for(const form of part){const row=el('div','weak-form');row.append(el('h4','',form.field));for(const k of form.type==='linear'?['bilinear_form','linear_form']:['residual','jacobian'])row.append(math(form[k]));section.append(row);}else for(const equation of part)section.append(math(equation));n.append(section);}
  for(const key of ['constitutive_parameters','boundary_parameters','source_parameters']){const section=el('section','parameter-section');section.append(el('h3','',{constitutive_parameters:'재료 매개변수',boundary_parameters:'경계 매개변수',source_parameters:'소스 매개변수'}[key]));if(!value[key].length)section.append(el('p','muted','없음'));for(const p of value[key]){const row=el('div','parameter-row');row.append(el('code','',p.name),math(p.symbol));if(key==='boundary_parameters')row.append(el('small','boundary-kind',p.kind?({neumann:"노이만",robin:"로빈"})[p.kind]:"미분류"));section.append(row);}n.append(section);}return n;}
function derivedChoices(options, available) {
  const box=el('fieldset','space-card');
  box.append(el('legend','','보고서에 포함할 파생물리량'));
  for(const field of options){
    const label=el('label','approval'), input=el('input');
    input.type='checkbox'; input.checked=true; input.value=field.name; input.disabled=!available;
    label.append(input,document.createTextNode(field.label)); box.append(label);
    for(const equation of Object.values(field.equations))box.append(replyText('\\('+equation+'\\)'));
  }
  return box;
}
function functionSpaceView(card){const n=el('div','space-card'),table=el('table','space-table'),head=el('tr');for(const title of ["필드","값의 형상","요소 계열","요소 차수"])head.append(el('th','',title));const thead=el('thead');thead.append(head);table.append(thead);const body=el('tbody');for(const field of card.unknowns){const row=el('tr');for(const value of [field.name,field.shape===null?"미정":JSON.stringify(field.shape),field.function_space.family??"미정",field.function_space.degree===null?"미정":String(field.function_space.degree)])row.append(el('td','',value));body.append(row);}table.append(body);n.append(table);const details=el('details','json');details.append(el('summary','',"함수공간 카드 JSON"),el('pre','',JSON.stringify(card.state_variables?.length?card:{unknowns:card.unknowns,coupling_type:card.coupling_type},null,2)));n.append(details);return n;}
function materialView(card,fieldStatus={},editable=false,turnIndex=-1){
  const n=el('div','space-card'),table=el('table','space-table material-table'),head=el('tr'),counts={};
  for(const title of ["매개변수","값","단위","재료 적용 영역","결정 상태"])head.append(el('th','',title));
  const thead=el('thead');thead.append(head);table.append(thead);const body=el('tbody');
  for(const parameter of card.constitutive_parameters){
    const binding=counts[parameter.name]||0;counts[parameter.name]=binding+1;
    const row=el('tr'),name=el('td','',parameter.name),symbol=session.formulation.constitutive_parameters.find(p=>p.name===parameter.name)?.symbol;
    if(symbol)name.append(math(symbol));
    const status=el('td','material-decision');
    for(const key of ['value','unit','regions']){const record=fieldStatus['constitutive_parameters.'+parameter.name+'.'+binding+'.'+key];status.append(el('div','',key+': '+(record?.status||(parameter[key]==null?'unresolved':'proposed'))));}
    row.append(name,el('td','',parameter.value==null?"미정":JSON.stringify(parameter.value)),replyText(parameter.unit==null?"미정":parameter.unit||"무차원",'td',''),el('td','',parameter.regions==null?"미정":parameter.regions.map(r=>r.name+' · 태그 '+r.tags.join(', ')).join('\n')),status);
    if(editable){
      const editor=el('details','material-editor');editor.append(el('summary','',"값과 단위 편집"));
      const value=el('input'),unit=el('input');value.dataset.materialInput='true';unit.dataset.materialInput='true';
      value.value=parameter.value==null?'':JSON.stringify(parameter.value);value.setAttribute('aria-label',parameter.name+' value');
      unit.value=parameter.unit??'';unit.setAttribute('aria-label',parameter.name+' unit');
      editor.append(el('label','',"숫자 또는 JSON 배열"),value,el('label','',"단위 (비워 두면 무차원)"),unit,button("값과 단위 적용",true,()=>{
        try{const parsed=JSON.parse(value.value);if(parsed===null||typeof parsed==='string'||typeof parsed==='boolean')throw new Error("숫자 또는 숫자로 구성된 JSON 배열을 입력하세요.");
          action('/api/selection/update-materials',{material_turn_index:turnIndex,input:{parameter:parameter.name,binding,value:parsed,unit:unit.value.trim()}},"입력한 물성값 적용 중…");
        }catch(e){error(e);}
      },'update-material-value'));status.append(editor);
    }
    body.append(row);
  }
  table.append(body);n.append(table);const details=el('details','json');details.append(el('summary','',"재료 물성 카드 JSON"),el('pre','',JSON.stringify(card,null,2)));n.append(details);return n;
}

function accept(value){if(codegenSession!==value.id){codegenRun=null;codegenPreview=null;codegenError='';}session=value;mesh=value.mesh;if(new URLSearchParams(location.search).has('new'))history.replaceState(null,'','/?session='+encodeURIComponent(value.id));localStorage.setItem(storageKey,value.id);render();syncCodegen(true);if(mesh&&previewMeshId!==mesh.id)loadMeshPreview();}


function displayValue(value){return Array.isArray(value)?'['+value.map(displayValue).join(', ')+']':typeof value==='number'?String(Number(value.toPrecision(7))):String(value);}


function parameterAssessmentView(assessment){
  const wrap=el('div','space-card');
  const useLabel=item=>item.requirement===null?"미정":({needed:"사용",not_needed:"미사용"})[item.requirement];
  const regionCell=item=>{
    const cell=el('td');
    for(const region of item.regions||[])cell.append(button(region.name,true,()=>selectRegions([region]),'secondary'),el('small','','dim '+region.dim+' · 태그 '+region.tags.join(', ')));
    if(!item.regions?.length)cell.textContent=item.requirement==='not_needed'?"해당 없음":"적용 영역 미정";
    return cell;
  };
  for(const [key,title]of [['boundary_parameters',"경계 매개변수"],['source_parameters',"체적 소스 매개변수"]]){
    wrap.append(el('h3','',title));
    if(!assessment[key]?.length){wrap.append(el('p','muted',"후보 없음"));continue;}
    const table=el('table','space-table'),thead=el('thead'),head=el('tr');
    for(const title of ["매개변수","사용 여부","적용 영역","근거"])head.append(el('th','',title));
    thead.append(head);table.append(thead);const body=el('tbody');
    for(const item of assessment[key]){
      const row=el('tr'),name=el('td','',item.name);
      const definition=session.formulation[key].find(p=>p.name===item.name);
      if(definition?.symbol)name.append(math(definition.symbol));
      if(key==='boundary_parameters')name.append(el('small','boundary-kind',definition?.kind?({neumann:"노이만",robin:"로빈"})[definition.kind]:"미분류"));
      row.append(name,el('td',item.requirement===null?'draft-pending':'',useLabel(item)),regionCell(item),replyText(item.reason,'td',''));body.append(row);
    }
    table.append(body);wrap.append(table);
  }
  wrap.append(el('h3','',"디리클레 경계조건"));
  if(assessment.dirichlet_conditions){
    const table=el('table','space-table'),thead=el('thead'),head=el('tr');
    for(const title of ["필드와 성분","사용 여부","적용 영역","근거"])head.append(el('th','',title));
    thead.append(head);table.append(thead);const body=el('tbody');
    for(const item of assessment.dirichlet_conditions){
      const components=item.components===null?"성분 미정":item.components.length?"성분 "+item.components.join(', '):"전체 필드";
      const row=el('tr');row.append(el('td','',item.field+' · '+components),el('td',item.requirement===null?'draft-pending':'',useLabel(item)),regionCell(item),replyText(item.reason,'td',''));body.append(row);
    }
    table.append(body);wrap.append(table);
  }else wrap.append(el('p','notice',"이전 검토 내용에 디리클레 조건을 포함해 다시 확인해 주세요."));
  const details=el('details','json');details.append(el('summary','',"조건 검토 결과 JSON"),el('pre','',JSON.stringify(assessment,null,2)));wrap.append(details);return wrap;
}
function renderParameterSelection(messages){
  if(!session)return;
  const turns=session.boundary_parameter_turns||[],stage=session.stage;
  if(session.material_card&&['complete','boundary_review','solver_review'].includes(stage)&&!session.can_continue){
    const section=el('section','notice');section.append(el('p','',"요청과 메시 태그를 바탕으로 필요한 조건과 적용 영역을 검토하세요."),button(turns.length?"필요한 조건 검토":"경계조건·소스항 검토 시작",true,()=>action('/api/selection/start-boundary-parameter-selection',{},"필요한 조건 확인 중…"),'start-boundary-parameter-selection'));messages.append(section);
  }
  for(const [index,turn]of turns.entries()){
    if(turn.message)messages.append(user(turn.message));
    const n=el('section','message assistant parameter-selection-reply'),r=turn.response;
    const available=stage==='boundary_parameter_review'&&!session.can_continue&&index===turns.length-1;
    const resolved=r.determination==='determined';
    n.append(el('div','role',turn.origin==='recommendation_choice'?"선택한 추천안":"조건 검토 · "+turn.served_model),replyText(r.explanation));
    n.append(el('p','condition-determination '+(resolved?'muted':'draft-pending'),resolved?"사양 작성 완료"+(available?" · 승인 대기":''):"사양 작성 중"));
    if(r.recommendations?.length){
      const proposals=el('section','parameter-recommendations');proposals.append(el('h3','',"추천 조건 조합"),el('p','muted',"제안된 조합을 선택하거나 원하는 조건을 입력하세요. 선택 후 내용을 검토하고 승인할 수 있습니다."));
      for(const [proposalIndex,proposal]of r.recommendations.entries()){
        const card=el('section','parameter-recommendation');card.append(replyText(proposal.label,'h4',''),replyText(proposal.description));
        const items=el('ul');
        for(const [key,label]of [['boundary_parameters',"경계"],['source_parameters',"체적 소스"]]){
          const needed=proposal.assessment[key].filter(p=>p.requirement==='needed');
          for(const item of needed)items.append(el('li','',item.name+' → '+(item.regions||[]).map(region=>region.name).join(', ')));
          if(!needed.length)items.append(el('li','',label+" 매개변수 미사용"));
        }
        for(const item of proposal.assessment.dirichlet_conditions||[])if(item.requirement==='needed')items.append(el('li','', "디리클레 조건 · "+item.field+' · '+(item.components?.length?"성분 "+item.components.join(', '):item.components===null?"성분 미정":"전체 필드")+' → '+(item.regions||[]).map(r=>r.name).join(', ')));
        if(proposal.assessment.dirichlet_conditions&&!proposal.assessment.dirichlet_conditions.some(item=>item.requirement==='needed'))items.append(el('li','',"디리클레 조건 미사용"));
        card.append(items);const details=el('details');details.append(el('summary','',"매개변수와 영역 상세"),parameterAssessmentView(proposal.assessment));card.append(details);
        card.append(button("이 조합 선택",available&&!!proposal.assessment.dirichlet_conditions,()=>action('/api/selection/choose-boundary-parameter-combination',{boundary_parameter_turn_index:index,recommendation_index:proposalIndex},"선택한 조합 적용 중…"),'choose-boundary-parameter-combination'));proposals.append(card);
      }
      n.append(proposals);
    }
    n.append(el('h3','',"현재 검토 결과"),parameterAssessmentView(r.assessment));
    if(r.question)n.append(replyText(r.question,'div','question'));
    if(!r.assessment.dirichlet_conditions||r.recommendations===undefined)n.append(button("추천 요청",available,()=>{$('message').value="필요한 경계조건, 소스항, 디리클레 조건을 검토해 적합한 조합을 한두 가지 제안해 주세요.";$('chat-form').requestSubmit();},'secondary request-boundary-recommendations'));
    n.append(button("조건 직접 지정",available,()=>{$('message').placeholder="미정인 조건의 사용 여부, 적용 영역 또는 필드 성분을 입력하세요.";$('message').focus();},'secondary custom-boundary-parameters'));
    n.append(button("조건 승인 후 값 입력",available&&resolved,()=>action('/api/selection/confirm-boundary-parameter-selection',{boundary_parameter_turn_index:index},"승인한 조건 저장 중…"),'confirm-boundary-parameter-selection'));messages.append(n);
  }
  if(session.boundary_parameter_assessment){const n=el('section','confirmed');n.append(el('h2','',session.boundary_parameter_assessment.dirichlet_conditions?"✓ 경계조건·소스항·디리클레 조건 승인 완료":"기존 설정의 디리클레 조건 검토 필요"),el('p','',"조건의 사용 여부와 적용 영역을 승인했습니다."),button("검토 결과 JSON 저장",true,()=>download(session.boundary_parameter_assessment,'boundary_source_parameter_assessment'),'secondary'));messages.append(n);}
}

function unitConversionNotes(notes=[]){const n=el('details','json');n.append(el('summary','',"메시 길이 단위 환산 ("+notes.length+"건)"));for(const note of notes)n.append(replyText((note.option_index!==undefined?"추천 "+(note.option_index+1)+' · ':'')+(note.name||((session?.boundary_value_requirements||[]).find(row=>row.id===note.id)?boundaryValueLabel(session.boundary_value_requirements.find(row=>row.id===note.id)):note.id))+': '+displayValue(note.source_value)+' '+note.source_unit+' = '+displayValue(note.value)+' '+note.unit,'p',''));return n;}
function authoringUnitNotice(){return el('p','muted',"메시 길이 단위 · "+(mesh?.summary.coordinate_unit||"미확정")+" / 온도 단위 · K");}
function boundaryValueLabel(row){return row.name||(row.field+' · '+(row.components.length?"성분 "+row.components.join(', '):"전체 필드"));}
function boundaryValuesView(draft,rows,editable,index){
  const wrap=el('div','space-card'),table=el('table','space-table boundary-values-table'),thead=el('thead'),head=el('tr');
  const markDirty=()=>{wrap.dataset.dirty='true';const confirm=wrap.closest('.boundary-value-reply')?.querySelector('.confirm-boundary-values');if(confirm){confirm.dataset.available='false';confirm.disabled=true;}};
  for(const title of ["조건과 물리량","적용 영역","값","단위"])head.append(el('th','',title));thead.append(head);table.append(thead);
  const body=el('tbody'),inputs=[];
  for(const row of rows){
    const item=draft.find(v=>v.id===row.id)||{value:null,unit:null},tr=el('tr'),name=el('td','',boundaryValueLabel(row)),region=el('td');
    name.append(el('small','',({boundary_parameters:"경계 매개변수",source_parameters:"체적 소스",dirichlet_conditions:"디리클레"})[row.scope]));
    if(row.kind)name.append(el('small','boundary-kind',({neumann:"노이만",robin:"로빈"})[row.kind]));
    region.append(button(row.region.name,true,()=>selectRegions([row.region]),'secondary'),el('small','','tag '+row.region.tags.join(', ')));
    const valueCell=el('td'),unitCell=el('td');
    if(editable){
      const value=el('input'),unit=el('input'),dimensionless=el('input'),label=el('label','dimensionless');
      value.type='text';value.value=item.value===null?'':JSON.stringify(item.value);value.placeholder=row.shape?.length?"JSON 배열":"숫자 또는 JSON 배열";value.dataset.valueId=row.id;value.setAttribute('aria-label',boundaryValueLabel(row)+' '+row.region.name+" value");
      unit.type='text';unit.value=item.unit||'';unit.placeholder="단위";unit.dataset.unitId=row.id;unit.setAttribute('aria-label',boundaryValueLabel(row)+' '+row.region.name+" unit");
      dimensionless.type='checkbox';dimensionless.checked=item.unit==='';dimensionless.dataset.dimensionlessId=row.id;unit.disabled=dimensionless.checked;
      value.oninput=markDirty;unit.oninput=markDirty;dimensionless.onchange=()=>{unit.disabled=dimensionless.checked;if(dimensionless.checked)unit.value='';markDirty();};label.append(dimensionless,document.createTextNode("무차원"));
      valueCell.append(value);unitCell.append(unit,label);inputs.push({id:row.id,value,unit,dimensionless});
    }else{valueCell.textContent=item.value===null?"미정":JSON.stringify(item.value);unitCell.append(replyText(item.unit===null?"미정":item.unit||"무차원",'span',''));}
    tr.append(name,region,valueCell,unitCell);body.append(tr);
  }
  table.append(body);wrap.append(table);
  if(!rows.length)wrap.append(el('p','muted',"입력할 값 없음"));
  if(editable)wrap.append(button("입력값 적용",true,()=>{try{
    const values=inputs.map(item=>{let value=null;const text=item.value.value.trim();if(text){try{value=JSON.parse(text);}catch{throw new Error("숫자 또는 JSON 배열로 값을 입력하세요.");}if(value===null||typeof value==='boolean'||typeof value==='string')throw new Error("숫자 또는 JSON 배열로 값을 입력하세요.");}
      return {id:item.id,value,unit:item.dimensionless.checked?'':item.unit.value.trim()||null};});
    action('/api/selection/update-boundary-values',{boundary_value_turn_index:index,draft:values},"입력한 값과 단위 적용 중…");
  }catch(e){error(e);}},'update-boundary-values'));
  if(editable)wrap.append(el('p','muted',"표를 수정한 후 ‘입력값 적용’을 누르고 내용을 검토해 확정하세요."));
  return wrap;
}
function renderBoundaryValues(messages){
  if(!session)return;const turns=session.boundary_value_turns||[],rows=session.boundary_value_requirements||[];
  if(['complete','solver_review'].includes(session.stage)&&session.boundary_parameter_assessment?.dirichlet_conditions){
    messages.append(button(session.boundary_value_card?"값과 단위 다시 검토":"값과 단위 입력 시작",true,()=>action('/api/selection/start-boundary-values',{},"확정된 조건에 필요한 값과 단위 확인 중…"),'start-boundary-values'));
  }
  for(const [index,turn]of turns.entries()){
    if(turn.message)messages.append(user(turn.message));const n=el('section','message assistant boundary-value-reply'),r=turn.response;
    const available=session.stage==='boundary_value_review'&&!session.can_continue&&index===turns.length-1;
    const complete=!r.question&&r.draft.every(v=>v.value!==null&&v.unit!==null);
    n.append(el('div','role',turn.origin==='value_input'?"값과 단위 입력":"경계조건·소스항·디리클레 값 · "+(turn.served_model||"검토")),replyText(r.explanation),authoringUnitNotice());
    if(r.question)appendQuestion(n,r.question,available,Object.fromEntries(rows.map(row=>[row.id,boundaryValueLabel(row)+' ('+row.region.name+')'])));
    n.append(boundaryValuesView(r.draft,rows,available,index));
    if(turn.unit_normalizations?.length)n.append(unitConversionNotes(turn.unit_normalizations));
    n.append(button("값과 단위 확정",available&&complete,()=>action('/api/selection/confirm-boundary-values',{boundary_value_turn_index:index},"확인한 값과 단위 저장 중…"),'confirm-boundary-values'));
    if(available)n.append(button("조건과 영역 다시 검토",true,()=>action('/api/selection/start-boundary-parameter-selection',{},"디리클레 조건을 포함해 다시 검토하는 중…"),'secondary review-boundary-requirements'));
    messages.append(n);
  }
  if(session.boundary_value_card){const n=el('section','confirmed');n.append(el('h2','',"✓ 경계조건·소스항·디리클레 값 확정"),button("조건과 값 카드 JSON 저장",true,()=>download(session.boundary_value_card,'boundary_source_dirichlet_card'),'secondary'));const details=el('details','json');details.append(el('summary','',"확정한 카드 JSON"),el('pre','',JSON.stringify(session.boundary_value_card,null,2)));n.append(details);messages.append(n);}
}


function solverView(card){
  const wrap=el('div','solver-card'),solver=card.solver;
  function part(title,item){const section=el('section');section.append(el('h3','',title));const list=el('dl');for(const [key,value]of Object.entries(item)){if(key==='linear_solver')continue;if(key==='options'){if(value.length)list.append(el('dt','',"추가 PETSc 옵션"),el('dd','',value.map(o=>o.name+' = '+o.value).join('\n')));continue;}list.append(el('dt','',key),el('dd','',value===null?"기본값 / 없음":String(value)));}section.append(list);wrap.append(section);}
  if(solver.linear)part("선형 솔버",solver.linear);
  if(solver.nonlinear){part("비선형 솔버",solver.nonlinear);part("내부 선형 솔버",solver.nonlinear.linear_solver);}
  return wrap;
}
function solverEnvironmentView(value){
  const wrap=el('details','solver-environment');wrap.append(el('summary','',"실행 환경 지원 정보 · PETSc "+value.petsc_version));
  wrap.append(el('p','muted','DOLFINx '+value.dolfinx_version+' · '+value.scalar_type+" · 점검에 사용한 MPI 프로세스 "+value.probe_mpi_size+" 개 · 실제 해석 MPI 프로세스 수 "+(value.execution_mpi_size??"미지정")));
  wrap.append(el('p','notice',"솔버 객체의 생성·초기화·해제와 작은 직렬 CPU 행렬의 분해를 확인했습니다. 실제 문제 행렬과 병렬 실행에 대한 적합성은 코드 실행 단계에서 확인합니다."));
  for(const [key,title]of [['ksp_types','KSP'],['pc_types','PC'],['snes_types','SNES'],['line_search_types',"선 탐색"],['factor_solvers',"행렬 분해 패키지"],['external_packages',"확인된 외부 패키지"]]){const row=el('p');row.append(el('strong','',title+' ('+(value[key]||[]).length+'): '),document.createTextNode((value[key]||[]).join(', ')||"없음"));wrap.append(row);}
  if(value.factor_support){const detail=el('details','json');detail.append(el('summary','',"분해 방법·행렬 형식별 검증 결과"),el('pre','',JSON.stringify(value.factor_support,null,2)));wrap.append(detail);}
  return wrap;
}
function renderSolver(messages){
  if(!session)return;
  const turns=session.solver_turns||[];
  if(session.solver_environment?.petsc_version)messages.append(solverEnvironmentView(session.solver_environment));
  for(const [index,turn]of turns.entries()){
    if(turn.message)messages.append(user(turn.message));
    const n=el('section','message assistant solver-reply'),r=turn.response;
    const available=session.stage==='solver_review'&&!session.can_continue&&index===turns.length-1;
    const payload={solver_turn_index:index};
    n.append(el('div','role',"솔버 설정 · "+(turn.served_model||"검토")));
    if(r.explanation)n.append(replyText(r.explanation));
    for(const [j,item]of (r.recommendations||[]).entries()){
      const proposal=el('section','solver-recommendation');proposal.append(replyText(item.label,'h3',''),replyText(item.description),solverView(item.card),button("이 솔버 구성 선택",available,()=>action('/api/selection/choose-solver',{...payload,recommendation_index:j},"선택한 솔버 구성 적용 중…"),'choose-solver'));n.append(proposal);
    }
    if(r.proposed_card){
      n.append(solverView(r.proposed_card));
      if(available){
        const details=el('details','json');details.append(el('summary','',"솔버 카드 JSON 직접 편집"));
        const editor=el('textarea','solver-editor');editor.id='solver-editor';editor.setAttribute('aria-label',"솔버 카드 JSON");editor.rows=18;editor.spellcheck=false;editor.value=JSON.stringify(r.proposed_card,null,2);const original=editor.value;
        const confirm=button("솔버 설정 확정",true,()=>action('/api/selection/confirm-solver',payload,"검토한 솔버 설정 확정 중…"),'confirm-solver');
        editor.oninput=()=>{confirm.dataset.available=String(editor.value===original);confirm.disabled=busy||editor.value!==original;};
        const apply=button("수정한 솔버 JSON 적용",true,()=>{try{action('/api/selection/update-solver',{...payload,card:JSON.parse(editor.value)},"솔버 설정 확인 중…");}catch(e){error(new Error("솔버 JSON 형식을 확인하세요."));}},'update-solver');
        details.append(editor,apply,el('p','muted',"수정 내용을 적용한 뒤 확정하세요."));n.append(details,confirm);
      }
    }else if(r.question)appendQuestion(n,r,available);
    if(available)n.append(button("실행 환경 재확인 및 솔버 추천",true,()=>action('/api/selection/refresh-solver',payload,"설치 환경 확인 후 솔버 추천 중…"),'secondary refresh-solver'));
    messages.append(n);
  }
  if(session.solver_card){const n=el('section','confirmed');n.append(el('h2','',"✓ 솔버 설정 확정"),solverView(session.solver_card),button("솔버 카드 JSON 저장",true,()=>download(session.solver_card,'solver_card'),'secondary'));messages.append(n);}
  if(session.stage==='complete'&&session.boundary_value_card&&!session.can_continue)messages.append(button(session.solver_card?"솔버 설정 다시 검토":"솔버 설정 시작",true,()=>action('/api/selection/start-solver',{},"실행 환경과 확정한 카드에 맞는 솔버 추천 중…"),'start-solver'));
}

async function syncCodegen(force=false){
  if(!session||codegenSession===session.id&&!force)return;
  clearTimeout(codegenTimer);const id=session.id,revision=++codegenRevision;codegenSession=id;codegenPreview=null;codegenError='';
  try{const result=await request('/api/codegen/latest/'+id);if(session?.id!==id||revision!==codegenRevision)return;codegenRun=result.run;paintCodegen();scheduleCodegen();}
  catch(e){if(session?.id===id&&revision===codegenRevision){codegenError=e.message;paintCodegen();}}
}
function scheduleCodegen(){clearTimeout(codegenTimer);if(codegenRun&&(['queued','running'].includes(codegenRun.status)||codegenRun.contour_task?.status==='running'))codegenTimer=setTimeout(pollCodegen,2000);}
async function pollCodegen(){
  const run=codegenRun;if(!run||run.session_id!==session?.id)return;
  try{const result=await request('/api/codegen/run/'+run.session_id+'/'+run.id);if(session?.id!==run.session_id||codegenRun?.id!==run.id)return;codegenRun=result.run;codegenError='';paintCodegen();scheduleCodegen();}
  catch(e){codegenError=e.message;paintCodegen();}
}
async function codegenAction(action){
  if(busy||!session)return;setBusy(true,action==='preview'?"승인한 사양을 단계별 카드로 나누는 중…":"코드 생성과 해석 실행 준비 중…");
  codegenError='';
  try{const result=await request('/api/codegen/'+action,{session_id:session.id,run_id:codegenRun?.id,
    ...sharedSelection()});
    if(action==='preview')codegenPreview=result;else{codegenRun=result.run;codegenPreview=null;scheduleCodegen();}
  }catch(e){codegenError=e.message;}
  finally{setBusy(false);paintCodegen();$('codegen-section')?.scrollIntoView({block:'start'});}
}
function paintCodegen(){
  const existing=$('codegen-section');
  if(existing){
    const summary=node=>node.querySelector('summary')?.textContent;
    const open=new Set(Array.from(existing.querySelectorAll('details[open]'),summary));
    const wrap=el('div');
    renderCodegen(wrap);
    for(const node of wrap.querySelectorAll('details'))if(open.has(summary(node)))node.open=true;
    existing.replaceWith(...wrap.childNodes);
    setBusy(busy);
  }else if(session?.solver_card||codegenRun){
    renderCodegen($('messages'));
    setBusy(busy);
  }
}
function renderContours(section,run){
  if(!run.contours&&!run.can_render_contours&&!run.contour_task)return;
  const wrap=el('section','contour-panel');wrap.append(el('h3','',"해석 결과 등치도"));
  const task=run.contour_task,manifest=run.contours,working=task?.status==='running'||manifest?.status==='rendering';
  if(manifest?.source==='saved_code_replay')wrap.append(el('p','muted',"저장된 해석 코드를 다시 실행해 만든 등치도입니다."));
  if(working)wrap.append(el('p','muted',"필드 결과와 등치도 PNG 생성 중…"));
  if(task?.error)wrap.append(el('p','codegen-error',task.error));
  if(manifest?.error)wrap.append(el('p','codegen-error',manifest.error));
  if(manifest?.downloads?.length){
    const files=el('details','contour-files');
    files.append(el('summary','',"해석 결과 파일 받기"));
    for(const path of manifest.downloads){
      const link=el('a','contour-download',path);
      link.href='/api/codegen/artifact/'+run.session_id+'/'+run.id+'/results/'+path.split('/').map(encodeURIComponent).join('/');
      link.download=path.split('/').pop();
      const row=el('p','');row.append(link);files.append(row);
    }
    wrap.append(files);
  }
  const fields=(manifest?.fields||[]).filter(f=>f.images?.length);
  for(const field of manifest?.fields||[])if(field.error)wrap.append(el('p','codegen-error',field.name+': '+field.error));
  if(fields.length){
    const chosen=contourChoices.get(run.id)||{field:fields[0].name,mode:fields[0].shape.length?'magnitude':'value'};
    const tools=el('div','contour-tools'),fieldSelect=el('select'),modeSelect=el('select');fieldSelect.id='contour-field';modeSelect.id='contour-mode';fieldSelect.setAttribute('aria-label',"표시할 필드");modeSelect.setAttribute('aria-label',"표시할 값 또는 성분");
    for(const field of fields){const option=el('option','',field.name);option.value=field.name;fieldSelect.append(option);}fieldSelect.value=fields.some(f=>f.name===chosen.field)?chosen.field:fields[0].name;
    const image=el('img','contour-image'),save=el('a','contour-download',"PNG 저장");save.setAttribute('download','');
    const view=new ContourView(image);
    function update(){const field=fields.find(f=>f.name===fieldSelect.value),previous=modeSelect.value||chosen.mode;modeSelect.replaceChildren();for(const item of field.images){const label=item.mode==='magnitude'?"크기":item.mode==='value'?"값":"성분 "+item.mode.replace('component_','');const option=el('option','',label);option.value=item.mode;modeSelect.append(option);}modeSelect.value=field.images.some(i=>i.mode===previous)?previous:field.images[0].mode;show();}
    function show(){const field=fields.find(f=>f.name===fieldSelect.value),item=field.images.find(i=>i.mode===modeSelect.value);contourChoices.set(run.id,{field:field.name,mode:item.mode});const path=item.path.split('/').map(encodeURIComponent).join('/');image.src='/api/codegen/image/'+run.session_id+'/'+run.id+'/'+path;image.alt=field.name+' '+item.label+" 등치도";view.update(run.session_id+'/'+run.id,item,field.name+' · '+modeSelect.selectedOptions[0].textContent,field.unit,'ko');save.href='/api/codegen/artifact/'+run.session_id+'/'+run.id+'/'+path;}
    fieldSelect.onchange=update;modeSelect.onchange=show;tools.append(fieldSelect,modeSelect,save);wrap.append(tools,view.element);update();
  }
  if(run.can_render_contours&&!working){
    const saved=(manifest?.fields||[]).some(f=>f.files?.length);
    wrap.append(button(fields.length?"등치도 다시 생성":"등치도 생성",true,()=>codegenAction('contours'),'secondary generate-contours'));
    if(!saved)wrap.append(el('p','muted',"저장한 해석 코드를 다시 실행해 필드값을 저장하고 등치도를 생성합니다."));
  }
  section.append(wrap);
}
function renderCodegen(messages){
  if(!session||!session.solver_card&&!codegenRun&&!codegenError)return;
  const section=el('section','codegen-section');section.id='codegen-section';section.append(el('h2','',"지식 그래프 기반 코드 생성·해석"));
  const active=codegenRun&&(['queued','running'].includes(codegenRun.status)||codegenRun.contour_task?.status==='running'),ready=session.stage==='complete'&&!!session.solver_card&&!session.can_continue;
  section.append(button("단계별 카드 미리보기",ready&&!active,()=>codegenAction('preview'),'secondary preview-codegen'),button("코드 생성·해석 실행",ready&&!active,()=>codegenAction('start'),'start-codegen'));
  if(codegenError)section.append(el('p','codegen-error',codegenError));
  if(codegenPreview){const details=el('details','codegen-preview');details.open=true;details.append(el('summary','',"전달할 단계별 JSON 카드"));for(const [stage,card]of Object.entries({...codegenPreview.cards,...(session.derived_fields?{'보고서 파생물리량':session.derived_fields}:{})})){const part=el('details','json');part.append(el('summary','',stage),el('pre','',JSON.stringify(card,null,2)));details.append(part);}details.append(button("전체 카드 JSON 저장",true,()=>download({...codegenPreview.cards,derived_fields:session.derived_fields||[]},'simulation_cards'),'secondary'));section.append(details);}
  if(codegenRun){
    const run=codegenRun,labels={queued:"대기 중",running:"실행 중",succeeded:"코드 생성 및 해석 완료",failed:"실행 실패",cancelled:"취소됨",interrupted:"상태 확인 중단"};
    section.append(el('h3','codegen-status',labels[run.status]||run.status),el('p','',run.message));
    if(run.stale)section.append(el('p','notice',"이 실행은 이전에 승인한 사양을 사용했습니다. 아래 결과는 실행을 시작한 시점의 사양에 해당합니다."));
    section.append(runGraphView(run));
    if(['queued','running'].includes(run.status))section.append(button("실행 중지",true,()=>codegenAction('cancel'),'secondary cancel-codegen'));
    section.append(button("상태 새로고침",true,()=>syncCodegen(true),'secondary refresh-codegen'));
    if(run.error){const details=el('details','json');details.open=true;details.append(el('summary','',"오류 로그"),el('pre','',run.error));section.append(details);}
    if(run.status==='succeeded'){
      const report=el('a','report-link','해석 보고서 보기');
      report.href='/report?'+new URLSearchParams({session:run.session_id,run:run.id});
      section.append(report);
    }
    renderContours(section,run);
  }
  messages.append(section);
}

async function recover(e){if(e.sessionId||session?.id)try{accept(await request('/api/selection/session/'+(e.sessionId||session.id)));}catch{}error(e);}
async function action(path,payload={},label="답변 준비 중…"){if(busy)return;error(null);setBusy(true,label);try{accept(await request(path,{session_id:session.id,settings:settings(),material_selection:selectedRegions.filter(r=>r.dim===3),boundary_selection:selectedRegions,...payload}));}catch(e){await recover(e);}finally{setBusy(false);end();}}
function renderAuthoringStatus(){
  const target=$('authoring-status'),state=session?.authoring_status;
  target.hidden=!state;if(!state)return;
  const stages={selection:"물리 모델",formulation:"정식화",function_space:"함수공간",material:"재료 물성",boundary_parameters:"조건과 영역",boundary_values:"값과 단위",solver:"솔버 설정"};
  const labels={needs_input:"추가 정보 필요",ready_for_review:"사양 검토 대기",approved:"승인됨",processing:"처리 중"};
  target.dataset.state=state.status;
  target.textContent=(stages[state.stage]||"해석 사양")+' · '+(session.can_continue?"재시도 필요":labels[state.status]||"확인 중");
}
function render(){const messages=$('messages');
  renderAuthoringStatus();
  const currentEditor=$('formulation-editor');let edited=currentEditor?.value;
  const approval=$('expert-approved')?.checked||false;
  messages.replaceChildren();$('welcome').hidden=Boolean(session?.turns.length||session?.library_review_source);
  if(mesh)$('mesh-info').textContent=`${mesh.summary.filename} · 차원 ${mesh.summary.dimension} · ${mesh.summary.cells.toLocaleString()} 개 체적 요소`;
  for(const [index,turn]of(session?.turns||[]).entries()){
    messages.append(user(turn.message));const n=el('section','message assistant');n.append(el('div','role',"해석 사양 · "+turn.served_model));const r=turn.response;const available=session.stage==='selection_review'&&!session.can_continue&&index===session.turns.length-1;
    if(r.kind==='question'){appendQuestion(n,r,available,{},r.fixed_target?choice_index=>action('/api/selection/choose',{turn_index:index,choice_index},"선택 항목 적용 중…"):null);}
    else{n.append(replyText(selectionExplanation(r)));if(turn.library_match)n.append(el('p','library-match',"등록된 정식화 · "+turn.library_match));if(r.kind==='registration_request')n.append(replyText("새 모델 등록 요청 · "+r.reason,'div','notice'));n.append(specView(r.spec));n.append(button(r.kind==='registration_request'?"이 사양으로 신규 등록 요청":"해석 사양 확정",available,()=>action('/api/selection/confirm',{turn_index:index},"라이브러리 검색 및 필요한 정식화 초안 작성 중…"),'confirm-selection'));}
    messages.append(n);
  }
  if(session?.confirmed_selection){const n=el('section','confirmed');n.append(el('h2','',"✓ 해석 사양 확정"));n.append(button("사양 JSON 저장",true,()=>download(session.confirmed_selection,'problem_selection'),'secondary'));messages.append(n);}
  if(session?.can_continue){messages.append(button("실패한 단계 다시 시도",true,()=>action('/api/selection/continue',{},"저장된 단계 다시 실행 중…")));}
  if(session?.lookup){const notice=session.lookup.status==='ready'?"일치하는 정식화를 라이브러리에서 불러왔습니다.":"사양과 일치하는 정식화가 없어 새 초안을 작성해야 합니다.";messages.append(el('p','notice',notice));}
  const reviewTurns=session?.review_turns||[];
  if(reviewTurns.length&&session.generation?.formulation){const initial=el('details','review-version');initial.append(el('summary','',"최초 정식화 초안 보기"),formulationView(session.generation.formulation));messages.append(initial);}
  for(const turn of reviewTurns){messages.append(user(turn.message));const reply=el('section','message assistant review-reply');reply.append(el('div','role',"정식화 검토 · "+turn.served_model),replyText(turn.explanation));if(turn.formulation!==null){const version=el('details','review-version');version.append(el('summary','',"이번 답변에서 수정한 정식화 보기"),formulationView(turn.formulation));reply.append(version);}messages.append(reply);}
  if(session?.stage==='revise_formulation'&&session.review_message)messages.append(user(session.review_message));
  if(['expert_review','revise_formulation'].includes(session?.stage)){
    const current=session.stage==='revise_formulation'?session.review_input:session.formulation;
    const latest=reviewTurns.at(-1)||session.generation;
    const n=el('section','expert');n.append(el('h2','',(session.library_review_source||latest?.served_model||"정식화")+" · 전문가 검토"));n.append(el('p','muted',"대화에서 오류를 지적하거나 질문하세요. 아래 JSON을 직접 편집할 수도 있습니다. 승인한 내용이 라이브러리에 저장됩니다."));
    const key=session.id+':'+JSON.stringify(session.generation)+':'+reviewTurns.length;const changed=editorKey!==key;if(changed){editorKey=key;edited=JSON.stringify(current,null,2);}
    const editor=el('textarea');editor.id='formulation-editor';editor.value=edited||JSON.stringify(current,null,2);editor.spellcheck=false;editor.rows=15;n.append(editor);
    const preview=el('div');preview.id='formulation-preview';preview.append(formulationView(current));
    n.append(button("수정한 JSON 미리보기",true,()=>{try{preview.replaceChildren(formulationView(JSON.parse(editor.value)));error(null);}catch(e){error(new Error("수정한 JSON의 형식과 항목을 확인하세요."));}},'secondary'));
    const label=el('label','approval');const checkbox=el('input');checkbox.type='checkbox';checkbox.id='expert-approved';checkbox.checked=!changed&&approval;label.append(checkbox,document.createTextNode("방정식과 매개변수를 검토했습니다."));n.append(label);
    n.append(button("정식화 승인 및 라이브러리에 저장",session.stage==='expert_review'&&!session.can_continue,()=>{try{if(!checkbox.checked)throw new Error("전문가 검토 확인란에 체크하세요.");action('/api/selection/approve',{expert_approved:true,formulation:JSON.parse(editor.value),review_turn_index:reviewTurns.length},"승인한 정식화 저장 중…");}catch(e){error(e);}},'approve-formulation'));n.append(preview);messages.append(n);
  }
  if(session?.formulation&&!['selection_review','generate_formulation','expert_review','revise_formulation'].includes(session.stage)){
    const n=el('section','confirmed');n.append(el('h2','',"✓ 정식화 확정"));
    const files=session.saved_files||session.lookup;n.append(el('p','muted',files.file||files.formulation_file));n.append(button("사양 및 정식화 JSON 저장",true,()=>download({...session.confirmed_selection,formulation:session.formulation},'formulation'),'secondary'));const details=el('details','review-version');details.append(el('summary','',"확정한 정식화 보기"),formulationView(session.formulation));n.append(details);if(session.stage==='complete'&&!session.functionspace_card&&!session.library_review_source)n.append(button("함수공간 설정 시작",true,()=>action('/api/selection/start-functionspace',{},"확정한 정식화에 맞는 함수공간 제안 중…"),'start-functionspace'));messages.append(n);
  }
  const spaceTurns=session?.functionspace_turns||[];
  for(const [index,turn]of spaceTurns.entries()){if(turn.message)messages.append(user(turn.message));const n=el('section','message assistant functionspace-reply');n.append(el('div','role',"함수공간 · "+turn.served_model));const r=turn.response,available=session.stage==='function_space_review'&&!session.can_continue&&index===spaceTurns.length-1;if(r.proposed_card){n.append(replyText(r.explanation),functionSpaceView(r.proposed_card));const options=derivedChoices(r.derived_choices||[],available);if(r.derived_choices?.length)n.append(options);n.append(button("함수공간·출력 승인",available,()=>action('/api/selection/confirm-functionspace',{functionspace_turn_index:index,derived_fields:Array.from(options.querySelectorAll('input:checked'),i=>i.value)},"검토한 함수공간 사양 저장 중…"),'confirm-functionspace'));}else{if(r.draft_card)n.append(replyText(r.explanation),functionSpaceView(r.draft_card));if(r.requires_formulation_review)n.append(el('p','notice',"이 함수공간을 승인하기 전에 정식화를 다시 검토하세요."));appendQuestion(n,r,available);}messages.append(n);}
  if(session?.functionspace_card){const n=el('section','confirmed');n.append(el('h2','',"✓ 함수공간 사양 확정"),button("함수공간 카드 JSON 저장",true,()=>download(session.functionspace_card,'functionspace_card'),'secondary'),functionSpaceView(session.functionspace_card));if(session.derived_fields?.length)n.append(el('p','','보고서 파생장 · '+session.derived_fields.map(f=>f.label).join(', ')));if(session.stage==='complete'&&!session.material_card)n.append(button("재료 물성 설정 시작",true,()=>action('/api/selection/start-materials',{},"정식화에 필요한 물성값과 체적 영역 확인 중…"),'start-materials'));messages.append(n);}
  const materialTurns=session?.material_turns||[];
  for(const [index,turn]of materialTurns.entries()){if(turn.message)messages.append(user(turn.message));const n=el('section','message assistant material-reply');n.append(el('div','role',"재료 물성 · "+turn.served_model),authoringUnitNotice());const r=turn.response,available=session.stage==='material_review'&&!session.can_continue&&index===materialTurns.length-1;if(r.proposed_card){n.append(replyText(r.explanation),materialView(r.proposed_card,turn.field_status,available,index),button("재료 물성 승인",available,()=>action('/api/selection/confirm-materials',{material_turn_index:index},"검토한 값·단위·체적 영역 저장 중…"),'confirm-materials'));}else{if(r.draft_card)n.append(materialView(r.draft_card,turn.field_status,available,index));appendQuestion(n,r,available,{},r.ambiguity_index!==undefined?option_index=>action('/api/selection/choose-material',{material_turn_index:index,option_index},"선택한 재료 후보 적용 중…"):null);}if(turn.unit_normalizations?.length)n.append(unitConversionNotes(turn.unit_normalizations));messages.append(n);}
  if(session?.material_card){const n=el('section','confirmed');n.append(el('h2','',"✓ 재료 물성 승인 완료"),button("재료 카드 JSON 내려받기",true,()=>download(session.material_card,'material_card'),'secondary'),materialView(session.material_card,session.field_status?.material));messages.append(n);}
  renderParameterSelection(messages);renderBoundaryValues(messages);renderSolver(messages);renderCodegen(messages);
  const stage=session?.stage;
  if(viewer)viewer.pickDimension=['material_parameters','material_review'].includes(stage)?3:2;
  $('status').textContent=!session?"요청 대기":({solver_review:"솔버 검토",solver_parameters:"실행 환경 확인 및 솔버 추천 중",boundary_values:"값과 단위 확인 중",boundary_value_review:"값과 단위 검토",boundary_parameter_selection:"필요한 조건 확인 중",boundary_parameter_review:"필요한 조건 검토",material_review:"재료 물성 검토",material_parameters:"물성값 확인 중",function_space_review:"함수공간 검토",function_space:"함수공간 제안 중",expert_review:"전문가 검토",revise_formulation:"정식화 수정 대기",generate_formulation:"정식화 생성 중"})[stage]||(session.solver_card?"솔버 설정 확정":session.boundary_value_card?"경계조건·소스항·디리클레 값 확정":session.boundary_parameter_assessment?"필요한 조건 확정":session.material_card?"필요한 조건 검토 대기":stage==='complete'?"사양 확정":"해석 사양 확인");
  $('step-selection').className=session?.confirmed_selection?'done':'active';
  $('step-lookup').className=session?.lookup?'done':'';
  $('step-review').className=['expert_review','revise_formulation'].includes(stage)?'active':session?.formulation?'done':'';
  $('step-functionspace').className=session?.functionspace_card?'done':['function_space','function_space_review'].includes(stage)?'active':'';
  $('step-material').className=session?.material_card?'done':['material_parameters','material_review'].includes(stage)?'active':'';
  $('step-boundary').className=session?.boundary_parameter_assessment?.dirichlet_conditions?'done':['boundary_parameter_selection','boundary_parameter_review'].includes(stage)?'active':'';
  $('step-boundary-values').className=session?.boundary_value_card?'done':['boundary_values','boundary_value_review'].includes(stage)?'active':'';
  $('step-solver').className=session?.solver_card?'done':['solver_parameters','solver_review'].includes(stage)?'active':'';
  $('message').placeholder=stage==='solver_review'?"추천 솔버에 대해 질문하거나 다른 설정을 요청하세요.":stage==='boundary_value_review'?"표에 값을 입력하거나 대화에서 값과 단위를 알려 주세요.":stage==='boundary_parameter_review'?"필요한 조건의 종류와 적용 영역을 알려 주세요.":stage==='material_review'?"물성값과 단위, 적용할 체적 영역을 알려 주세요.":stage==='function_space_review'?"각 필드의 요소 계열과 차수를 알려 주세요.":stage==='expert_review'?"정식화에 대한 질문이나 수정 의견을 입력하세요.":"해석하려는 물리 문제를 설명해 주세요.";
  $('composer-note').textContent=(stage==='solver_review'?"추천 구성을 선택해 검토한 뒤 확정하세요. 대화나 JSON 편집으로 다른 설정을 지정할 수 있습니다.":session?.solver_card?"솔버 설정까지 확정했습니다.":stage==='boundary_value_review'?"필요한 항목의 값과 단위를 입력하고 검토한 뒤 확정하세요.":session?.boundary_value_card?"경계조건·소스항·디리클레 값을 확정했습니다.":stage==='boundary_parameter_review'?"필요한 조건과 적용 영역을 검토하세요. 대화에 사용할 면이나 체적을 선택할 수 있습니다.":session?.boundary_parameter_assessment?"필요한 조건을 확정했습니다.":session?.material_card?"경계조건과 소스항에 필요한 매개변수를 검토할 수 있습니다.":stage==='material_review'?"재료 물성의 값·단위·체적 영역을 설정하세요.":stage==='function_space_review'?"각 필드의 형상·요소 계열·차수를 확인하세요.":stage==='expert_review'?"정식화를 검토하고 질문이나 수정 의견을 남겨 주세요.":"해석 요청에 맞게 사양을 확인하세요.")+" · Enter로 전송 / Shift+Enter로 줄바꿈";
  setBusy(busy);end();
}
$('chat-form').onsubmit=async event=>{
  event.preventDefault();const message=$('message').value.trim();if(!message||busy)return;error(null);
  const stage=session?.stage;
  if(!session&&!mesh){error(new Error('먼저 .msh 파일을 불러와 해석 차원을 확인해 주세요.'));return;}
  try{
    const payload={session_id:session?.id||null,mesh_id:mesh?.id,message,settings:settings()};
    if(stage==='boundary_parameter_review')payload.boundary_parameter_turn_index=(session.boundary_parameter_turns||[]).length-1;
    if(stage==='solver_review')payload.solver_turn_index=(session.solver_turns||[]).length-1;
    if(stage==='boundary_value_review')payload.boundary_value_turn_index=(session.boundary_value_turns||[]).length-1;
    if(stage==='material_review'){payload.material_turn_index=(session.material_turns||[]).length-1;payload.material_selection=selectedRegions.filter(r=>r.dim===3);}
    if(stage==='function_space_review')payload.functionspace_turn_index=(session.functionspace_turns||[]).length-1;
    if(stage==='expert_review'){try{payload.formulation=JSON.parse($('formulation-editor').value);}catch{throw new Error("정식화 JSON을 확인한 뒤 의견을 보내 주세요.");}payload.review_turn_index=(session.review_turns||[]).length;}
    const modelStage={solver_review:'solver',boundary_value_review:'boundary',boundary_parameter_review:'boundary',material_review:'material',function_space_review:'functionspace',expert_review:'formulation'}[stage]||'classifier';
    setBusy(true,settings()[modelStage+'_model']+"· 입력 검토 중…");
    accept(await request('/api/selection/chat',payload));$('message').value='';
  }catch(e){await recover(e);}finally{setBusy(false);end();}
};
$('message').onkeydown=event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();$('chat-form').requestSubmit();}};
$('mesh-file').onchange=()=>{$('mesh-filename').textContent=$('mesh-file').files[0]?.name||'선택한 파일 없음';};
$('new-chat').onclick=()=>{if(busy)return;clearTimeout(codegenTimer);codegenRevision++;codegenSession=null;codegenRun=null;codegenPreview=null;codegenError='';session=null;mesh=null;editorKey=null;previewMeshId=null;selectedRegions=[];meshRevision++;localStorage.removeItem(storageKey);$('message').value='';$('mesh-file').value='';$('mesh-filename').textContent='선택한 파일 없음';$('mesh-unit').value='';$('mesh-display').hidden=true;$('mesh-info').textContent="먼저 .msh 파일을 불러오세요.";error(null);render();};
$('upload-mesh').onclick=async()=>{const file=$('mesh-file').files[0];if(!file||busy){error(new Error(".msh 파일을 선택하세요."));return;}error(null);setBusy(true,"메시 형상과 경계면을 읽는 중…");try{if(file.size>40*1024*1024)throw new Error("메시 파일은 최대 40 MB까지 업로드할 수 있습니다.");const content=await new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result).split(',')[1]);r.onerror=reject;r.readAsDataURL(file);});mesh=await request('/api/mesh',{filename:file.name,content,coordinate_unit:$('mesh-unit').value});render();await loadMeshPreview();}catch(e){error(e);}finally{setBusy(false);}};
function coordinates(values){return values.map(value=>Number(value).toPrecision(4)).join(', ');}
function selectRegions(regions){selectedRegions=regions;viewer?.select(regions);for(const button of document.querySelectorAll('#mesh-groups button,#volume-groups button'))button.setAttribute('aria-pressed',String(regions.some(r=>r.dim===Number(button.dataset.dim)&&r.tags.includes(Number(button.dataset.tag)))));const selected=regions.map(r=>(r.dim===3?mesh.summary.volume_groups||[]:mesh.summary.boundary_groups).find(g=>g.tags.some(tag=>r.tags.includes(tag)))).filter(Boolean);$('selected-region').textContent=selected.length?selected.map(g=>`${g.name} · 차원 ${g.dim} · 태그 ${g.tags.join(', ')} · ${g.dim===3?"체적":"경계"} 요소 ${g.elements}개${(g.dim===3?g.volume_si:g.area_si)!=null?' · '+Number(g.dim===3?g.volume_si:g.area_si).toPrecision(5)+(g.dim===3?' m³':' m²'):''}\n범위 (${coordinates(g.bounds.slice(0,3))}) ~ (${coordinates(g.bounds.slice(3))})\n중심 (${coordinates(g.centroid)})`).join('\n\n'):"영역을 선택하면 차원, 태그와 형상 정보를 확인할 수 있습니다.";setBusy(busy);}
function renderVolumeGroups(data){mesh.summary.volume_groups=data.volume_groups||[];if(viewer)viewer.pickDimension=['material_parameters','material_review'].includes(session?.stage)?3:2;const target=$('volume-groups');target.replaceChildren();for(const group of mesh.summary.volume_groups){const b=el('button','mesh-group',group.name+' · 차원 3 · 태그 '+group.tags.join(', '));b.type='button';b.dataset.tag=group.tags[0];b.dataset.dim=3;b.style.borderLeftColor='#597ca7';b.setAttribute('aria-pressed','false');b.append(el('small','',group.elements.toLocaleString()+" 개 체적 요소"));b.onclick=()=>selectRegions([{name:group.name,dim:3,tags:group.tags}]);target.append(b);}if(!mesh.summary.volume_groups.length)target.append(el('p','muted',"체적 물리 그룹이 없습니다."));}
async function loadMeshPreview(){const id=mesh?.id,revision=++meshRevision;if(!id)return;try{const data=await request('/api/mesh/'+id);if(revision!==meshRevision||mesh?.id!==id)return;$('mesh-display').hidden=false;if(!viewer)viewer=new MeshViewer($('mesh-canvas'),$('mesh-axes'),selectRegions);viewer.setData(data);previewMeshId=id;$('isolate-mesh').checked=false;renderVolumeGroups(data);mesh.summary.boundary_groups=data.groups;selectRegions([]);$('mesh-unit').value=mesh.summary.coordinate_unit||'';const s=mesh.summary,metadata=$('mesh-metadata');metadata.replaceChildren();for(const [label,value]of [["차원",String(s.dimension)+"차원"],["노드 수",s.nodes.toLocaleString()],["체적 요소 수",s.cells.toLocaleString()],["경계 그룹 수",String(data.groups.length)],["좌표 단위",s.coordinate_unit||"미확정"],["x 범위",coordinates([s.bounds[0],s.bounds[3]])],["y 범위",coordinates([s.bounds[1],s.bounds[4]])],["z 범위",coordinates([s.bounds[2],s.bounds[5]])]])metadata.append(el('dt','',label),replyText(value,'dd',''));const groups=$('mesh-groups');groups.replaceChildren();for(const g of data.groups){const b=el('button','mesh-group',g.name+' · 태그 '+g.tags.join(', '));b.type='button';b.dataset.tag=g.tags[0];b.dataset.dim=2;b.setAttribute('aria-pressed','false');b.style.borderLeftColor='rgb('+viewer.color(g.tags[0]).map(c=>Math.round(c*255)).join(',')+')';b.append(el('small','',g.elements.toLocaleString()+" 개 경계 요소"));b.onclick=()=>selectRegions([{name:g.name,dim:g.dim,tags:g.tags}]);groups.append(b);}if(!data.groups.length)groups.append(el('p','muted',"태그가 지정된 외부 경계 그룹이 없습니다."));}catch(e){error(e);}}
$('use-boundary-region').onclick=()=>{if(!selectedRegions.length||!['boundary_parameter_review','boundary_value_review'].includes(session?.stage))return;const text=selectedRegions.map(r=>r.name+' (차원 '+r.dim+', 태그 '+r.tags.join(', ')+')').join(', ');$('message').value=($('message').value.trim()?$('message').value.trim()+'\n':'')+"적용할 영역 · "+text+'. ';$('message').focus();};
$('reset-view').onclick=()=>viewer?.reset();$('clear-region').onclick=()=>selectRegions([]);$('isolate-mesh').onchange=()=>{if(viewer){viewer.isolate=$('isolate-mesh').checked;viewer.draw();}};
$('use-material-region').onclick=()=>{const regions=selectedRegions.filter(r=>r.dim===3);if(!regions.length||session?.stage!=='material_review')return;const text=regions.map(r=>r.name+' (차원 3, 태그 '+r.tags.join(', ')+')').join(', ');$('message').value=($('message').value.trim()?$('message').value.trim()+'\n':'')+"재료 적용 영역 · "+text+'. ';$('message').focus();};
const modelSettings=$('model-settings');
document.addEventListener('click',event=>{if(!modelSettings.contains(event.target))modelSettings.open=false;});
modelSettings.addEventListener('keydown',event=>{
  if(event.key==='Escape'){modelSettings.open=false;modelSettings.querySelector('summary').focus();}
});
$('shared-model').onchange=()=>{
  showSelection($('shared-model').value);
  localStorage.setItem(settingsKey,JSON.stringify(sharedSelection()));
};
$('shared-reasoning').onchange=()=>localStorage.setItem(settingsKey,JSON.stringify(sharedSelection()));

async function init(){
  try{
    modelConfig=await request('/api/selection/config');
    $('shared-model').replaceChildren(...modelConfig.model_profiles.map(p=>new Option(p.label,p.id)));
    let preference=null;
    try{preference=JSON.parse(localStorage.getItem(settingsKey));}catch{}
    let restored=null;
    const params=new URLSearchParams(location.search);
    const id=params.has('new')?null:(params.get('session')||localStorage.getItem(storageKey));
    if(id)try{restored=await request('/api/selection/session/'+id);}catch{localStorage.removeItem(storageKey);}
    // Old conversations and browser preferences stored one choice per stage.
    const legacy=restored?.settings||preference;
    showSelection(preference?.model||legacy?.classifier_model,preference?.model?preference.reasoning:legacy?.classifier_reasoning);
    if(restored)accept(restored);else {
      if(params.has('new') && params.get('from')){
        const source=await request('/api/selection/session/'+encodeURIComponent(params.get('from')));
        mesh=source.mesh;
        $('message').value=source.initial_request;
      }else if(params.get('mesh'))mesh=await request('/api/mesh-info/'+encodeURIComponent(params.get('mesh')));
      render();if(mesh)await loadMeshPreview();
    }
  }catch(e){error(e);}
}
init();
