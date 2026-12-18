import {
  PDFDocument,
  PDFName,
  PDFDict,
  PDFArray,
  PDFNumber,
  PDFHexString,
  PDFString,
  StandardFonts,
  rgb,
} from "pdf-lib";
import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { RENDER_SCALE } from "./constants";
import { createPdfSigner } from "./crypto";
import { dataUrlToBytes, fitImage } from "./utils";
import type { CryptoIdentity, Placement, Rect } from "./types";

const CONTENT_MARKER_PREFIX = "504446534947";

export async function openPdf(file: File): Promise<{
  bytes: Uint8Array;
  doc: PDFDocumentProxy;
  numPages: number;
}> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
  return { bytes, doc, numPages: doc.numPages };
}

export async function renderPage(
  doc: PDFDocumentProxy,
  pageNum: number,
  canvas: HTMLCanvasElement,
  scale = RENDER_SCALE,
) {
  const page = await doc.getPage(pageNum);
  const viewport = page.getViewport({ scale });

  canvas.width = viewport.width;
  canvas.height = viewport.height;

  await page.render({ canvasContext: canvas.getContext("2d")!, viewport })
    .promise;

  return {
    pdfW: viewport.width / scale,
    pdfH: viewport.height / scale,
    canvasW: viewport.width,
    canvasH: viewport.height,
  };
}

export function toPdfRect(
  canvasRect: Rect,
  pdfW: number,
  pdfH: number,
  canvasW: number,
  canvasH: number,
): Rect {
  const sx = pdfW / canvasW;
  const sy = pdfH / canvasH;
  return {
    x: canvasRect.x * sx,
    y: pdfH - (canvasRect.y + canvasRect.h) * sy,
    w: canvasRect.w * sx,
    h: canvasRect.h * sy,
  };
}

export async function buildSignedPdf(
  bytes: Uint8Array,
  placements: Placement[],
  identity: CryptoIdentity | null,
): Promise<Uint8Array> {
  const libPdf = await PDFDocument.load(bytes);
  const imageCache = new Map<string, any>();

  const hasCrypto = placements.some((p) => p.crypto);
  const date = new Date();
  const font = await libPdf.embedStandardFont(StandardFonts.Helvetica);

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

    const rect = pl.pdfRect;

    if (pl.crypto && identity) {
      const margin = 2;
      const imageMaxW = Math.max(1, rect.w * 0.4);
      const imageMaxH = Math.max(1, rect.h - margin * 2);
      const fit = fitImage(image.width, image.height, imageMaxW, imageMaxH);

      const imageX = rect.x + margin;
      const imageY = rect.y + (rect.h - fit.h) / 2;

      libPdf.getPage(pageIndex).drawImage(image, {
        x: imageX,
        y: imageY,
        width: fit.w,
        height: fit.h,
      });

      const fontSize = Math.min(12, Math.max(8, (rect.h - margin * 2) / 3));
      const lineHeight = fontSize * 1.2;
      const textX = imageX + fit.w + margin * 2;
      const topY = rect.y + rect.h - margin - fontSize;

      libPdf.getPage(pageIndex).drawText("Digitally signed by", {
        x: textX,
        y: topY,
        size: fontSize,
        font,
        color: rgb(0, 0, 0),
      });
      libPdf.getPage(pageIndex).drawText(identity.username, {
        x: textX,
        y: topY - lineHeight,
        size: fontSize,
        font,
        color: rgb(0, 0, 0),
      });
      libPdf.getPage(pageIndex).drawText(`Date: ${date.toLocaleDateString()}`, {
        x: textX,
        y: topY - lineHeight * 2,
        size: fontSize,
        font,
        color: rgb(0, 0, 0),
      });
    } else {
      const fit = fitImage(image.width, image.height, rect.w, rect.h);
      libPdf.getPage(pageIndex).drawImage(image, {
        x: rect.x + fit.x,
        y: rect.y + fit.y,
        width: fit.w,
        height: fit.h,
      });
    }
  }

  const visualBytes = await libPdf.save({ useObjectStreams: false });

  if (hasCrypto) {
    if (!identity) {
      throw new Error(
        "A digital identity is required for cryptographic signing.",
      );
    }
    const cryptoPage = placements.find((p) => p.crypto)!.page - 1;
    return signPdf(visualBytes, identity, cryptoPage);
  }

  return visualBytes;
}

