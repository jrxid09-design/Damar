'use strict';
// Preload for the dedicated drag-and-drop target window. The window is
// never mouse-ignored, so OLE file drags land on it natively; it forwards
// hover, click and the dropped file paths to the main process.
const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('dropTarget', {
  hover: on => ipcRenderer.send('dropwin-hover', Boolean(on)),
  click: () => ipcRenderer.send('dropwin-click'),
  files: fileList => {
    const out = [];
    for (const f of Array.from(fileList || []).slice(0, 5)) {
      try { const p = webUtils.getPathForFile(f); if (p) out.push({ path: p, name: String(f.name || ''), size: Number(f.size) || 0 }); } catch {}
    }
    ipcRenderer.send('dropwin-files', out);
  },
});
