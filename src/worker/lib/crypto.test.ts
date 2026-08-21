import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, generateRecoveryCodes, hashPassword, randomToken, sha256, verifyPassword } from './crypto';

const key = 'MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTIzNDU2Nzg5MDE';

describe('security primitives', () => {
  it('hashes and verifies passwords with Argon2id', async () => {
    const encoded = await hashPassword('correct horse battery staple');
    expect(encoded).toMatch(/^argon2id\$v=19\$/u);
    await expect(verifyPassword(encoded, 'correct horse battery staple')).resolves.toBe(true);
    await expect(verifyPassword(encoded, 'wrong password')).resolves.toBe(false);
  }, 30_000);

  it('encrypts application secrets with authenticated encryption', async () => {
    const encrypted = await encryptSecret('JBSWY3DPEHPK3PXP', key);
    expect(encrypted.cipher).not.toContain('JBSWY3DPEHPK3PXP');
    await expect(decryptSecret(encrypted.cipher, encrypted.iv, key)).resolves.toBe('JBSWY3DPEHPK3PXP');
  });

  it('generates unique high-entropy tokens and recovery codes', async () => {
    const tokens = Array.from({ length: 100 }, () => randomToken());
    expect(new Set(tokens).size).toBe(tokens.length);
    expect((await sha256(tokens[0])).length).toBeGreaterThan(30);
    const codes = generateRecoveryCodes();
    expect(new Set(codes).size).toBe(10);
    expect(codes.every((code) => /^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){2}$/u.test(code))).toBe(true);
  });
});

