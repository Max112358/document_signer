import type { PDFDocumentProxy } from "pdfjs-dist";
import { openPdf, renderPage, buildSignedPdf, toPdfRect } from "./pdf";
import { SignatureModal } from "./signature-modal";
import { downloadBlob, fitImage } from "./utils";
import type { Placement, Rect } from "./types";

interface Point {
  x: number;
  y: number;
}

type Handle = "nw" | "ne" | "sw" | "se";
type DragMode = "create" | "resize" | "move";

interface DragState {
  mode: DragMode;
  start: Point;
  originalRect: Rect;
  anchor?: Point;
  handle?: Handle;
  offset?: Point;
}

const HANDLE_HIT = 10;

export class App {
  private pdfInput = document.getElementById("pdfInput") as HTMLInputElement;
  private prevPageBtn = document.getElementById(
    "prevPage",
  ) as HTMLButtonElement;
  private nextPageBtn = document.getElementById(
    "nextPage",
  ) as HTMLButtonElement;
  private pageInfo = document.getElementById("pageInfo") as HTMLSpanElement;
  private clearSelectionBtn = document.getElementById(
    "clearSelection",
  ) as HTMLButtonElement;
  private signBtn = document.getElementById("signBtn") as HTMLButtonElement;
  private downloadBtn = document.getElementById(
    "downloadBtn",
  ) as HTMLButtonElement;
  private cryptoToggle = document.getElementById(
    "cryptoToggle",
  ) as HTMLInputElement;
  private manageSigsBtn = document.getElementById(
    "manageSigsBtn",
  ) as HTMLButtonElement;
  private identityLabel = document.getElementById(
    "identityLabel",
  ) as HTMLSpanElement;

  private pdfCanvas = document.getElementById("pdfCanvas") as HTMLCanvasElement;
  private overlayCanvas = document.getElementById(
    "overlayCanvas",
  ) as HTMLCanvasElement;
  private overlayCtx = this.overlayCanvas.getContext("2d")!;

  private modal = new SignatureModal();

  private pdfDoc: PDFDocumentProxy | null = null;
  private pdfBytes: Uint8Array | null = null;
  private numPages = 0;
  private currentPage = 1;
  private pageSize: {
    pdfW: number;
    pdfH: number;
    canvasW: number;
    canvasH: number;
  } | null = null;

  private placements: Placement[] = [];
  private selection: Rect | null = null;
  private drag: DragState | null = null;

  private useCrypto = false;

  constructor() {
    this.bindEvents();
    this.updateUI();
    this.updateIdentityLabel();
  }

  private bindEvents() {
    this.overlayCanvas.addEventListener("pointerdown", this.onPointerDown);
    this.overlayCanvas.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);

    this.clearSelectionBtn.addEventListener("click", () => {
      this.selection = null;
      this.renderOverlay();
      this.updateUI();
    });

    this.signBtn.addEventListener("click", () => this.openSignModal());
    this.manageSigsBtn.addEventListener("click", async () => {
      await this.modal.requestSignature();
      this.updateIdentityLabel();
    });

    this.downloadBtn.addEventListener("click", () => this.download());

    this.prevPageBtn.addEventListener("click", () =>
      this.gotoPage(this.currentPage - 1),
    );
    this.nextPageBtn.addEventListener("click", () =>
      this.gotoPage(this.currentPage + 1),
    );

