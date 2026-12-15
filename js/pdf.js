import { RENDER_SCALE } from "./constants.js";
import { dataUrlToBytes } from "./utils.js";

const pdfjsLib = window.pdfjsLib;
const PDFLib = window.PDFLib;

export async function openPdf(file) {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  // Pass a copy to PDF.js so the original bytes stay intact for pdf-lib.
  const pdf = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;

  return { bytes, pdf, numPages: pdf.numPages };
}

export async function renderPage(pdfDoc, pageNum, canvas) {
  const page = await pdfDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: RENDER_SCALE });

  canvas.width = viewport.width;
  canvas.height = viewport.height;

  await page.render({ canvasContext: canvas.getContext("2d"), viewport })
    .promise;

  return {
    pdfWidth: viewport.width / RENDER_SCALE,
    pdfHeight: viewport.height / RENDER_SCALE,
    canvasWidth: viewport.width,
    canvasHeight: viewport.height,
  };
}

export async function buildSignedPdf(bytes, placements) {
  const libPdf = await PDFLib.PDFDocument.load(bytes);
  const imageCache = new Map();

  for (const pl of placements) {
    const pageIndex = pl.page - 1;
    if (pageIndex < 0 || pageIndex >= libPdf.getPageCount()) {
      continue;
    }

    let image = imageCache.get(pl.dataUrl);
    if (!image) {
      image = await libPdf.embedPng(dataUrlToBytes(pl.dataUrl));
      imageCache.set(pl.dataUrl, image);
    }

    libPdf.getPage(pageIndex).drawImage(image, {
      x: pl.pdf.x,
      y: pl.pdf.y,
      width: pl.pdf.w,
      height: pl.pdf.h,
    });
  }

  return libPdf.save();
}
