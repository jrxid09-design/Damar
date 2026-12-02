'use strict';
// Preload for the dedicated drag-and-drop target window. The window is
// never mouse-ignored, so OLE file drags land on it natively; it forwards
// hover, click and the dropped file paths to the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('dropTarget', {
  hover: on => ipcRenderer.send('dropwin-hover', Boolean(on)),
  press: (x, y) => ipcRenderer.send('dropwin-press', { x: Number(x) || 0, y: Number(y) || 0 }),
  move: (x, y) => ipcRenderer.send('dropwin-move', { x: Number(x) || 0, y: Number(y) || 0 }),
  files: fileList => {
    const out = [];
    for (const f of Array.from(fileList || []).slice(0, 5)) {
      try { const p = webUtils.getPathForFile(f); if (p) out.push({ path: p, name: String(f.name || ''), size: Number(f.size) || 0 }); } catch {}
    }
    try { ipcRenderer.send('drop-debug', { src: 'dropwin-preload', count: (fileList || []).length, resolved: out.length, names: out.map(o => o.name) }); } catch {}
    ipcRenderer.send('dropwin-files', out);
  },
});

// File objects lose their paths when they cross the context bridge, so
// the page can never resolve them. These listeners run in the preload's
// own world on the same document, where drag events carry the genuine
// File objects; they own hover + drop for this window outright.
let dwDepth = 0;
function dwHasFiles(e) { return !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).indexOf('Files') >= 0); }
document.addEventListener('dragenter', e => {
  if (!dwHasFiles(e)) return;
  e.preventDefault();
  dwDepth++;
  if (dwDepth === 1) ipcRenderer.send('dropwin-hover', true);
});
document.addEventListener('dragover', e => {
  if (!dwHasFiles(e)) return;
  e.preventDefault();
  try { e.dataTransfer.dropEffect = 'copy'; } catch {}
});
document.addEventListener('dragleave', () => {
  if (dwDepth > 0) dwDepth--;
  if (dwDepth === 0) ipcRenderer.send('dropwin-hover', false);
});
document.addEventListener('drop', e => {
  if (!dwHasFiles(e)) return;
  e.preventDefault();
  dwDepth = 0;
  ipcRenderer.send('dropwin-hover', false);
  const out = [];
  for (const f of Array.from(e.dataTransfer.files || []).slice(0, 5)) {
    try { const p = webUtils.getPathForFile(f); if (p) out.push({ path: p, name: String(f.name || ''), size: Number(f.size) || 0 }); } catch {}
  }
  try { ipcRenderer.send('drop-debug', { src: 'dropwin-preload-listener', count: (e.dataTransfer.files || []).length, resolved: out.length, names: out.map(o => o.name) }); } catch {}
  ipcRenderer.send('dropwin-files', out);
});