    this.pdfInput.addEventListener("change", async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;

      try {
        const doc = await openPdf(file);
        this.pdfDoc = doc.doc;
        this.pdfBytes = doc.bytes;
        this.numPages = doc.numPages;
        this.currentPage = 1;
        this.placements = [];
        this.selection = null;

        await this.renderCurrentPage();
        this.updateUI();
        this.updatePageButtons();
      } catch (err: any) {
        alert("Could not load PDF: " + (err.message || err));
      }
    });

    this.cryptoToggle.addEventListener("change", () => {
      this.useCrypto = this.cryptoToggle.checked;
      this.updateIdentityLabel();
    });
  }

  private async gotoPage(page: number) {
    if (!this.pdfDoc || page < 1 || page > this.numPages) return;
    this.currentPage = page;
    this.selection = null;
    await this.renderCurrentPage();
    this.updatePageButtons();
    this.updateUI();
  }

  private async renderCurrentPage() {
    if (!this.pdfDoc) return;

    this.pageSize = await renderPage(
      this.pdfDoc,
      this.currentPage,
      this.pdfCanvas,
    );
    this.overlayCanvas.width = this.pageSize.canvasW;
    this.overlayCanvas.height = this.pageSize.canvasH;

    this.pageInfo.textContent = `Page ${this.currentPage} of ${this.numPages}`;
    this.renderOverlay();
  }

  private getOverlayPos(e: PointerEvent): Point {
    const rect = this.overlayCanvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (this.overlayCanvas.width / rect.width),
      y: (e.clientY - rect.top) * (this.overlayCanvas.height / rect.height),
    };
  }

  private onPointerDown = (e: PointerEvent) => {
    if (!this.pageSize) return;

    const p = this.getOverlayPos(e);

    if (this.selection) {
      const handle = this.getHandleAt(p, this.selection);
      if (handle) {
        const anchor = this.getOppositeCorner(handle, this.selection);
        this.drag = {
          mode: "resize",
          start: p,
          originalRect: { ...this.selection },
          handle,
          anchor,
        };
        return;
      }

      if (this.pointInRect(p, this.selection)) {
        this.drag = {
          mode: "move",
          start: p,
          originalRect: { ...this.selection },
          offset: {
            x: p.x - this.selection.x,
            y: p.y - this.selection.y,
          },
        };
        return;
      }
    }

    this.drag = {
      mode: "create",
      start: p,
      originalRect: { x: 0, y: 0, w: 0, h: 0 },
    };
    this.selection = null;
    this.renderOverlay();
    this.updateUI();
  };

  private onPointerMove = (e: PointerEvent) => {
    const p = this.getOverlayPos(e);

    if (!this.drag) {
      this.updateCursor(p);
      return;
    }

    e.preventDefault();

    if (this.drag.mode === "create") {
      this.selection = this.rectFromPoints(this.drag.start, p);
    } else if (this.drag.mode === "resize" && this.drag.anchor) {
      this.selection = this.rectFromPoints(this.drag.anchor, p);
    } else if (this.drag.mode === "move" && this.drag.offset) {
      this.selection = {
        x: p.x - this.drag.offset.x,
        y: p.y - this.drag.offset.y,
        w: this.drag.originalRect.w,
        h: this.drag.originalRect.h,
      };
    }

    this.selection = this.clampRect(this.selection);
    this.renderOverlay();
  };

  private onPointerUp = (e: PointerEvent) => {
    if (!this.drag) return;

    const p = this.getOverlayPos(e);
    const mode = this.drag.mode;
    const start = this.drag.start;
    this.drag = null;

    if (mode === "move" && this.distance(start, p) < 5) {
      this.openSignModal();
      return;
    }

    if (mode === "create") {
      if (this.selection && this.selection.w > 10 && this.selection.h > 10) {
        this.openSignModal();
      } else {
        this.selection = null;
        this.renderOverlay();
      }
    }

    this.updateUI();
  };

  private rectFromPoints(a: Point, b: Point): Rect {
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.abs(a.x - b.x),
      h: Math.abs(a.y - b.y),
    };
  }

  private clampRect(rect: Rect | null): Rect | null {
    if (!rect || !this.pageSize) return rect;
    const { canvasW, canvasH } = this.pageSize;
    let { x, y, w, h } = rect;

    if (x < 0) {
      x = 0;
    }
    if (y < 0) {
      y = 0;
    }
    if (x + w > canvasW) {
      w = canvasW - x;
    }
    if (y + h > canvasH) {
      h = canvasH - y;
    }

    return { x, y, w: Math.max(0, w), h: Math.max(0, h) };
  }

  private getHandleAt(p: Point, rect: Rect): Handle | null {
    const corners: { name: Handle; x: number; y: number }[] = [
      { name: "nw", x: rect.x, y: rect.y },
      { name: "ne", x: rect.x + rect.w, y: rect.y },
      { name: "sw", x: rect.x, y: rect.y + rect.h },
      { name: "se", x: rect.x + rect.w, y: rect.y + rect.h },
    ];

    for (const c of corners) {
      if (
        Math.abs(p.x - c.x) <= HANDLE_HIT &&
        Math.abs(p.y - c.y) <= HANDLE_HIT
      ) {
        return c.name;
      }
    }
    return null;
  }

  private getOppositeCorner(handle: Handle, rect: Rect): Point {
    switch (handle) {
      case "nw":
        return { x: rect.x + rect.w, y: rect.y + rect.h };
      case "ne":
        return { x: rect.x, y: rect.y + rect.h };
      case "sw":
        return { x: rect.x + rect.w, y: rect.y };
      case "se":
        return { x: rect.x, y: rect.y };
    }
  }

  private pointInRect(p: Point, rect: Rect): boolean {
    return (
      p.x >= rect.x &&
      p.x <= rect.x + rect.w &&
      p.y >= rect.y &&
      p.y <= rect.y + rect.h
    );
  }

  private distance(a: Point, b: Point): number {
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  private updateCursor(p: Point) {
    if (!this.selection) {
      this.overlayCanvas.style.cursor = "crosshair";
      return;
    }

    if (this.getHandleAt(p, this.selection)) {
      this.overlayCanvas.style.cursor = "nwse-resize";
      return;
    }

    if (this.pointInRect(p, this.selection)) {
      this.overlayCanvas.style.cursor = "move";
      return;
    }

    this.overlayCanvas.style.cursor = "crosshair";
  }

  private drawSelection(ctx: CanvasRenderingContext2D, rect: Rect) {
    ctx.fillStyle = "rgba(96, 165, 250, 0.2)";
    ctx.strokeStyle = "#60a5fa";
    ctx.lineWidth = 2;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
  }

  private drawHandles(ctx: CanvasRenderingContext2D, rect: Rect) {
    const size = 8;
    ctx.fillStyle = "#fff";
    ctx.strokeStyle = "#3b82f6";
    ctx.lineWidth = 1.5;

    const pts = [
      [rect.x, rect.y],
      [rect.x + rect.w, rect.y],
      [rect.x, rect.y + rect.h],
      [rect.x + rect.w, rect.y + rect.h],
    ];

    for (const [x, y] of pts) {
      ctx.fillRect(x - size / 2, y - size / 2, size, size);
      ctx.strokeRect(x - size / 2, y - size / 2, size, size);
    }
  }

  private renderOverlay() {
    const ctx = this.overlayCtx;
    ctx.clearRect(0, 0, this.overlayCanvas.width, this.overlayCanvas.height);

    for (const pl of this.placements.filter(
      (p) => p.page === this.currentPage,
    )) {
      const img = new Image();
      img.onload = () => {
        ctx.drawImage(img, pl.rect.x, pl.rect.y, pl.rect.w, pl.rect.h);
      };
      img.src = pl.dataUrl;
    }

    if (this.selection) {
      this.drawSelection(ctx, this.selection);
      this.drawHandles(ctx, this.selection);
    }
  }

  private async openSignModal() {
    if (!this.selection || !this.pageSize) return;

    if (this.useCrypto && !this.modal.getIdentity()) {
      alert(
        "Create or import a digital identity via Signature vault before using a digital signature.",
      );
      return;
    }

    const aspectRatio = this.selection.w / this.selection.h;
    const dataUrl = await this.modal.requestSignature(aspectRatio);
    if (dataUrl) {
      this.placeSignature(dataUrl);
      this.updateIdentityLabel();
    }
  }

  private placeSignature(dataUrl: string) {
    if (!this.selection || !this.pageSize || !this.pdfBytes) return;

    const pdfRect = toPdfRect(
      this.selection,
      this.pageSize.pdfW,
      this.pageSize.pdfH,
      this.pageSize.canvasW,
      this.pageSize.canvasH,
    );

    const img = new Image();
    img.onload = () => {
      const fit = fitImage(
        img.naturalWidth,
        img.naturalHeight,
        this.selection!.w,
        this.selection!.h,
      );
      this.placements.push({
        page: this.currentPage,
        dataUrl,
        rect: {
          x: this.selection!.x + fit.x,
          y: this.selection!.y + fit.y,
          w: fit.w,
          h: fit.h,
        },
        pdfRect,
        crypto: this.useCrypto,
      });

      this.selection = null;
      this.renderOverlay();
      this.updateUI();
    };
    img.src = dataUrl;
  }

  private async download() {
    if (!this.pdfBytes || this.placements.length === 0) return;

    try {
      const bytes = await buildSignedPdf(
        this.pdfBytes,
        this.placements,
        this.modal.getIdentity(),
      );

      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;

      const blob = new Blob([buffer], { type: "application/pdf" });
      downloadBlob(blob, "signed.pdf");
    } catch (err: any) {
      alert("Could not build PDF: " + (err.message || err));
    }
  }

  private updateUI() {
    this.clearSelectionBtn.disabled = !this.selection;
    this.signBtn.disabled = !this.selection;
    this.downloadBtn.disabled = this.placements.length === 0;
  }

  private updatePageButtons() {
    this.prevPageBtn.disabled = this.currentPage <= 1;
    this.nextPageBtn.disabled = this.currentPage >= this.numPages;
  }

  private updateIdentityLabel() {
    const identity = this.modal.getIdentity();
    this.identityLabel.classList.remove("warning");

    if (this.useCrypto && identity) {
      this.identityLabel.textContent = `Signing as ${identity.username}`;
    } else if (this.useCrypto && !identity) {
      this.identityLabel.textContent =
        "No identity — create one in Signature vault";
      this.identityLabel.classList.add("warning");
    } else {
      this.identityLabel.textContent = "";
    }
  }
}
