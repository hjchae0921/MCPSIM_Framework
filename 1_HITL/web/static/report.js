const params = new URLSearchParams(location.search);
const sessionId = params.get('session');
const runId = params.get('run');
const byId = id => document.getElementById(id);
const labels = {
  ko: ['어떤 방정식으로 문제를 푸는가?', '지배방정식', '구성방정식', '약형식',
       '어떤 경계조건을 적용했는가?', '해를 어떤 함수공간으로 찾는가?', '컴퓨터는 어떤 방법으로 푸는가?'],
  en: ['Which equations do we use to solve the problem?', 'Governing equations', 'Constitutive equations', 'Weak form',
       'Which boundary conditions are applied?', 'In which function space do we seek the solution?', 'How does the computer solve the problem?'],
};
const runPath = [sessionId, runId].map(encodeURIComponent).join('/');
const captions = {
  ko: {mesh:'Gmsh 형상', contour:'등치도',
       choice:'등치도 필드와 성분', magnitude:'크기', value:'값', component:'성분', loading:'불러오는 중…',
       noMesh:'이 실행의 Gmsh 형상을 표시할 수 없습니다.', noContour:'저장된 등치도가 없습니다.',
       imageError:'선택한 등치도 이미지를 읽을 수 없습니다.'},
  en: {mesh:'Gmsh geometry', contour:'Contour',
       choice:'Contour field and component', magnitude:'Magnitude', value:'Value', component:'Component', loading:'Loading…',
       noMesh:'The Gmsh geometry could not be displayed.', noContour:'No saved contours are available.',
       imageError:'The selected contour image could not be loaded.'},
};
let meshState = 'loading';
let contourState = 'loading';
let contourOptions = [];
let resultAnalysis;

function selectReportedContour() {
  const choice = byId('contour-choice');
  const index = contourOptions.findIndex(({name, image}) =>
    name === resultAnalysis?.field && image.mode === resultAnalysis.mode);
  if (index >= 0 && choice.selectedIndex === index && byId('contour-image').getAttribute('src')) return;
  if (index >= 0) choice.selectedIndex = index;
  choice.onchange?.();
}

function updateFigures(language) {
  const t = captions[language];
  byId('geometry-canvas').setAttribute('aria-label', t.mesh);
  byId('mesh-note').textContent = t[meshState] || '';
  byId('contour-note').textContent = t[contourState] || '';
  const choice = byId('contour-choice');
  choice.setAttribute('aria-label', t.choice);
  for (const [i, option] of Array.from(choice.options).entries()) {
    const {name, image} = contourOptions[i];
    const mode = t[image.mode] || (image.mode.startsWith('component_') ?
      t.component + ' ' + image.mode.slice('component_'.length) : image.label);
    option.textContent = name + ' · ' + mode;
  }
  if (choice.selectedIndex >= 0) {
    choice.parentElement.dataset.selection = choice.selectedOptions[0].textContent;
    byId('contour-image').alt = t.contour + ' — ' + choice.selectedOptions[0].textContent;
  }
  const selected = contourOptions[choice.selectedIndex];
  byId('contour-analysis').hidden = !(resultAnalysis && selected?.name === resultAnalysis.field &&
    selected.image.mode === resultAnalysis.mode && contourState === '');
}

