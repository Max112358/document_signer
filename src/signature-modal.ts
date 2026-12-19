import { downloadBlob, fitImage, generateId, readFileText } from "./utils";
import { exportBundle, generateIdentity, importBundle } from "./crypto";
import type { CryptoIdentity, SignatureRecord } from "./types";
import forge from "node-forge";

type Tab = "draw" | "type" | "saved" | "identity";

export interface SignatureResult {
  dataUrl: string;
  useCrypto: boolean;
}

export class SignatureModal {
  private el = document.getElementById("sigModal")!;
  private tabs = this.el.querySelectorAll<HTMLButtonElement>(".tab");

  private drawPanel = document.getElementById("drawPanel")!;
  private typePanel = document.getElementById("typePanel")!;
  private savedPanel = document.getElementById("savedPanel")!;
  private identityPanel = document.getElementById("identityPanel")!;

  private drawCanvasWrap = document.getElementById(
    "drawCanvasWrap",
  ) as HTMLElement;
  private typeCanvasWrap = document.getElementById(
    "typeCanvasWrap",
  ) as HTMLElement;
  private drawCanvas = document.getElementById(
    "drawCanvas",
  ) as HTMLCanvasElement;
  private typeCanvas = document.getElementById(
    "typeCanvas",
  ) as HTMLCanvasElement;
  private clearDrawBtn = document.getElementById(
    "clearDraw",
  ) as HTMLButtonElement;

  private typeInput = document.getElementById("typeInput") as HTMLInputElement;
  private savedListEl = document.getElementById("savedList")!;
  private sigNameInput = document.getElementById("sigName") as HTMLInputElement;
  private saveSigBtn = document.getElementById("saveSig") as HTMLButtonElement;
  private useSelectedSigBtn = document.getElementById(
    "useSelectedSig",
  ) as HTMLButtonElement;
  private closeModalBtn = document.getElementById(
    "closeModal",
  ) as HTMLButtonElement;

  private transparentCheckbox = document.getElementById(
    "transparentBg",
  ) as HTMLInputElement;
  private useCryptoCheckbox = document.getElementById(
    "modalCryptoToggle",
  ) as HTMLInputElement;

  private identityStatus = document.getElementById("identityStatus")!;
  private identityNameInput = document.getElementById(
    "identityName",
  ) as HTMLInputElement;
  private generateIdentityBtn = document.getElementById(
    "generateIdentity",
  ) as HTMLButtonElement;
  private exportBundleBtn = document.getElementById(
    "exportBundle",
  ) as HTMLButtonElement;
  private importBundleInput = document.getElementById(
    "importBundleInput",
  ) as HTMLInputElement;
  private importBundleBtn = document.getElementById(
    "importBundleBtn",
  ) as HTMLButtonElement;

  private signatures: SignatureRecord[] = [];
  private identity: CryptoIdentity | null = null;
  private selectedId: string | null = null;
  private activeTab: Tab = "draw";
  private pendingResolve: ((result: SignatureResult | null) => void) | null =
    null;
  private drawing = false;
  private aspectRatio = 3;

  constructor() {
    this.bindTabs();
    this.bindDraw();
    this.bindType();
    this.bindActions();
    this.bindIdentity();
  }

  getIdentity(): CryptoIdentity | null {
    return this.identity;
  }

  getSignatures(): SignatureRecord[] {
    return this.signatures;
  }

  async requestSignature(
    aspectRatio = 3,
    preload?: { dataUrl: string; useCrypto: boolean },
  ): Promise<SignatureResult | null> {
    this.aspectRatio = Math.max(0.2, Math.min(5, aspectRatio));
    this.selectedId = null;
    this.setActiveTab("draw");
    this.resetCanvases();

    if (preload) {
      this.useCryptoCheckbox.checked = preload.useCrypto;
      await this.drawImageToCanvas(preload.dataUrl, this.drawCanvas);
    } else {
      this.useCryptoCheckbox.checked = false;
    }

    this.renderSavedList();
    this.renderIdentity();
    this.show();
    return new Promise((resolve) => {
      this.pendingResolve = resolve;
    });
  }

  private show() {
    this.el.classList.add("open");
  }

  private hide() {
    this.el.classList.remove("open");
  }

  private resolve(result: SignatureResult | null) {
    if (this.pendingResolve) {
      this.pendingResolve(result);
      this.pendingResolve = null;
    }
    this.hide();
  }

