export function generateId() {
  if (crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function fitImage(imgW, imgH, boxW, boxH) {
  if (boxW <= 0 || boxH <= 0) {
    return { w: 0, h: 0, x: 0, y: 0 };
  }

  const aspect = imgW / imgH;
  const boxAspect = boxW / boxH;

  let w, h;
  if (aspect > boxAspect) {
    w = boxW;
    h = boxW / aspect;
  } else {
    h = boxH;
    w = boxH * aspect;
  }

  return { w, h, x: (boxW - w) / 2, y: (boxH - h) / 2 };
}

export function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}