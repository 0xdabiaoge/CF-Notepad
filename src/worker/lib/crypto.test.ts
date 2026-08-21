import { describe, expect, it } from 'vitest';
import { decryptSecret, encryptSecret, hashAnswer, hashPassword, randomToken, sha256, verifyAnswer, verifyPassword } from './crypto';

const key = 'custom-key-phrase-123';

describe('security primitives', () => {
  it('hashes and verifies passwords with Argon2id', async () => {
    const encoded = await hashPassword('correct horse battery staple');
    expect(encoded).toMatch(/^argon2id\$v=19\$/u);
    await expect(verifyPassword(encoded, 'correct horse battery staple')).resolves.toBe(true);
    await expect(verifyPassword(encoded, 'wrong password')).resolves.toBe(false);
  }, 30_000);

  it('hashes and verifies security question answers with normalization', async () => {
    const hash = await hashAnswer('  Beijing  ');
    await expect(verifyAnswer(hash, 'beijing')).resolves.toBe(true);
    await expect(verifyAnswer(hash, 'BEIJING')).resolves.toBe(true);
    await expect(verifyAnswer(hash, '  Beijing  ')).resolves.toBe(true);
    await expect(verifyAnswer(hash, 'shanghai')).resolves.toBe(false);
  }, 30_000);

  it('encrypts application secrets with authenticated encryption using arbitrary keys', async () => {
    const encrypted = await encryptSecret('my-secret-content', key);
    expect(encrypted.cipher).not.toContain('my-secret-content');
    await expect(decryptSecret(encrypted.cipher, encrypted.iv, key)).resolves.toBe('my-secret-content');
  });

  it('generates unique high-entropy tokens', async () => {
    const tokens = Array.from({ length: 100 }, () => randomToken());
    expect(new Set(tokens).size).toBe(tokens.length);
    expect((await sha256(tokens[0])).length).toBeGreaterThan(30);
  });
});
