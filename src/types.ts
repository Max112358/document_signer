export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Placement {
  id: string;
  page: number;
  dataUrl: string;
  rect: Rect;
  pdfRect: Rect;
  crypto: boolean;
}

export interface SignatureRecord {
  id: string;
  name: string;
  dataUrl: string;
}

export interface CryptoIdentity {
  username: string;
  certificatePem: string;
  privateKeyPem: string;
  generatedAt: string;
}
