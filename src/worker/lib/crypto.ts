import { argon2idAsync } from '@noble/hashes/argon2.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function asArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '');
}

export function base64UrlToBytes(value: string): Uint8Array {
  const base64 = value.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(base64);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

export function randomToken(byteLength = 32): string {
  return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256(value: string | Uint8Array): Promise<string> {
  const bytes = typeof value === 'string' ? encoder.encode(value) : value;
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', asArrayBuffer(bytes))));
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await argon2idAsync(encoder.encode(password), salt, { t: 3, m: 8192, p: 1, dkLen: 32, asyncTick: 10 });
  return `argon2id$v=19$m=8192,t=3,p=1$${bytesToBase64Url(salt)}$${bytesToBase64Url(hash)}`;
}

export async function verifyPassword(encoded: string, password: string): Promise<boolean> {
  const parts = encoded.split('$');
  if (parts.length !== 5 || parts[0] !== 'argon2id' || parts[1] !== 'v=19') return false;
  const params = Object.fromEntries(parts[2].split(',').map((part) => part.split('=')));
  const salt = base64UrlToBytes(parts[3]);
  const expected = base64UrlToBytes(parts[4]);
  const actual = await argon2idAsync(encoder.encode(password), salt, {
    m: Number(params.m),
    t: Number(params.t),
    p: Number(params.p),
    dkLen: expected.length,
    asyncTick: 10
  });
  return constantTimeEqual(expected, actual);
}

export function normalizeAnswer(answer: string): string {
  return answer.trim().toLowerCase();
}

export async function hashAnswer(answer: string): Promise<string> {
  return hashPassword(normalizeAnswer(answer));
}

export async function verifyAnswer(hash: string, answer: string): Promise<boolean> {
  return verifyPassword(hash, normalizeAnswer(answer));
}

export function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

export async function constantTimeStringEqual(left: string, right: string): Promise<boolean> {
  const [leftHash, rightHash] = await Promise.all([sha256(left), sha256(right)]);
  return constantTimeEqual(encoder.encode(leftHash), encoder.encode(rightHash));
}

async function deriveKey(rawKey: string): Promise<CryptoKey> {
  const bytes = encoder.encode(rawKey || 'cf-notepad-default-key-fallback');
  const hash = await crypto.subtle.digest('SHA-256', asArrayBuffer(bytes));
  return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(value: string, rawKey: string): Promise<{ cipher: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(rawKey);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: asArrayBuffer(iv) }, key, asArrayBuffer(encoder.encode(value)));
  return { cipher: bytesToBase64Url(new Uint8Array(cipher)), iv: bytesToBase64Url(iv) };
}

export async function decryptSecret(cipher: string, iv: string, rawKey: string): Promise<string> {
  const key = await deriveKey(rawKey);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: asArrayBuffer(base64UrlToBytes(iv)) },
    key,
    asArrayBuffer(base64UrlToBytes(cipher))
  );
  return decoder.decode(plain);
}
