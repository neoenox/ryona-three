// 検証用（ブラウザのコンソール / javascript_tool に貼る）: 描画した canvas を縮小して 1 枚の contact sheet にまとめ、shots/ へ送る。
// 使い方: __sheetInit(cols, cellW); 各フレームの直後に __addCell('ラベル'); 最後に await __saveSheet('名前.jpg')
window.__sheetInit = (cols = 8, cellW = 240) => {
  const src = document.querySelector('canvas');
  const cellH = Math.round(cellW * src.height / src.width);
  window.__sheet = { cols, cellW, cellH, cells: 0, canvas: document.createElement('canvas'), maxRows: 8 };
  window.__sheet.canvas.width = cols * cellW; window.__sheet.canvas.height = window.__sheet.maxRows * cellH;
  const c = window.__sheet.canvas.getContext('2d'); c.fillStyle = '#000'; c.fillRect(0, 0, window.__sheet.canvas.width, window.__sheet.canvas.height);
};
window.__addCell = (label) => {
  const S = window.__sheet; const src = document.querySelector('canvas');
  const x = (S.cells % S.cols) * S.cellW, y = Math.floor(S.cells / S.cols) * S.cellH; if (y + S.cellH > S.canvas.height) return;
  const c = S.canvas.getContext('2d'); c.drawImage(src, x, y, S.cellW, S.cellH);
  c.fillStyle = 'rgba(0,0,0,.6)'; c.fillRect(x, y, 70, 14); c.fillStyle = '#ff0'; c.font = '11px sans-serif'; c.fillText(label, x + 3, y + 11); S.cells++;
};
window.__saveSheet = async (name) => {
  const S = window.__sheet; const rows = Math.ceil(S.cells / S.cols);
  const out = document.createElement('canvas'); out.width = S.canvas.width; out.height = rows * S.cellH; out.getContext('2d').drawImage(S.canvas, 0, 0);
  const r = await fetch('http://localhost:5300', { method: 'POST', body: JSON.stringify({ name, data: out.toDataURL('image/jpeg', 0.8) }) }); return r.status;
};