  private bindTabs() {
    this.tabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        this.setActiveTab(tab.dataset.tab as Tab);
      });
    });
  }

  private setActiveTab(tab: Tab) {
    this.activeTab = tab;
    this.tabs.forEach((t) =>
      t.classList.toggle("active", t.dataset.tab === tab),
    );
    this.drawPanel.classList.toggle("hidden", tab !== "draw");
    this.typePanel.classList.toggle("hidden", tab !== "type");
    this.savedPanel.classList.toggle("hidden", tab !== "saved");
    this.identityPanel.classList.toggle("hidden", tab !== "identity");
  }

  private resetCanvases() {
    const width = 800;
    const height = Math.max(80, Math.round(width / this.aspectRatio));
    const lineWidth = Math.max(2, Math.round(height / 80));

    this.drawCanvas.width = width;
    this.drawCanvas.height = height;
    this.typeCanvas.width = width;
    this.typeCanvas.height = height;

    this.drawCanvasWrap.style.setProperty(
      "--aspect-ratio",
      this.aspectRatio.toString(),
    );
    this.typeCanvasWrap.style.setProperty(
      "--aspect-ratio",
      this.aspectRatio.toString(),
    );

    const dctx = this.drawCanvas.getContext("2d")!;
    dctx.lineCap = "round";
    dctx.lineJoin = "round";
    dctx.lineWidth = lineWidth;
    dctx.strokeStyle = "#000";

    this.clearCanvas(this.drawCanvas);
    this.clearCanvas(this.typeCanvas);
    this.renderTypePreview();
  }

  private clearCanvas(canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  private async drawImageToCanvas(dataUrl: string, canvas: HTMLCanvasElement) {
    const img = await this.loadImage(dataUrl);
    const ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const fit = fitImage(
      img.naturalWidth,
      img.naturalHeight,
      canvas.width,
      canvas.height,
    );
    ctx.drawImage(img, fit.x, fit.y, fit.w, fit.h);
  }

  private bindDraw() {
    const getPos = (e: PointerEvent) => {
      const rect = this.drawCanvas.getBoundingClientRect();
      return {
        x: (e.clientX - rect.left) * (this.drawCanvas.width / rect.width),
        y: (e.clientY - rect.top) * (this.drawCanvas.height / rect.height),
      };
    };

    this.drawCanvas.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      this.drawing = true;
      this.drawCanvas.setPointerCapture(e.pointerId);
      const p = getPos(e);
      const ctx = this.drawCanvas.getContext("2d")!;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
    });

    this.drawCanvas.addEventListener("pointermove", (e) => {
      if (!this.drawing) return;
      e.preventDefault();
      const p = getPos(e);
      const ctx = this.drawCanvas.getContext("2d")!;
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    });

    window.addEventListener("pointerup", () => {
      this.drawing = false;
    });

    this.clearDrawBtn.addEventListener("click", () =>
      this.clearCanvas(this.drawCanvas),
    );
  }

  private bindType() {
    this.typeInput.addEventListener("input", () => this.renderTypePreview());
  }

  private renderTypePreview() {
    const ctx = this.typeCanvas.getContext("2d")!;
    this.clearCanvas(this.typeCanvas);

    const text = this.typeInput.value.trim();
    if (!text) return;

    let size = Math.round(this.typeCanvas.height * 0.55);
    ctx.font = `${size}px cursive, sans-serif`;
    const { width } = ctx.measureText(text);

    if (width > this.typeCanvas.width - 40) {
      size = Math.floor(size * ((this.typeCanvas.width - 40) / width));
    }

    ctx.font = `${size}px cursive, sans-serif`;
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#000";
    ctx.fillText(text, 20, this.typeCanvas.height / 2);
  }

  private bindActions() {
    this.saveSigBtn.addEventListener("click", () => this.saveSignature());
    this.useSelectedSigBtn.addEventListener("click", () => this.useSignature());
    this.closeModalBtn.addEventListener("click", () => this.resolve(null));

    this.transparentCheckbox.addEventListener("change", () => {
      this.clearCanvas(this.drawCanvas);
      this.clearCanvas(this.typeCanvas);
      this.renderTypePreview();
    });
  }

  private activeSignatureDataUrl(): string | null {
    const canvas =
      this.activeTab === "draw" ? this.drawCanvas : this.typeCanvas;

    if (this.activeTab === "draw" && this.isDrawEmpty()) return null;
    if (this.activeTab === "type" && !this.typeInput.value.trim()) return null;

    return canvas.toDataURL("image/png");
  }

  private loadImage(dataUrl: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = dataUrl;
    });
  }

  private async finalizeDataUrl(dataUrl: string): Promise<string> {
    if (this.transparentCheckbox.checked) return dataUrl;

    const img = await this.loadImage(dataUrl);
    const temp = document.createElement("canvas");
    temp.width = img.naturalWidth;
    temp.height = img.naturalHeight;
    const ctx = temp.getContext("2d")!;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, temp.width, temp.height);
    ctx.drawImage(img, 0, 0);
    return temp.toDataURL("image/png");
  }

  private isDrawEmpty(): boolean {
    const ctx = this.drawCanvas.getContext("2d")!;
    const data = ctx.getImageData(
      0,
      0,
      this.drawCanvas.width,
      this.drawCanvas.height,
    ).data;
    return !data.some((v) => v > 0);
  }

  private saveSignature() {
    const url = this.activeSignatureDataUrl();
    if (!url) {
      alert("Draw or type a signature first.");
      return;
    }

    const name =
      this.sigNameInput.value.trim() ||
      `Signature ${this.signatures.length + 1}`;
    const sig: SignatureRecord = { id: generateId(), name, dataUrl: url };
    this.signatures.push(sig);
    this.selectedId = sig.id;
    this.sigNameInput.value = "";
    this.renderSavedList();
    this.setActiveTab("saved");
  }

  private async useSignature() {
    let url: string | null = null;

    if (this.selectedId) {
      const sig = this.signatures.find((s) => s.id === this.selectedId);
      if (sig) url = sig.dataUrl;
    }

    if (!url) {
      url = this.activeSignatureDataUrl();
    }

    if (!url) {
      alert("Select a saved signature or create a new one.");
      return;
    }

    const useCrypto = this.useCryptoCheckbox.checked;
    if (useCrypto && !this.identity) {
      alert(
        "Create or import a digital identity in the Identity tab before using digital signing.",
      );
      return;
    }

    this.resolve({ dataUrl: await this.finalizeDataUrl(url), useCrypto });
  }

  private renderSavedList() {
    this.savedListEl.innerHTML = "";

    if (this.signatures.length === 0) {
      this.savedListEl.innerHTML =
        '<p class="muted">No saved signatures yet.</p>';
      return;
    }

    for (const sig of this.signatures) {
      const el = document.createElement("div");
      el.className =
        "sig-thumb" + (sig.id === this.selectedId ? " selected" : "");

      const img = document.createElement("img");
      img.src = sig.dataUrl;

      const name = document.createElement("span");
      name.textContent = sig.name;

      const del = document.createElement("button");
      del.textContent = "Delete";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        this.signatures = this.signatures.filter((s) => s.id !== sig.id);
        if (this.selectedId === sig.id) this.selectedId = null;
        this.renderSavedList();
      });

      el.append(img, name, del);
      el.addEventListener("click", () => {
        this.selectedId = sig.id;
        this.renderSavedList();
      });

      this.savedListEl.appendChild(el);
    }
  }

  private bindIdentity() {
    this.generateIdentityBtn.addEventListener("click", async () => {
      const username = this.identityNameInput.value.trim();
      if (!username) {
        alert("Enter your name to generate an identity.");
        return;
      }

      this.generateIdentityBtn.disabled = true;
      this.generateIdentityBtn.textContent = "Generating…";

      try {
        this.identity = await generateIdentity(username);
        this.identityNameInput.value = "";
        this.renderIdentity();
      } catch (err: any) {
        alert("Could not generate identity: " + (err.message || err));
      } finally {
        this.generateIdentityBtn.disabled = false;
        this.generateIdentityBtn.textContent = "Generate identity";
      }
    });

    this.exportBundleBtn.addEventListener("click", () => {
      if (!this.identity) {
        alert("No identity to export.");
        return;
      }
      const blob = exportBundle(this.identity, this.signatures);
      downloadBlob(blob, "signature-bundle.json");
    });

    this.importBundleBtn.addEventListener("click", () =>
      this.importBundleInput.click(),
    );

    this.importBundleInput.addEventListener("change", async (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (!file) return;

      try {
        const json = await readFileText(file);
        const bundle = importBundle(json);
        this.identity = bundle.identity;
        this.signatures = bundle.signatures;
        this.renderIdentity();
        this.renderSavedList();
        alert(
          `Imported identity for ${this.identity.username} and ${this.signatures.length} signature(s).`,
        );
      } catch (err: any) {
        alert("Could not import bundle: " + (err.message || err));
      } finally {
        this.importBundleInput.value = "";
      }
    });
  }

  private renderIdentity() {
    if (this.identity) {
      const cert = forge.pki.certificateFromPem(this.identity.certificatePem);
      const cnField = (cert.subject.getField("CN") as any)?.value ?? "";
      this.identityStatus.innerHTML = `
      <div class="identity-card">
        <p><strong>Active identity</strong></p>
        <p>Name: ${this.escapeHtml(this.identity.username)}</p>
        <p>Subject: ${this.escapeHtml(cnField)}</p>
        <p>Generated: ${new Date(this.identity.generatedAt).toLocaleString()}</p>
        <p>Expires: ${cert.validity.notAfter.toLocaleDateString()}</p>
      </div>
    `;
    } else {
      this.identityStatus.innerHTML = `
      <div class="identity-card muted">
        <p>No digital identity loaded.</p>
        <p>Create or import one to use cryptographic signing.</p>
      </div>
    `;
    }
  }

  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }
}
