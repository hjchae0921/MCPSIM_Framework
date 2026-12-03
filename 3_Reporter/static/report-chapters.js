// Agents supply plain paragraphs. Only archived card data and these fixed templates enter KaTeX.
function display(report) {
  const ko = report.language === 'ko';
  const t = (k, e) => reportLabel(report.language, k, e);
  const e = report.evidence, p = report.problem.prose, n = report.numerical.prose;
  const eq = e.equations, params = e.parameters;
  const fmt = v => v == null ? '—' : typeof v === 'number' ? String(Number(v.toPrecision(8))) :
    typeof v === 'object' ? JSON.stringify(v) : String(v);
  function section(parent, title, ...paragraphs) {
    const node = el('section', 'chapter-item');
    node.append(el('h3', '', title));
    for (const text of paragraphs.filter(Boolean)) {
      for (const line of text.split(/\n+/)) if (line.trim()) node.append(el('p', '', line.trim()));
    }
    parent.append(node);
    return node;
  }
  function table(parent, caption, headers, rows) {
    if (!rows.length) return;
    const box = el('div', 'table-scroll'), tab = el('table', 'boundary-table');
    tab.createCaption().textContent = caption;
    const head = tab.createTHead().insertRow();
    for (const h of headers) {const th=el('th','',h);th.scope='col';head.append(th);}
    const body = tab.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      for (const v of row) {const cell=tr.insertCell(); if(v instanceof Node)cell.append(v);else cell.textContent=fmt(v);}
    }
    box.append(tab); parent.append(box);
  }
  function formulas(node, sources, caption) {
    if (!sources.length) return;
    node.append(el('small','',caption));
    for (const source of sources) node.append(math(source));
  }
  function parameters(node, rows, caption) {
    const headers=[t('물리량','Quantity'),t('기호','Symbol'),t('영역','Region'),t('지정값','Specified value'),t('단위','Unit')];
    table(node,caption,headers,rows.map(r=>[
      [r.kind,r.name,r.components?.length ? '['+r.components.join(', ')+']' : ''].filter(Boolean).join(' · '),
      r.symbol ? math(r.symbol,false) : null,r.regions.join(', '),r.value,r.unit]));
  }
  function flow(node, steps) {
    const fig=el('figure','algorithm-flow');
    fig.append(el('figcaption','',t('알고리즘 개념도','Algorithm schematic')));
    const list=el('ol'); for(const step of steps)list.append(el('li','',t(step,step)));
    fig.append(list);node.append(fig);
  }
  const clear = id => {const node=byId(id);node.replaceChildren();return node;};
  byId('report').hidden=false;
  byId('report-title').textContent=t('유한요소해석 보고서','Finite element analysis report');
  document.title=byId('report-title').textContent;
  byId('physics-heading').textContent=t('1. 문제 파악','1. Physical problem');
  byId('strategy-heading').textContent=t('2. 수치해석 전략','2. Numerical strategy');
  byId('results-heading').textContent=t('3. 결과 분석','3. Result analysis');
  const intro=clear('introduction'), physics=clear('formulation'), conditions=clear('conditions');
  section(intro,t('1.1 해석 목적 및 물리적 상황','1.1 Objective and physical situation'),p.analysis_objective);
  if(p.modeling_assumptions)section(intro,t('1.2 모델링 가정','1.2 Modeling assumptions'),p.modeling_assumptions);
  const gov=section(physics,t('1.3 지배방정식','1.3 Governing law'),p.governing_equation);
  if(eq.governing.length)formulas(gov,eq.governing,t('영역 내부에서 성립하는 방정식','Equation inside the domain'));
  parameters(gov,params.source_parameters,t('영역 내부의 소스','Sources inside the domain'));
  if(p.constitutive_equation||eq.constitutive.length||eq.kinematics.length||params.constitutive_parameters.length){
    const mat=section(physics,t('1.4 구성방정식 및 재료 물성','1.4 Material law and properties'),p.constitutive_equation);
    formulas(mat,eq.kinematics,t('운동학적 관계','Kinematic relations'));
    formulas(mat,eq.constitutive,t('재료의 거동을 나타내는 관계식','Relations describing material behavior'));
    parameters(mat,params.constitutive_parameters,t('재료 물성','Material properties'));
  }
  formulas(physics,eq.unclassified || [],t('해석에 쓰이는 물리적 관계','Physical relations in this model'));
  const bc=section(conditions,t('1.5 경계조건','1.5 Boundary conditions'),p.boundary_conditions);
  const regionBox=el('div','region-gallery'); regionBox.id='report-region-images';bc.append(regionBox);
  for(const name of new Set(params.boundary_parameters.flatMap(row=>row.regions))){
    const figure=el('figure'); const canvas=el('canvas');canvas.dataset.region=name;
    figure.append(canvas,el('figcaption','',name));regionBox.append(figure);
  }
  formulas(bc,eq.boundary_card || [],t('경계에서 성립하는 관계','Relations at the boundary'));
  formulas(bc,eq.boundary,t('경계에 적용한 조건','Conditions applied at the boundary'));
  parameters(bc,params.boundary_parameters,t('각 경계에서 지정한 물리량','Quantities specified at each boundary'));
  const space=clear('space'),solver=clear('solver');
  const weak=section(space,t('2.1 약형식','2.1 Weak form'),n.weak_form);
  formulas(weak,eq.weak,t('일반 약형식','General weak form'));
  const mesh=section(space,t('2.2 메시 및 공간 이산화','2.2 Mesh and spatial discretization'),n.spatial_discretization);
  const mc=el('canvas','mesh-picture');mc.id='actual-mesh';mesh.append(mc);
  table(mesh,t('계산에 사용한 메시','Mesh used in the calculation'),[t('항목','Item'),t('수량','Count')],
    [[t('절점','Nodes'),e.mesh.nodes],[t('체적 요소','Volume elements'),e.mesh.cells],...Object.entries(e.mesh.cell_types||{})]);
  const fe=section(space,t('2.3 함수공간과 유한요소 근사','2.3 Function space and finite elements'),n.finite_element_approximation);
  table(fe,t('미지장과 요소 선택','Unknown fields and element choices'),[t('미지장','Field'),t('값 형상','Value shape'),t('요소 계열','Family'),t('차수','Degree')],
    e.spaces.map(f=>[f.name, f.shape.length?f.shape:t('스칼라','Scalar'),f.function_space?.family,f.function_space?.degree]));
  const assembly=section(solver,t('2.4 대수방정식 구성 및 조립','2.4 Algebraic system and assembly'),n.system_assembly);
  if(['linear','nonlinear'].includes(e.linearity))
    formulas(assembly,[e.linearity==='linear'?String.raw`A x=b`:String.raw`R(x)=0`],t('일반 개념식 · x는 미지 자유도 벡터','General form · x denotes the vector of unknown degrees of freedom'));
  const solve=section(solver,t('2.5 수치 솔버 및 풀이 과정','2.5 Solver and solution procedure'),n.numerical_solver);
  const opts=e.code_options;
  const solverTypes=new Map([['직접 해법','Direct method'],['반복 해법','Iterative method']]);
  const settings=[];
  for(const [level,group] of Object.entries(e.solver)){
    if(!group||typeof group!=='object')continue;
    for(const [key,val] of Object.entries(group)){
      if(val==null||key==='options')continue;
      settings.push([level,key,solverTypes.has(val) ? t(val, solverTypes.get(val)) : val]);
    }
  }
  table(solve,t('솔버 설정','Solver settings'),
    [t('구분','Level'),t('항목','Option'),t('지정값','Specified value')],settings);
  if(opts.some(o=>o.snes_type?.startsWith('newton')))flow(solve,ko?['잔차 평가','Jacobian 조립','증분 계산','갱신 후 수렴 판정 및 반복']:['Evaluate residual','Assemble Jacobian','Solve for increment','Update and test convergence; repeat']);
  if(opts.some(o=>o.pc_type==='lu'&&o.ksp_type==='preonly'))flow(solve,ko?['필요 시 행·열 재배열','LU 분해','전진 대입','후진 대입']:['Permute if required','LU factorization','Forward substitution','Backward substitution']);
  else if(opts.some(o=>['cg','gmres'].includes(o.ksp_type)))flow(solve,ko?['초기 잔차','탐색 공간 구성','근사해 갱신','잔차 확인 및 반복']:['Initial residual','Construct search space','Update approximate solution','Test residual and repeat']);
  drawReportMeshes();
  const fields = report.result_fields;
  const analysis = clear('contour-analysis');
  analysis.hidden = !report.result_analysis;
  if (report.result_analysis) {
    const r = report.result_analysis.prose;
    section(analysis,t('3.1 해석 결과 및 물리량','3.1 Computed fields'),r.result_description);
    const quant = section(analysis,t('3.2 정량적 결과 분석','3.2 Quantitative analysis'),r.quantitative_analysis);
    const dist = section(analysis,t('3.3 공간적 분포 분석','3.3 Spatial distribution'),r.spatial_distribution);
    for (const a of fields) {
      const s = a.summary;
      const role = a.derived_field ? t('파생량','Derived field') : t('미지장','Unknown field');
      const mode = a.mode === 'value' ? t('값','Value') : t('크기','Magnitude');
      const caption = [role, a.field, mode].join(' · ');
      const assoc = a.association === 'cell' ? t('셀','cell') : t('점','point');
      table(quant,caption+' · '+assoc,
        [t('통계량','Statistic'),s.value_unit||t('솔버 값','Solver values'),t('위치','Location')+' ('+(s.coordinate_unit||'—')+')'],
        [[t('최솟값','Minimum'),s.min,s.min_location],[t('최댓값','Maximum'),s.max,s.max_location],[t('비가중 산술평균','Unweighted mean'),s.mean,null]]);
      table(quant,caption+' · '+t('영역별 값','Regional values'),[t('영역','Region'),t('점 개수','Samples'),t('최소','Minimum'),t('최대','Maximum'),t('산술평균','Mean')],a.regions.map(x=>[x.region,x.matched_nodes,x.min,x.max,x.mean]));
      dist.append(el('h4','',caption));
      const gallery=el('div','region-gallery');
      for(const v of a.views){
        const f=el('figure'), im=el('img');
        im.dataset.artifact=v.path;
        im.src='/api/codegen/image/'+runPath+'/'+v.path.split('/').map(encodeURIComponent).join('/');
        im.alt=caption+' · '+v.view;
        f.append(im,el('figcaption','',v.view));gallery.append(f);
      }
      dist.append(gallery);
    }
    section(analysis,t('3.4 물리적 원인 분석','3.4 Physical mechanisms'),r.physical_interpretation);
    section(analysis,t('3.5 공학적 의미 및 시사점','3.5 Engineering implications'),r.engineering_implication);
    if(report.derived_contours?.length){
      const link=el('a','',t('파생장 VTU 다운로드','Download derived VTU'));
      link.href='/api/codegen/artifact/'+runPath+'/'+report.derived_contours[0].vtu;
      link.download='derived.vtu';analysis.append(link);
    }
  } else {
    byId('results-heading').textContent+=t(' · 분석할 필드 자료 미확인',' · no analyzable field available');
  }
  updateFigures(report.language);
}

function drawReportMeshes(){
  if(!geometryData)return;
  const plot=byId('actual-mesh');
  if(plot)drawSurface(plot,geometryData);
  for(const canvas of document.querySelectorAll('#report-region-images canvas')){
    const group=geometryData.groups.find(g=>g.name===canvas.dataset.region);
    const faces=group?geometryData.triangles.filter(face=>face.tags.some(id=>group.tags.includes(id))):[];
    if(faces.length)drawSurface(canvas,{...geometryData,triangles:faces});
    else canvas.parentElement.hidden=true;
  }
}
