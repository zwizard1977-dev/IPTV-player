const ITERATIONS = 250_000;

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function deriveAesKey(passphrase: string, saltBytes: Uint8Array): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey'],
  );

  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(saltBytes),
      iterations: ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export interface EncryptedEnvelope {
  cipherPayload: string;
  salt: string;
  iv: string;
  algorithm: 'AES-256-GCM';
}

export async function encryptTextAesGcm(
  plaintext: string,
  passphrase: string,
): Promise<EncryptedEnvelope> {
  if (!passphrase || passphrase.length < 4) {
    throw new Error('Ključ za enkripciju mora imati najmanje 4 znaka.');
  }
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, saltBytes);
  const enc = new TextEncoder();

  const cipherBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toArrayBuffer(ivBytes) },
    key,
    enc.encode(plaintext),
  );

  return {
    cipherPayload: toBase64(new Uint8Array(cipherBuffer)),
    salt: toBase64(saltBytes),
    iv: toBase64(ivBytes),
    algorithm: 'AES-256-GCM',
  };
}

export async function decryptTextAesGcm(
  cipherPayload: string,
  saltBase64: string,
  ivBase64: string,
  passphrase: string,
): Promise<string> {
  if (!passphrase) {
    throw new Error('Unesite ključ za dekripciju.');
  }
  const saltBytes = fromBase64(saltBase64);
  const ivBytes = fromBase64(ivBase64);
  const cipherBytes = fromBase64(cipherPayload);
  const key = await deriveAesKey(passphrase, saltBytes);

  try {
    const plainBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toArrayBuffer(ivBytes) },
      key,
      toArrayBuffer(cipherBytes),
    );
    return new TextDecoder().decode(plainBuffer);
  } catch {
    throw new Error('Dekripcija nije uspjela. Provjerite ključ za dekripciju.');
  }
}

export function generateStrongDecryptionKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    if (i > 0 && i % 6 === 0) out += '-';
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

export async function sha256ShortFingerprint(value: string): Promise<string> {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(value));
  const hex = Array.from(new Uint8Array(digest))
    .slice(0, 6)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(':')
    .toUpperCase();
  return hex;
}
