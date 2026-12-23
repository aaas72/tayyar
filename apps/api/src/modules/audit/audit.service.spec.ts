import type { Db } from '../../core/prisma/prisma.service.js';
import { AuditMetadataError, AuditService, assertSafeMetadata } from './audit.service.js';

describe('assertSafeMetadata', () => {
  it.each([
    [{ password: 'x' }],
    [{ newPassword: 'x' }],
    [{ resetToken: 'x' }],
    [{ sessionCookie: 'x' }],
    [{ totpSecret: 'x' }],
    [{ code: '123456' }],
    [{ recoveryCode: 'ABCD' }],
    [{ tokenHash: 'x' }],
    [{ nested: { list: [{ Authorization: 'Bearer x' }] } }],
  ])('rejects %j', (metadata) => {
    expect(() => assertSafeMetadata(metadata)).toThrow(AuditMetadataError);
  });

  it('error names the key but not the value', () => {
    try {
      assertSafeMetadata({ password: 'hunter2-secret-value' });
    } catch (error) {
      expect((error as Error).message).toContain('metadata.password');
      expect((error as Error).message).not.toContain('hunter2');
    }
  });

  it.each([
    [{}],
    [{ reason: 'lost phone', role: { from: 'USER', to: 'ADMIN' } }],
    [{ prefix: 'tyrp_abcd', scopes: ['api:read'], recoveryCodesRemaining: 9 }],
    [{ outcome: 'bad_credentials', sessionId: '0190a' }],
  ])('accepts %j', (metadata) => {
    expect(() => assertSafeMetadata(metadata)).not.toThrow();
  });
});

describe('AuditService.record', () => {
  const create = vi.fn().mockResolvedValue({});
  const db = { auditLog: { create } } as unknown as Db;
  const service = new AuditService();

  beforeEach(() => create.mockClear());

  it('maps a user actor, target and client context', async () => {
    await service.record(db, {
      action: 'user.suspended',
      actor: { type: 'USER', id: 'a1', username: 'admin1' },
      target: { type: 'user', id: 'u2' },
      client: { ip: '10.0.0.1', userAgent: 'vitest', requestId: 'r1' },
      metadata: { reason: 'left company' },
    });
    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        action: 'user.suspended',
        actorType: 'USER',
        actorId: 'a1',
        actorUsername: 'admin1',
        targetType: 'user',
        targetId: 'u2',
        ip: '10.0.0.1',
        requestId: 'r1',
        adminOverride: false,
        metadata: { reason: 'left company' },
      }),
    });
  });

  it('records system actors without id or name', async () => {
    await service.record(db, { action: 'session.revoked', actor: { type: 'SYSTEM' } });
    expect(create.mock.calls[0]![0].data).toMatchObject({ actorType: 'SYSTEM', actorId: null, actorUsername: null });
  });

  it('truncates the typed username of unknown login attempts', async () => {
    await service.record(db, {
      action: 'auth.login.failed',
      actor: { type: 'USER', id: null, username: 'x'.repeat(500) },
    });
    expect(create.mock.calls[0]![0].data.actorUsername).toHaveLength(64);
  });

  it('refuses secret metadata before touching the database', async () => {
    await expect(
      service.record(db, { action: 'auth.login.failed', actor: { type: 'SYSTEM' }, metadata: { password: 'x' } }),
    ).rejects.toThrow(AuditMetadataError);
    expect(create).not.toHaveBeenCalled();
  });
});