// Draw an orthographic view from the same Gmsh surface on browsers without WebGL.
function drawSurface(canvas, data) {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  canvas.width = 1000;
  canvas.height = 400;
  const points = data.nodes.map(([x, y, z]) => [0.866*x - 0.5*y, 0.25*x + 0.433*y - 0.866*z, 0.433*x + 0.75*y + 0.5*z]);
  const min = [Infinity, Infinity], max = [-Infinity, -Infinity];
  for (const p of points) for (let i = 0; i < 2; i++) {
    min[i] = Math.min(min[i], p[i]); max[i] = Math.max(max[i], p[i]);
  }
  const scale = Math.min(900/(max[0]-min[0] || 1), 340/(max[1]-min[1] || 1));
  const depth = tri => tri.nodes.reduce((sum, index) => sum + points[index][2], 0);
  const faces = [...data.triangles].sort((a,b) => depth(a) - depth(b));
  for (const face of faces) {
    ctx.beginPath();
    face.nodes.forEach((index, i) => {
      const [x,y] = points[index];
      const px = 500 + (x-(min[0]+max[0])/2)*scale, py = 200 + (y-(min[1]+max[1])/2)*scale;
      if (i) ctx.lineTo(px,py); else ctx.moveTo(px,py);
    });
    ctx.closePath();
    ctx.fillStyle = ['#aac7df','#dcae8c','#99cbbc'][(face.tags[0] || 0) % 3];
    ctx.fill();
    ctx.strokeStyle = '#688095'; ctx.lineWidth = 0.5; ctx.stroke();
  }
}

async function loadGeometry() {
  const canvas = byId('geometry-canvas');
  const frame = canvas.parentElement;
  try {
    const response = await fetch('/api/report/mesh/' + runPath);
    if (!response.ok) throw new Error('Missing geometry');
    const data = await response.json();
    frame.hidden = false;
    if (canvas.getContext('webgl', {antialias:true, preserveDrawingBuffer:true})) {
      const viewer = new MeshViewer(canvas, byId('geometry-axes'), () => {});
      viewer.setData(data);
      const resetView = () => {
        if (!canvas.clientHeight || !canvas.clientWidth) return;
        viewer.reset();
        const size = data.bounds.slice(3).map((max, i) => max - data.bounds[i]);
        const rotation = viewer.rotation();
        const extent = axis => size.reduce((span, length, i) =>
          span + length * Math.abs(rotation[3*i + axis]), 0);
        const aspect = canvas.clientWidth / canvas.clientHeight;
        // MeshViewer normalizes the longest side to 1.5 and scales x by 1/aspect.
        const fit = Math.max(extent(0) / aspect, extent(1));
        if (fit > 0) viewer.zoom = 1.1 * Math.max(...size) / fit;
        viewer.draw();
      };
      new ResizeObserver(resetView).observe(canvas);
      resetView();
    } else {
      drawSurface(canvas, data);
      frame.classList.add('static-view');
    }
    meshState = '';
  } catch {
    frame.hidden = true;
    meshState = 'noMesh';
  }
  updateFigures(byId('language').value);
}

async function loadContours() {
  const choice = byId('contour-choice'), picture = byId('contour-image');
  try {
    const response = await fetch('/api/codegen/artifact/' + runPath + '/results/manifest.json');
    if (!response.ok) throw new Error('Missing manifest');
    const manifest = await response.json();
    contourOptions = (manifest.fields || []).flatMap(field => (field.images || []).map(image => ({name:field.name, image})));
    if (!contourOptions.length) throw new Error('Missing contour');
    for (const [index] of contourOptions.entries()) choice.add(new Option('', String(index)));
    choice.hidden = contourOptions.length < 2;
    choice.onchange = () => {
      const item = contourOptions[choice.selectedIndex].image;
      picture.hidden = true;
      contourState = 'loading';
      updateFigures(byId('language').value);
      picture.src = '/api/codegen/image/' + runPath + '/' + item.path.split('/').map(encodeURIComponent).join('/');
    };
    picture.onload = () => {
      picture.hidden = false;
      contourState = '';
      updateFigures(byId('language').value);
    };
    picture.onerror = () => {
      picture.hidden = true;
      contourState = 'imageError';
      updateFigures(byId('language').value);
    };
    selectReportedContour();
  } catch {
    contourState = 'noContour';
    updateFigures(byId('language').value);
  }
}

