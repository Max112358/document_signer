import { openPdf, renderPage, buildSignedPdf } from "./pdf.js";
import { requestSignature } from "./signature.js";
import { fitImage, downloadBlob } from "./utils.js";
import { RENDER_SCALE } from "./constants.js";

const pdfInput = document.getElementById("pdfInput");
const prevPage = document.getElementById("prevPage");
const nextPage = document.getElementById("nextPage");
const pageInfo = document.getElementById("pageInfo");
const clearSelectionBtn = document.getElementById("clearSelection");
const signBtn = document.getElementById("signBtn");
const downloadBtn = document.getElementById("downloadBtn");

const pdfCanvas = document.getElementById("pdfCanvas");
const overlayCanvas = document.getElementById("overlayCanvas");
const overlayCtx = overlayCanvas.getContext("2d");

let pdfDoc = null;
let pdfBytes = null;
let numPages = 0;
let currentPage = 1;
let pagePdfWidth = 0;
let pagePdfHeight = 0;

let isSelecting = false;
let selectionStart = { x: 0, y: 0 };
let selection = null;
let placements = [];

function updateUI() {
  clearSelectionBtn.disabled = !selection;
  signBtn.disabled = !selection;
  downloadBtn.disabled = placements.length === 0;
}

function updatePageButtons() {
  prevPage.disabled = currentPage <= 1;
  nextPage.disabled = currentPage >= numPages;
}

function toPdfRect(canvasRect) {
  return {
    x: canvasRect.x / RENDER_SCALE,
    y:
      (pagePdfHeight * RENDER_SCALE - (canvasRect.y + canvasRect.h)) /
      RENDER_SCALE,
    w: canvasRect.w / RENDER_SCALE,
    h: canvasRect.h / RENDER_SCALE,
  };
}

function getOverlayPos(e) {
  const rect = overlayCanvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (overlayCanvas.width / rect.width),
    y: (e.clientY - rect.top) * (overlayCanvas.height / rect.height),
  };
}

function drawSelection(ctx, rect) {
  ctx.fillStyle = "rgba(96, 165, 250, 0.2)";
  ctx.strokeStyle = "#60a5fa";
  ctx.lineWidth = 2;
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
  ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
}

function renderOverlay() {
  overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

  for (const pl of placements.filter((p) => p.page === currentPage)) {
    const img = new Image();
    img.onload = () => {
      overlayCtx.drawImage(img, pl.x, pl.y, pl.w, pl.h);
    };
    img.src = pl.dataUrl;
  }

  if (selection) {
    drawSelection(overlayCtx, selection);
  }
}

async function renderCurrentPage() {
  if (!pdfDoc) return;

  const info = await renderPage(pdfDoc, currentPage, pdfCanvas);
  pagePdfWidth = info.pdfWidth;
  pagePdfHeight = info.pdfHeight;

  overlayCanvas.width = info.canvasWidth;
  overlayCanvas.height = info.canvasHeight;

  pageInfo.textContent = `Page ${currentPage} of ${numPages}`;
  renderOverlay();
}

function openSignModal() {
  if (!selection) return;

  requestSignature().then((dataUrl) => {
    if (dataUrl) {
      placeSignature(dataUrl);
    }
  });
}

function placeSignature(dataUrl) {
  if (!selection) return;

  const img = new Image();
  img.onload = () => {
    const pdfRect = toPdfRect(selection);
    const pixelFit = fitImage(
      img.naturalWidth,
      img.naturalHeight,
      selection.w,
      selection.h,
    );
    const pdfFit = fitImage(
      img.naturalWidth,
      img.naturalHeight,
      pdfRect.w,
      pdfRect.h,
    );

    placements.push({
      page: currentPage,
      dataUrl,
      x: selection.x + pixelFit.x,
      y: selection.y + pixelFit.y,
      w: pixelFit.w,
      h: pixelFit.h,
      pdf: {
        x: pdfRect.x + pdfFit.x,
        y: pdfRect.y + pdfFit.y,
        w: pdfFit.w,
        h: pdfFit.h,
      },
    });

    selection = null;
    updateUI();
    renderOverlay();
  };

  img.src = dataUrl;
}

function startSelect(e) {
  e.preventDefault();
  const p = getOverlayPos(e);

  if (
    selection &&
    p.x >= selection.x &&
    p.x <= selection.x + selection.w &&
    p.y >= selection.y &&
    p.y <= selection.y + selection.h
  ) {
    openSignModal();
    return;
  }

  isSelecting = true;
  selectionStart = p;
  selection = null;
  renderOverlay();
}

function moveSelect(e) {
  if (!isSelecting) return;
  e.preventDefault();

  const p = getOverlayPos(e);
  selection = {
    x: Math.min(selectionStart.x, p.x),
    y: Math.min(selectionStart.y, p.y),
    w: Math.abs(p.x - selectionStart.x),
    h: Math.abs(p.y - selectionStart.y),
  };

  renderOverlay();
}

function endSelect() {
  if (!isSelecting) return;
  isSelecting = false;

  if (selection && selection.w > 10 && selection.h > 10) {
    openSignModal();
  } else {
    selection = null;
    renderOverlay();
  }

  updateUI();
}

overlayCanvas.addEventListener("pointerdown", startSelect);
overlayCanvas.addEventListener("pointermove", moveSelect);
overlayCanvas.addEventListener("pointerup", endSelect);

clearSelectionBtn.addEventListener("click", () => {
  selection = null;
  renderOverlay();
  updateUI();
});

signBtn.addEventListener("click", openSignModal);

prevPage.addEventListener("click", async () => {
  if (currentPage > 1) {
    currentPage--;
    await renderCurrentPage();
    updatePageButtons();
  }
});

nextPage.addEventListener("click", async () => {
  if (currentPage < numPages) {
    currentPage++;
    await renderCurrentPage();
    updatePageButtons();
  }
});

pdfInput.addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const doc = await openPdf(file);
    pdfDoc = doc.pdf;
    pdfBytes = doc.bytes;
    numPages = doc.numPages;
    currentPage = 1;
    placements = [];
    selection = null;

    await renderCurrentPage();
    updateUI();
    updatePageButtons();
  } catch (err) {
    alert("Could not load PDF: " + err.message);
  }
});

downloadBtn.addEventListener("click", async () => {
  if (!pdfBytes || placements.length === 0) return;

  try {
    const bytes = await buildSignedPdf(pdfBytes, placements);
    const blob = new Blob([bytes], { type: "application/pdf" });
    downloadBlob(blob, "signed.pdf");
  } catch (err) {
    alert("Could not build PDF: " + err.message);
  }
});

updateUI();