async function signPdf(
  visualBytes: Uint8Array,
  identity: CryptoIdentity,
  pageIndex: number,
): Promise<Uint8Array> {
  const signer = createPdfSigner(identity);
  const template = await getByteRangeTemplate();

  let reserve = 4096;
  const maxReserve = 65536;

  while (true) {
    const doc = await PDFDocument.load(visualBytes);
    addSignatureField(doc, identity, pageIndex, reserve);

    const placeholderBytes = await doc.save({ useObjectStreams: false });
    const contentsPos = findContentsPlaceholder(placeholderBytes, reserve);
    if (!contentsPos) {
      throw new Error("Contents placeholder not found in signed PDF.");
    }
    const { start, end } = contentsPos;

    const ranges: [number, number, number, number] = [
      0,
      start,
      end,
      placeholderBytes.length - end,
    ];

    const patched = patchByteRange(placeholderBytes, ranges, template);

    const dataToSign = concatUint8Arrays(
      patched.slice(0, start),
      patched.slice(end),
    );
    const signature = await signer(dataToSign);

    if (signature.length > reserve) {
      if (reserve >= maxReserve) {
        throw new Error("Digital signature exceeds maximum reserved size.");
      }
      reserve *= 2;
      continue;
    }

    return insertSignedContents(patched, start, end, signature, reserve);
  }
}

async function getByteRangeTemplate(): Promise<string> {
  const doc = await PDFDocument.create();
  const ctx = doc.context;

  const sigDict = PDFDict.withContext(ctx);
  sigDict.set(PDFName.of("Type"), PDFName.of("Sig"));
  sigDict.set(PDFName.of("Filter"), PDFName.of("Adobe.PPKLite"));
  sigDict.set(PDFName.of("SubFilter"), PDFName.of("adbe.pkcs7.detached"));
  sigDict.set(PDFName.of("ByteRange"), byteRangePlaceholder(ctx));
  sigDict.set(PDFName.of("Contents"), PDFHexString.of("00"));
  const sigRef = ctx.register(sigDict);

  const widget = PDFDict.withContext(ctx);
  widget.set(PDFName.of("Type"), PDFName.of("Annot"));
  widget.set(PDFName.of("Subtype"), PDFName.of("Widget"));
  widget.set(PDFName.of("FT"), PDFName.of("Sig"));
  widget.set(PDFName.of("T"), PDFString.of("TemplateSig"));
  const rect = PDFArray.withContext(ctx);
  rect.push(PDFNumber.of(0));
  rect.push(PDFNumber.of(0));
  rect.push(PDFNumber.of(0));
  rect.push(PDFNumber.of(0));
  widget.set(PDFName.of("Rect"), rect);
  widget.set(PDFName.of("V"), sigRef);
  widget.set(PDFName.of("F"), PDFNumber.of(2));
  const widgetRef = ctx.register(widget);

  const fields = PDFArray.withContext(ctx);
  fields.push(widgetRef);
  const acroForm = PDFDict.withContext(ctx);
  acroForm.set(PDFName.of("Fields"), fields);
  acroForm.set(PDFName.of("SigFlags"), PDFNumber.of(3));
  const acroRef = ctx.register(acroForm);

  doc.catalog.set(PDFName.of("AcroForm"), acroRef);

  const page = doc.addPage();
  let annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (!annots) {
    annots = PDFArray.withContext(ctx);
    page.node.set(PDFName.of("Annots"), annots);
  }
  annots.push(widgetRef);

  const bytes = await doc.save({ useObjectStreams: false });
  const text = latin1Decode(bytes);
  const start = text.indexOf("/ByteRange");
  const open = text.indexOf("[", start);
  const close = text.indexOf("]", open);
  if (start === -1 || open === -1 || close === -1) {
    throw new Error("Unable to determine ByteRange placeholder format.");
  }
  return text.slice(start, close + 1);
}

function byteRangePlaceholder(ctx: any): PDFArray {
  const arr = PDFArray.withContext(ctx);
  arr.push(PDFNumber.of(9999999999));
  arr.push(PDFNumber.of(9999999999));
  arr.push(PDFNumber.of(9999999999));
  arr.push(PDFNumber.of(9999999999));
  return arr;
}

function contentsPlaceholder(_ctx: any, reserve: number): PDFHexString {
  const marker = CONTENT_MARKER_PREFIX.padEnd(reserve * 2, "0");
  return PDFHexString.of(marker);
}

