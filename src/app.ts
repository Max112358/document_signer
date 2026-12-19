import type { PDFDocumentProxy } from "pdfjs-dist";
import { openPdf, renderPage, buildSignedPdf, toPdfRect } from "./pdf";
import { SignatureModal } from "./signature-modal";
import { downloadBlob, fitImage, generateId } from "./utils";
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
  placementId?: string;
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
  private lockBtn = document.getElementById("lockBtn") as HTMLButtonElement;
  private lockStatus = document.getElementById("lockStatus") as HTMLSpanElement;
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
  private selectedPlacementId: string | null = null;
  private drag: DragState | null = null;

  private isLocked = false;
  private signedBytes: Uint8Array | null = null;

  constructor() {
    this.bindEvents();
    this.updateUI();
    this.updateIdentityLabel();
  }

  private bindEvents() {
    this.overlayCanvas.addEventListener("pointerdown", this.onPointerDown);
    this.overlayCanvas.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("pointerup", this.onPointerUp);
    this.overlayCanvas.addEventListener("dblclick", this.onDoubleClick);

    this.clearSelectionBtn.addEventListener("click", () => this.clear());

    this.signBtn.addEventListener("click", () => this.openSignModal());
    this.manageSigsBtn.addEventListener("click", async () => {
      await this.modal.requestSignature();
      this.updateIdentityLabel();
    });

    this.lockBtn.addEventListener("click", () => this.lock());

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
        this.clear();

        await this.renderCurrentPage();
        this.updateUI();
        this.updatePageButtons();
      } catch (err: any) {
        alert("Could not load PDF: " + (err.message || err));
      }
    });
  }

  private async gotoPage(page: number) {
    if (!this.pdfDoc || page < 1 || page > this.numPages) return;
    this.currentPage = page;
    this.selection = null;
    this.selectedPlacementId = null;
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

  private getOverlayPos(e: { clientX: number; clientY: number }): Point {
    const rect = this.overlayCanvas.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (this.overlayCanvas.width / rect.width),
      y: (e.clientY - rect.top) * (this.overlayCanvas.height / rect.height),
    };
  }

  private onPointerDown = (e: PointerEvent) => {
    if (!this.pageSize || this.isLocked) return;
    const p = this.getOverlayPos(e);

    if (this.selectedPlacementId) {
      const placement = this.placements.find(
        (pl) => pl.id === this.selectedPlacementId,
      );
      if (placement && placement.page === this.currentPage) {
        const handle = this.getHandleAt(p, placement.rect);
        if (handle) {
          const anchor = this.getOppositeCorner(handle, placement.rect);
          this.drag = {
            mode: "resize",
            start: p,
            originalRect: { ...placement.rect },
            handle,
            anchor,
            placementId: placement.id,
          };
          return;
        }
      }
    }

    if (this.selectedPlacementId) {
      const placement = this.placements.find(
        (pl) => pl.id === this.selectedPlacementId,
      );
      if (
        placement &&
        placement.page === this.currentPage &&
        this.pointInRect(p, placement.rect)
      ) {
        this.drag = {
          mode: "move",
          start: p,
          originalRect: { ...placement.rect },
          offset: {
            x: p.x - placement.rect.x,
            y: p.y - placement.rect.y,
          },
          placementId: placement.id,
        };
        return;
      }
    }

    const clickedPlacement = [...this.placements]
      .reverse()
      .find(
        (pl) => pl.page === this.currentPage && this.pointInRect(p, pl.rect),
      );

    if (clickedPlacement) {
      this.selectedPlacementId = clickedPlacement.id;
      this.selection = null;
      this.renderOverlay();
      this.updateUI();
      return;
    }

    this.selectedPlacementId = null;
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
      this.selection = this.clampRect(this.rectFromPoints(this.drag.start, p));
    } else if (
      this.drag.mode === "resize" &&
      this.drag.anchor &&
      this.drag.placementId
    ) {
      const placement = this.placements.find(
        (pl) => pl.id === this.drag!.placementId,
      );
      if (placement) {
        placement.rect =
          this.clampRect(this.rectFromPoints(this.drag.anchor, p)) ??
          placement.rect;
      }
    } else if (
      this.drag.mode === "move" &&
      this.drag.offset &&
      this.drag.placementId
    ) {
      const placement = this.placements.find(
        (pl) => pl.id === this.drag!.placementId,
      );
      if (placement) {
        placement.rect =
          this.clampRect({
            x: p.x - this.drag.offset.x,
            y: p.y - this.drag.offset.y,
            w: this.drag.originalRect.w,
            h: this.drag.originalRect.h,
          }) ?? placement.rect;
      }
    }

    this.renderOverlay();
  };

  private onPointerUp = () => {
    if (!this.drag) return;

    const mode = this.drag.mode;
    const placementId = this.drag.placementId;
    this.drag = null;

    if (mode === "create") {
      if (this.selection && this.selection.w > 10 && this.selection.h > 10) {
        this.openSignModal();
      } else {
        this.selection = null;
        this.renderOverlay();
      }
    } else if (placementId && this.pageSize) {
      const placement = this.placements.find((pl) => pl.id === placementId);
      if (placement) {
        placement.pdfRect = toPdfRect(
          placement.rect,
          this.pageSize.pdfW,
          this.pageSize.pdfH,
          this.pageSize.canvasW,
          this.pageSize.canvasH,
        );
      }
    }

    this.updateUI();
  };

  private onDoubleClick = async (e: MouseEvent) => {
    if (!this.pageSize || this.isLocked) return;
    const p = this.getOverlayPos(e);
    const placement = [...this.placements]
      .reverse()
      .find(
        (pl) => pl.page === this.currentPage && this.pointInRect(p, pl.rect),
      );

    if (placement) {
      this.selectedPlacementId = placement.id;
      this.selection = null;
      this.renderOverlay();
      this.updateUI();
      await this.editSignature(placement);
    }
  };

  private clear() {
    this.placements = [];
    this.selection = null;
    this.selectedPlacementId = null;
    this.isLocked = false;
    this.signedBytes = null;
    this.renderOverlay();
    this.updateUI();
  }

  private async lock() {
    if (this.isLocked || this.placements.length === 0 || !this.pdfBytes) return;

    if (this.hasCrypto()) {
      const identity = this.modal.getIdentity();
      if (!identity) {
        alert(
          "Create or import a digital identity in the Signature vault before locking a digital signature.",
        );
        return;
      }

      try {
        this.signedBytes = await buildSignedPdf(
          this.pdfBytes,
          this.placements,
          identity,
        );
      } catch (err: any) {
        alert("Could not create signed PDF: " + (err.message || err));
        return;
      }
    }

    this.isLocked = true;
    this.selection = null;
    this.selectedPlacementId = null;
    this.renderOverlay();
    this.updateUI();
  }

  private hasCrypto(): boolean {
    return this.placements.some((p) => p.crypto);
  }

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

  private updateCursor(p: Point) {
    if (this.isLocked) {
      this.overlayCanvas.style.cursor = "default";
      return;
    }

    if (this.selectedPlacementId) {
      const placement = this.placements.find(
        (pl) => pl.id === this.selectedPlacementId,
      );
      if (placement && placement.page === this.currentPage) {
        if (this.getHandleAt(p, placement.rect)) {
          this.overlayCanvas.style.cursor = "nwse-resize";
          return;
        }
        if (this.pointInRect(p, placement.rect)) {
          this.overlayCanvas.style.cursor = "move";
          return;
        }
      }
    }

    if (this.selection) {
      if (this.getHandleAt(p, this.selection)) {
        this.overlayCanvas.style.cursor = "nwse-resize";
        return;
      }
      if (this.pointInRect(p, this.selection)) {
        this.overlayCanvas.style.cursor = "move";
        return;
      }
    }

    this.overlayCanvas.style.cursor = "crosshair";
  }

  private drawSelection(
    ctx: CanvasRenderingContext2D,
    rect: Rect,
    dashed = false,
  ) {
    ctx.fillStyle = "rgba(96, 165, 250, 0.2)";
    ctx.strokeStyle = "#60a5fa";
    ctx.lineWidth = 2;
    if (dashed) {
      ctx.setLineDash([6, 4]);
    } else {
      ctx.setLineDash([]);
    }
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    ctx.setLineDash([]);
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
        const fit = fitImage(
          img.naturalWidth,
          img.naturalHeight,
          pl.rect.w,
          pl.rect.h,
        );
        const drawX = pl.rect.x + fit.x;
        const drawY = pl.rect.y + fit.y;
        ctx.drawImage(img, drawX, drawY, fit.w, fit.h);
        if (pl.crypto) {
          this.drawCryptoLabel(
            ctx,
            pl.rect,
            drawX,
            drawY,
            fit.w,
            fit.h,
            this.modal.getIdentity()?.username ?? "",
          );
        }
      };
      img.src = pl.dataUrl;
    }

    if (this.selection) {
      this.drawSelection(ctx, this.selection);
      this.drawHandles(ctx, this.selection);
    }

    if (this.selectedPlacementId && !this.isLocked) {
      const placement = this.placements.find(
        (pl) => pl.id === this.selectedPlacementId,
      );
      if (placement && placement.page === this.currentPage) {
        this.drawSelection(ctx, placement.rect, true);
        this.drawHandles(ctx, placement.rect);
      }
    }
  }

  private drawCryptoLabel(
    ctx: CanvasRenderingContext2D,
    rect: Rect,
    imgX: number,
    _imgY: number,
    imgW: number,
    _imgH: number,
    username: string,
  ) {
    const date = new Date().toLocaleDateString();
    const margin = 4;
    const fontSize = Math.min(14, Math.max(8, rect.h / 4));
    const lineHeight = fontSize * 1.25;
    const textX = imgX + imgW + margin;
    const topY = rect.y + margin;

    ctx.font = `${fontSize}px sans-serif`;
    ctx.textBaseline = "top";
    ctx.fillStyle = "#000";

    const lines = ["Digitally signed by", username, `Date: ${date}`];
    lines.forEach((line, i) => {
      ctx.fillText(line, textX, topY + i * lineHeight);
    });
  }

  private async openSignModal() {
    if (!this.selection || !this.pageSize) return;

    const aspectRatio = this.selection.w / this.selection.h;
    const result = await this.modal.requestSignature(aspectRatio);
    if (result) {
      this.placeSignature(result.dataUrl, result.useCrypto);
      this.updateIdentityLabel();
    }
  }

  private async editSignature(placement: Placement) {
    if (!this.pageSize || this.isLocked) return;

    const result = await this.modal.requestSignature(
      placement.rect.w / placement.rect.h,
      { dataUrl: placement.dataUrl, useCrypto: placement.crypto },
    );

    if (result) {
      const img = new Image();
      img.onload = () => {
        const fit = fitImage(
          img.naturalWidth,
          img.naturalHeight,
          placement.rect.w,
          placement.rect.h,
        );

        placement.dataUrl = result.dataUrl;
        placement.crypto = result.useCrypto;
        placement.rect = {
          x: placement.rect.x + fit.x,
          y: placement.rect.y + fit.y,
          w: fit.w,
          h: fit.h,
        };
        placement.pdfRect = toPdfRect(
          placement.rect,
          this.pageSize!.pdfW,
          this.pageSize!.pdfH,
          this.pageSize!.canvasW,
          this.pageSize!.canvasH,
        );

        this.renderOverlay();
      };
      img.src = result.dataUrl;
    }
  }

  private placeSignature(dataUrl: string, useCrypto: boolean) {
    if (!this.selection || !this.pageSize || !this.pdfBytes) return;

    const img = new Image();
    img.onload = () => {
      const fit = fitImage(
        img.naturalWidth,
        img.naturalHeight,
        this.selection!.w,
        this.selection!.h,
      );
      const rect: Rect = {
        x: this.selection!.x + fit.x,
        y: this.selection!.y + fit.y,
        w: fit.w,
        h: fit.h,
      };
      this.placements.push({
        id: generateId(),
        page: this.currentPage,
        dataUrl,
        rect,
        pdfRect: toPdfRect(
          rect,
          this.pageSize!.pdfW,
          this.pageSize!.pdfH,
          this.pageSize!.canvasW,
          this.pageSize!.canvasH,
        ),
        crypto: useCrypto,
      });

      this.selection = null;
      this.renderOverlay();
      this.updateUI();
    };
    img.src = dataUrl;
  }

  private async download() {
    if ((!this.pdfBytes || this.placements.length === 0) && !this.signedBytes) {
      return;
    }

    try {
      if (this.hasCrypto() && !this.isLocked) {
        await this.lock();
      }
      if (this.isLocked && this.signedBytes) {
        this.savePdf(this.signedBytes);
        return;
      }

      const bytes = await buildSignedPdf(
        this.pdfBytes!,
        this.placements,
        this.modal.getIdentity(),
      );
      this.savePdf(bytes);
    } catch (err: any) {
      alert("Could not build PDF: " + (err.message || err));
    }
  }

  private savePdf(bytes: Uint8Array) {
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    const blob = new Blob([buffer], { type: "application/pdf" });
    downloadBlob(blob, "signed.pdf");
  }

  private updateUI() {
    const hasPlacements = this.placements.length > 0;

    this.clearSelectionBtn.disabled = false;
    this.clearSelectionBtn.textContent = this.isLocked
      ? "Clear signatures"
      : "Clear selection";

    this.signBtn.disabled = this.isLocked || !this.selection;
    this.lockBtn.disabled = this.isLocked || !hasPlacements || !this.pdfBytes;

    this.lockBtn.textContent = this.isLocked ? "Locked" : "Lock & finalize";

    this.lockStatus.textContent = this.isLocked
      ? this.hasCrypto()
        ? "Locked — digital signature sealed"
        : "Locked — signatures frozen"
      : "";

    this.downloadBtn.disabled = !hasPlacements || !this.pdfBytes;
  }

  private updatePageButtons() {
    this.prevPageBtn.disabled = this.currentPage <= 1;
    this.nextPageBtn.disabled = this.currentPage >= this.numPages;
  }

  private updateIdentityLabel() {
    const identity = this.modal.getIdentity();
    this.identityLabel.classList.remove("warning");

    if (identity) {
      this.identityLabel.textContent = `Identity: ${identity.username}`;
    } else {
      this.identityLabel.textContent = "No digital identity loaded";
      this.identityLabel.classList.add("warning");
    }
  }
}
