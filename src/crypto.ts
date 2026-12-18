import forge from "node-forge";
import type { CryptoIdentity, SignatureRecord } from "./types";

export async function generateIdentity(
  username: string,
): Promise<CryptoIdentity> {
  const keypair = forge.pki.rsa.generateKeyPair({ bits: 2048 });
  const cert = forge.pki.createCertificate();

  cert.publicKey = keypair.publicKey;
  cert.serialNumber = Date.now().toString(16);
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);

  const attrs = [{ name: "commonName", value: username }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);

  cert.setExtensions([
    {
      name: "keyUsage",
      digitalSignature: true,
      nonRepudiation: true,
      keyCertSign: true,
    },
    {
      name: "extKeyUsage",
      codeSigning: true,
    },
  ]);

  cert.sign(keypair.privateKey, forge.md.sha256.create());

  return {
    username,
    certificatePem: forge.pki.certificateToPem(cert),
    privateKeyPem: forge.pki.privateKeyToPem(keypair.privateKey),
    generatedAt: new Date().toISOString(),
  };
}

export function createPdfSigner(identity: CryptoIdentity) {
  const privateKey = forge.pki.privateKeyFromPem(identity.privateKeyPem);
  const cert = forge.pki.certificateFromPem(identity.certificatePem);

  return async function sign(data: Uint8Array): Promise<Uint8Array> {
    const dataStr = bytesToBinaryString(data);

    const digest = forge.md.sha256.create();
    digest.update(dataStr);
    const messageDigest = digest.digest().getBytes();

    const p7 = forge.pkcs7.createSignedData();
    p7.content = forge.util.createBuffer(dataStr);
    p7.addCertificate(cert);
    p7.addSigner({
      key: privateKey,
      certificate: cert,
      digestAlgorithm: forge.pki.oids.sha256,
      authenticatedAttributes: [
        { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
        { type: forge.pki.oids.messageDigest, value: messageDigest },
        // node-forge expects a Date here at runtime, even though the
        // bundled @types/node-forge declarations only allow string.
        {
          type: forge.pki.oids.signingTime,
          value: new Date() as unknown as string,
        },
      ],
    });

    p7.sign({ detached: true });
    const der = forge.asn1.toDer(p7.toAsn1()).getBytes();
    const raw = forge.util.binary.raw.decode(der) as Uint8Array;
    return raw;
  };
}

function bytesToBinaryString(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) {
    s += String.fromCharCode(bytes[i]);
  }
  return s;
}

export function exportBundle(
  identity: CryptoIdentity,
  signatures: SignatureRecord[],
): Blob {
  const bundle = { identity, signatures };
  const json = JSON.stringify(bundle, null, 2);
  return new Blob([json], { type: "application/json" });
}

export function importBundle(json: string): {
  identity: CryptoIdentity;
  signatures: SignatureRecord[];
} {
  const parsed = JSON.parse(json);
  if (!parsed.identity || typeof parsed.identity.username !== "string") {
    throw new Error("Invalid bundle: missing identity");
  }
  if (!Array.isArray(parsed.signatures)) {
    throw new Error("Invalid bundle: missing signatures");
  }
  return parsed as { identity: CryptoIdentity; signatures: SignatureRecord[] };
}