function addSignatureField(
  pdf: PDFDocument,
  identity: CryptoIdentity,
  pageIndex: number,
  reserve: number,
): void {
  const ctx = pdf.context;
  const catalog = pdf.catalog;

  let acroForm = catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  if (!acroForm) {
    acroForm = PDFDict.withContext(ctx);
    catalog.set(PDFName.of("AcroForm"), acroForm);
  }

  let fields = acroForm.lookupMaybe(PDFName.of("Fields"), PDFArray);
  if (!fields) {
    fields = PDFArray.withContext(ctx);
    acroForm.set(PDFName.of("Fields"), fields);
  }
  acroForm.set(PDFName.of("SigFlags"), PDFNumber.of(3));

  const page = pdf.getPage(pageIndex);

  const sigDict = PDFDict.withContext(ctx);
  sigDict.set(PDFName.of("Type"), PDFName.of("Sig"));
  sigDict.set(PDFName.of("Filter"), PDFName.of("Adobe.PPKLite"));
  sigDict.set(PDFName.of("SubFilter"), PDFName.of("adbe.pkcs7.detached"));
  sigDict.set(PDFName.of("ByteRange"), byteRangePlaceholder(ctx));
  sigDict.set(PDFName.of("Contents"), contentsPlaceholder(ctx, reserve));
  sigDict.set(
    PDFName.of("Reason"),
    PDFString.of("Digitally signed using PDF Signer"),
  );
  sigDict.set(PDFName.of("Location"), PDFString.of(""));
  sigDict.set(PDFName.of("ContactInfo"), PDFString.of(""));
  sigDict.set(PDFName.of("M"), PDFString.of(formatPdfDate(new Date())));
  sigDict.set(PDFName.of("Name"), PDFString.of(identity.username));

  const widget = PDFDict.withContext(ctx);
  widget.set(PDFName.of("Type"), PDFName.of("Annot"));
  widget.set(PDFName.of("Subtype"), PDFName.of("Widget"));
  widget.set(PDFName.of("FT"), PDFName.of("Sig"));
  widget.set(PDFName.of("T"), PDFString.of("Signature1"));

  const rect = PDFArray.withContext(ctx);
  rect.push(PDFNumber.of(0));
  rect.push(PDFNumber.of(0));
  rect.push(PDFNumber.of(0));
  rect.push(PDFNumber.of(0));
  widget.set(PDFName.of("Rect"), rect);
  widget.set(PDFName.of("F"), PDFNumber.of(2));

  const sigRef = ctx.register(sigDict);
  widget.set(PDFName.of("V"), sigRef);

  const pageRef = ctx.getObjectRef(page.node);
  if (!pageRef) {
    throw new Error(
      "Could not determine the page reference for the signature widget.",
    );
  }
  widget.set(PDFName.of("P"), pageRef);

  const widgetRef = ctx.register(widget);
  fields.push(widgetRef);

  let annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (!annots) {
    annots = PDFArray.withContext(ctx);
    page.node.set(PDFName.of("Annots"), annots);
  }
  annots.push(widgetRef);
}

function formatPdfDate(d: Date): string {
  const pad2 = (n: number) => n.toString().padStart(2, "0");
  return `D:${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(
    d.getUTCDate(),
  )}${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(
    d.getUTCSeconds(),
  )}Z`;
}

function patchByteRange(
  bytes: Uint8Array,
  ranges: [number, number, number, number],
  template: string,
): Uint8Array {
  const needle = encodeAscii(template);
  const idx = indexOfBytes(bytes, needle);
  if (idx < 0)
    throw new Error("ByteRange placeholder not found in PDF output.");

  let replacement = template;
  for (const r of ranges) {
    replacement = replacement.replace("9999999999", pad10(r));
  }
  if (replacement.length !== template.length) {
    throw new Error("ByteRange replacement length mismatch.");
  }

  const out = bytes.slice();
  out.set(encodeAscii(replacement), idx);
  return out;
}

function findContentsPlaceholder(
  bytes: Uint8Array,
  reserve: number,
): { start: number; end: number } | null {
  const marker = CONTENT_MARKER_PREFIX.padEnd(reserve * 2, "0");
  const needle = encodeAscii(`/Contents <${marker}>`);
  const idx = indexOfBytes(bytes, needle);
  if (idx < 0) return null;

  const start = idx + "/Contents ".length;
  const end = start + marker.length + 2;
  return { start, end };
}

function insertSignedContents(
  bytes: Uint8Array,
  start: number,
  end: number,
  signature: Uint8Array,
  reserve: number,
): Uint8Array {
  const hex = bytesToHex(signature).toUpperCase();
  if (hex.length > reserve * 2) {
    throw new Error("Signature does not fit in reserved Contents space.");
  }
  const padded = hex.padEnd(reserve * 2, "0");
  return concatUint8Arrays(
    bytes.slice(0, start),
    encodeAscii(`<${padded}>`),
    bytes.slice(end),
  );
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function pad10(n: number): string {
  return n.toString().padStart(10, "0");
}

function encodeAscii(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i);
  }
  return out;
}

function latin1Decode(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => String.fromCharCode(b)).join("");
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function concatUint8Arrays(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}
