import { hash } from '@node-rs/argon2';
import { ARGON2ID, PasswordPolicyError, PasswordService } from './password.service.js';

describe('PasswordService', () => {
  const service = new PasswordService();
  const password = 'mavi bisiklet sabah yedide';

  it('hashes with Argon2id and the documented parameters', async () => {
    const stored = await service.hash(password);
    expect(stored).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=1\$/);
    expect(stored).not.toContain(password);
    expect(service.needsRehash(stored)).toBe(false);
  });

  it('salts every hash', async () => {
    expect(await service.hash(password)).not.toBe(await service.hash(password));
  });

  it('verifies the right password and rejects a wrong one', async () => {
    const stored = await service.hash(password);
    await expect(service.verify(stored, password)).resolves.toBe(true);
    await expect(service.verify(stored, `${password}!`)).resolves.toBe(false);
    await expect(service.verify(stored, '')).resolves.toBe(false);
  });

  it('never authenticates without a stored hash, but still does the work', async () => {
    const stored = await service.hash(password);
    const t0 = performance.now();
    await service.verify(stored, 'wrong password here');
    const real = performance.now() - t0;
    await service.verify(null, password); // warms the dummy hash
    const t1 = performance.now();
    await expect(service.verify(null, password)).resolves.toBe(false);
    const dummy = performance.now() - t1;
    // Same Argon2 cost: the dummy path is not an order of magnitude faster.
    expect(dummy).toBeGreaterThan(real / 4);
  });

  it('treats malformed hashes and oversized input as failures', async () => {
    await expect(service.verify('not-a-phc-string', password)).resolves.toBe(false);
    await expect(service.verify(await service.hash(password), 'x'.repeat(10_000))).resolves.toBe(false);
  });

  it('flags hashes made with weaker parameters for rehash', async () => {
    const old = await hash(password, { algorithm: ARGON2ID, memoryCost: 19456, timeCost: 2, parallelism: 1 });
    expect(service.needsRehash(old)).toBe(true);
    await expect(service.verify(old, password)).resolves.toBe(true);
  });

  it('enforces the shared policy', () => {
    const user = { username: 'aliveli', email: 'ali.veli@example.com' };
    expect(() => service.assertPolicy(password, user)).not.toThrow();
    expect(() => service.assertPolicy('short', user)).toThrow(PasswordPolicyError);
    try {
      service.assertPolicy('aliveli-aliveli', user);
    } catch (error) {
      expect((error as PasswordPolicyError).problems).toEqual(['contains_username']);
      expect((error as Error).message).not.toContain('aliveli-aliveli');
    }
  });
});
