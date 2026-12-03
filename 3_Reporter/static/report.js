const params = new URLSearchParams(location.search);
const sessionId = params.get('session');
const runId = params.get('run');
const byId = id => document.getElementById(id);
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
for (const language of ['ja', 'zh', 'de']) {
  captions[language] = Object.fromEntries(Object.entries(captions.en).map(
    ([key, label]) => [key, reportLabel(language, captions.ko[key], label)]));
}
let geometryData;
let meshState = 'loading';
let contourState = 'loading';
let contourOptions = [];
let reportData;
const contourView = new ContourView(byId('contour-image'));

function selectReportedContour() {
  const resultAnalysis = reportData?.result_fields?.[0];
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
  if (selected) contourView.update(runPath, selected.image, choice.selectedOptions[0].textContent, selected.unit, language,
    [reportLabel(language,'그림 보기','Show image'), reportLabel(language,'3D로 회전','Rotate in 3D')]);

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
    geometryData = data;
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
    drawReportMeshes();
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
    contourOptions = (manifest.fields || []).flatMap(field => (field.images || []).map(image => ({name:field.name, unit:field.unit, image})));
    if (!contourOptions.length) throw new Error('Missing contour');
    contourOptions.push(...(reportData?.derived_contours || []));
    choice.replaceChildren();
    for (const [index] of contourOptions.entries()) choice.add(new Option('', String(index)));
    choice.hidden = contourOptions.length < 2;
    choice.onchange = () => {
      const selected=contourOptions[choice.selectedIndex];
      if (!selected) return;
      const item = selected.image;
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

async function loadReport() {
  const language = byId('language').value;
  document.documentElement.lang = language === 'zh' ? 'zh-Hans' : language;
  byId('contour').querySelector('figcaption span').textContent = reportLabel(language, 'Result', 'Result');
  byId('language').setAttribute('aria-label', reportLabel(language, '보고서 언어', 'Report language'));
  byId('back').textContent = reportLabel(language, '← 해석 화면', '← Simulation');
  byId('print').textContent = reportLabel(language, '인쇄 / PDF 저장', 'Print / Save PDF');
  byId('retry').textContent = reportLabel(language, '다시 시도', 'Retry');
  byId('status').hidden = false;
  byId('status').textContent = reportLabel(language, '해석 보고서를 준비하고 있습니다…', 'Preparing the simulation report…');
  byId('report').hidden = true;
  updateFigures(language);
  byId('latex-source').hidden = true;
  byId('print').hidden = byId('retry').hidden = true;
  byId('language').disabled = true;
  try {
    const response = await fetch('/api/report', {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({session_id:sessionId, run_id:runId, language, report_model:params.get('model') || undefined})});
    const report = await response.json();
    if (!response.ok) throw new Error(report.error);
    reportData=report;
    display(report);
    await loadContours();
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
if (Object.hasOwn(captions, params.get('lang'))) byId('language').value = params.get('lang');
byId('language').onchange = () => {
  const url = new URL(location.href);
  url.searchParams.set('lang', byId('language').value);
  history.replaceState(null, '', url);
  loadReport();
};
byId('retry').onclick = loadReport;
byId('print').onclick = exportReport;
loadReport();
const geometryReady = loadGeometry();
