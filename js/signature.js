import { generateId } from './utils.js';

const modal = document.getElementById('sigModal');
const tabDraw = document.getElementById('tabDraw');
const tabType = document.getElementById('tabType');
const drawPanel = document.getElementById('drawPanel');
const typePanel = document.getElementById('typePanel');
const drawCanvas = document.getElementById('drawCanvas');
const typeCanvas = document.getElementById('typeCanvas');
const typeInput = document.getElementById('typeInput');
const clearDraw = document.getElementById('clearDraw');
const savedList = document.getElementById('savedList');
const sigName = document.getElementById('sigName');
const saveSig = document.getElementById('saveSig');
const useSelectedSig = document.getElementById('useSelectedSig');
const closeModal = document.getElementById('closeModal');

const drawCtx = drawCanvas.getContext('2d');
const typeCtx = typeCanvas.getContext('2d');

drawCtx.lineCap = 'round';
drawCtx.lineJoin = 'round';
drawCtx.lineWidth = 2.5;
drawCtx.strokeStyle = '#000';

// Session only — gone after a reload.
let signatures = [];
let pendingResolve = null;
let selectedId = null;
let activeTab = 'draw';

function show() { modal.classList.add('open'); }
function hide() { modal.classList.remove('open'); }

function setActiveTab(tab) {
  activeTab = tab;
  tabDraw.classList.toggle('active', tab === 'draw');
  tabType.classList.toggle('active', tab === 'type');
  drawPanel.classList.toggle('hidden', tab !== 'draw');
  typePanel.classList.toggle('hidden', tab !== 'type');
}

function clearDrawCanvas() {
  drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
}

function isDrawEmpty() {
  const data = drawCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height).data;
  return !data.some(v => v > 0);
}

function renderTypePreview() {
  typeCtx.clearRect(0, 0, typeCanvas.width, typeCanvas.height);
  const text = typeInput.value.trim();
  if (!text) return;

  let size = 80;
  typeCtx.font = `${size}px cursive, sans-serif`;
  const { width } = typeCtx.measureText(text);

  if (width > typeCanvas.width - 40) {
    size = Math.floor(size * ((typeCanvas.width - 40) / width));
  }

  typeCtx.font = `${size}px cursive, sans-serif`;
  typeCtx.textBaseline = 'middle';
  typeCtx.fillStyle = '#000';
  typeCtx.fillText(text, 20, typeCanvas.height / 2);
}

function activeSignatureDataUrl() {
  if (activeTab === 'draw') {
    return isDrawEmpty() ? null : drawCanvas.toDataURL('image/png');
  }
  renderTypePreview();
  return typeInput.value.trim() ? typeCanvas.toDataURL('image/png') : null;
}

function finish(dataUrl) {
  if (pendingResolve) {
    pendingResolve(dataUrl);
    pendingResolve = null;
  }

  selectedId = null;
  clearDrawCanvas();
  typeInput.value = '';
  renderTypePreview();
  hide();
}

function renderSavedList() {
  savedList.innerHTML = '';

  if (signatures.length === 0) {
    savedList.innerHTML =
      '<p style="color:#6b7280; font-size:0.9rem;">No saved signatures yet.</p>';
    return;
  }

  for (const sig of signatures) {
    const el = document.createElement('div');
    el.className = 'sig-thumb' + (sig.id === selectedId ? ' selected' : '');

    const img = document.createElement('img');
    img.src = sig.dataUrl;

    const name = document.createElement('span');
    name.textContent = sig.name;

    const del = document.createElement('button');
    del.textContent = 'Delete';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      signatures = signatures.filter(s => s.id !== sig.id);
      if (selectedId === sig.id) selectedId = null;
      renderSavedList();
    });

    el.append(img, name, del);
    el.addEventListener('click', () => {
      selectedId = sig.id;
      renderSavedList();
    });

    savedList.appendChild(el);
  }
}

function getDrawPos(e) {
  const rect = drawCanvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (drawCanvas.width / rect.width),
    y: (e.clientY - rect.top) * (drawCanvas.height / rect.height)
  };
}

let drawing = false;

drawCanvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  drawing = true;
  drawCanvas.setPointerCapture(e.pointerId);
  const p = getDrawPos(e);
  drawCtx.beginPath();
  drawCtx.moveTo(p.x, p.y);
});

drawCanvas.addEventListener('pointermove', (e) => {
  if (!drawing) return;
  e.preventDefault();
  const p = getDrawPos(e);
  drawCtx.lineTo(p.x, p.y);
  drawCtx.stroke();
});

window.addEventListener('pointerup', () => {
  drawing = false;
});

clearDraw.addEventListener('click', clearDrawCanvas);

tabDraw.addEventListener('click', () => setActiveTab('draw'));
tabType.addEventListener('click', () => setActiveTab('type'));
typeInput.addEventListener('input', renderTypePreview);

saveSig.addEventListener('click', () => {
  const url = activeSignatureDataUrl();
  if (!url) {
    alert('Draw or type a signature first.');
    return;
  }

  const name = sigName.value.trim() || `Signature ${signatures.length + 1}`;
  const sig = { id: generateId(), name, dataUrl: url };

  signatures.push(sig);
  selectedId = sig.id;
  sigName.value = '';
  renderSavedList();
});

useSelectedSig.addEventListener('click', () => {
  let url = null;

  if (selectedId) {
    const sig = signatures.find(s => s.id === selectedId);
    if (sig) url = sig.dataUrl;
  }

  if (!url) {
    url = activeSignatureDataUrl();
  }

  if (!url) {
    alert('Select a saved signature or create a new one.');
    return;
  }

  finish(url);
});

closeModal.addEventListener('click', () => finish(null));

export function requestSignature() {
  return new Promise((resolve) => {
    pendingResolve = resolve;
    selectedId = null;
    setActiveTab('draw');
    clearDrawCanvas();
    typeInput.value = '';
    renderTypePreview();
    renderSavedList();
    show();
  });
}