function paragraphs(parent, text) {
  // Keep standalone equations intact when the model uses multiple lines of LaTeX.
  const parts = text.split(/(\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$)/);
  for (const [index, part] of parts.entries()) {
    if (index % 2 === 1) {
      parent.append(math(part.slice(2, -2)));
    } else {
      for (const line of part.split(/\n+/)) {
        if (line.trim()) parent.append(replyText(line.trim(), 'p', ''));
      }
    }
  }
}
function boundaryTable(rows, language) {
  const table = el('table', 'boundary-table');
  const headings = language === 'ko' ? ['경계 영역', '조건 종류', '성분과 조건값']
                                     : ['Boundary region', 'Condition type', 'Components and values'];
  const head = table.createTHead().insertRow();
  for (const label of headings) {
    const cell = el('th', '', label);
    cell.scope = 'col';
    head.append(cell);
  }
  const body = table.createTBody();
  for (const row of rows) {
    const tr = body.insertRow();
    tr.insertCell().textContent = row.region;
    for (const value of [row.kind, row.condition]) tr.insertCell().append(replyText(value, 'span', ''));
  }
  return table;
}

function display(report) {
  const introduction = byId('introduction');
  const formulation = byId('formulation');
  const method = byId('solution-method');
  const {text, equations, language} = report;
  const titles = labels[language];
  byId('report').hidden = false;
  byId('report-title').replaceChildren(replyText(text.title, 'span', ''));
  introduction.replaceChildren();
  paragraphs(introduction, text.introduction);
  formulation.replaceChildren(el('h2', '', titles[0]));
  method.replaceChildren();
  for (const [i, key] of ['governing', 'constitutive', 'weak_form'].entries()) {
    if (!equations[key].length) continue;
    const section = el('section');
    section.append(el('h3', '', titles[i + 1]));
    const applied = key === 'weak_form' && equations.applied_weak_form?.length;
    for (const equation of applied ? equations.applied_weak_form : equations[key]) section.append(math(equation));
    paragraphs(section, text[key]);
    formulation.append(section);
  }
  for (const [i, key] of ['boundary_conditions', 'function_space', 'numerical_method'].entries()) {
    if (!text[key]) continue;
    method.append(el('h2', '', titles[i + 4]));
    if (key === 'boundary_conditions' && report.boundary_rows?.length) {
      method.append(boundaryTable(report.boundary_rows, language));
    }
    paragraphs(method, text[key]);
  }
  document.title = byId('report-title').innerText;
  resultAnalysis = report.result_analysis;
  const analysis = byId('contour-analysis');
  analysis.replaceChildren();
  if (resultAnalysis) {
    analysis.append(el('h2', '', language === 'ko' ? '결과 그림 읽기' : 'Reading the contour'));
    paragraphs(analysis, resultAnalysis.text);
    selectReportedContour();
  }
  updateFigures(language);
}
async function loadReport() {
  const language = byId('language').value;
  document.documentElement.lang = language;
  byId('back').textContent = language === 'ko' ? '← 해석 화면' : '← Simulation';
  byId('print').textContent = language === 'ko' ? '인쇄 / PDF 저장' : 'Print / Save PDF';
  byId('retry').textContent = language === 'ko' ? '다시 시도' : 'Retry';
  byId('status').hidden = false;
  byId('status').textContent = language === 'ko' ? '확정한 카드와 풀이 코드에서 보고서를 준비하고 있습니다…' : 'Preparing the report from the approved cards and solver code…';
  byId('report').hidden = true;
  updateFigures(language);
  byId('print').hidden = byId('retry').hidden = true;
  byId('language').disabled = true;
  try {
    const response = await fetch('/api/report', {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({session_id:sessionId, run_id:runId, language})});
    const report = await response.json();
    if (!response.ok) throw new Error(report.error);
    display(report);
    byId('status').hidden = true;
    byId('print').hidden = false;
  } catch (error) {
    byId('status').textContent = error.message;
    byId('retry').hidden = false;
  } finally {
    byId('language').disabled = false;
  }
}
byId('back').href = '/?' + new URLSearchParams({session:sessionId});
byId('language').onchange = loadReport;
byId('retry').onclick = loadReport;
byId('print').onclick = () => window.print();
loadReport();
loadGeometry();
loadContours();
