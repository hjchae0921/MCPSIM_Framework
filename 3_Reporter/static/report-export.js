// Capture the same sections, math, tables and fixed field views that the reader sees.
function reportDocument() {
  const blocks = [];
  function add(kind, data) { blocks.push({kind, ...data}); }
  function gallery(figures) { if (figures.length) add('gallery', {figures}); }
  function meshFigure(canvas, caption) {
    return {png: canvas.toDataURL('image/png'), caption};
  }
  function cell(c) {
    const source = c.querySelector('annotation')?.textContent;
    return source ? {math: source} : {text: c.textContent};
  }
  function visit(node) {
    if (node.hidden) return;
    const tag = node.tagName;
    if (['H2','H3','H4','P','SMALL'].includes(tag)) {
      add(tag.toLowerCase(), {text: node.textContent});
    } else if (node.classList.contains('equation')) {
      add('equation', {text: node.querySelector('annotation')?.textContent || node.textContent});
    } else if (tag === 'TABLE') {
      add('table', {caption: node.caption.textContent, rows: [...node.rows].map(row => [...row.cells].map(cell))});
    } else if (node.classList.contains('algorithm-flow')) {
      add('p', {text: [...node.querySelectorAll('li')].map(x => x.textContent).join(' → ')});
    } else if (node.classList.contains('region-gallery')) {
      const figures = [];
      for (const f of node.querySelectorAll('figure:not([hidden])')) {
        const canvas = f.querySelector('canvas'), img = f.querySelector('img');
        const caption = f.querySelector('figcaption').textContent;
        if (img) figures.push({artifact: img.dataset.artifact, caption});
        else if (canvas && geometryData) figures.push(meshFigure(canvas, caption));
      }
      gallery(figures);
    } else if (node.id === 'geometry') {
      if (geometryData) {
        const canvas = document.createElement('canvas');
        drawSurface(canvas, geometryData);
        gallery([meshFigure(canvas, captions[reportData.language].mesh)]);
      }
    } else if (node.id === 'actual-mesh' && geometryData) {
      gallery([meshFigure(node, reportLabel(reportData.language,'메시','Mesh'))]);
    } else if (node.id === 'contour') {
      gallery(reportData.result_fields.map(f => ({artifact:f.image, caption:f.field+' · '+f.mode})));
    } else if (tag !== 'A') {
      for (const child of node.children) visit(child);
    }
  }
  for (const section of byId('report').querySelectorAll(':scope > section')) visit(section);
  return {title: byId('report-title').textContent, blocks};
}

async function exportReport() {
  const button = byId('print'), language = reportData.language;
  const tab = window.open('about:blank','_blank');
  if (tab) {
    tab.opener = null;
    tab.document.body.textContent = reportLabel(language,'LaTeX로 PDF를 조판하고 있습니다…','Typesetting the PDF with LaTeX…');
  }
  button.disabled = byId('language').disabled = true;
  try {
    await geometryReady;
    const response = await fetch('/api/report/pdf', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({session_id:sessionId, run_id:runId, language, document:reportDocument()}),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    const source = byId('latex-source');
    source.href = '/api/codegen/artifact/'+runPath+'/'+result.source;
    source.textContent = reportLabel(language,'LaTeX 원본','LaTeX source');
    source.hidden = false;
    const url = '/api/report/pdf/'+runPath+'/'+result.pdf;
    if (tab && !tab.closed) tab.location.replace(url);
    else location.assign(url);
    byId('status').hidden = true;
  } catch (error) {
    if (tab && !tab.closed) tab.close();
    byId('status').textContent = error.message;
    byId('status').hidden = false;
  } finally {
    button.disabled = byId('language').disabled = false;
  }
}
