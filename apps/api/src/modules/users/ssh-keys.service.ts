import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { SSH_KEY_MAX_PER_USER, type AddSshKeyRequest, type SshKey } from '@tayyar/shared';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { parseSshPublicKey, SshKeyError } from '../../core/crypto/ssh-public-key.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { Prisma, type SshKey as SshKeyRow } from '../../generated/prisma/client.js';
import { AuditService } from '../audit/audit.service.js';
import { EmailOutboxService } from '../email/email-outbox.service.js';
import type { ValidSession } from '../auth/session.service.js';

const TOUCH_INTERVAL = 60_000;

export const toSshKey = (row: SshKeyRow): SshKey => ({
  id: row.id,
  title: row.title,
  keyType: row.keyType,
  bits: row.bits,
  fingerprint: row.fingerprintSha256,
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  createdAt: row.createdAt.toISOString(),
});

/** A key that may log in now: its owner is ACTIVE. */
export interface ActiveSshKey {
  key: SshKeyRow;
  user: { id: string; username: string; systemRole: 'ADMIN' | 'AUDITOR' | 'PROJECT_MANAGER' | 'USER' };
}

/**
 * SSH keys (UserModule, ADR-040). Users manage their own keys with a
 * session; git-ssh looks keys up through the internal API. A key belongs to
 * one account; an inactive account's keys do not log in.
 */
@Injectable()
export class SshKeysService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly outbox: EmailOutboxService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(userId: string): Promise<SshKey[]> {
    const rows = await this.prisma.sshKey.findMany({ where: { userId }, orderBy: { createdAt: 'desc' } });
    return rows.map(toSshKey);
  }

  async add(current: ValidSession, input: AddSshKeyRequest, client: ClientContext): Promise<SshKey> {
    let parsed;
    try {
      parsed = parseSshPublicKey(input.key);
    } catch (error) {
      if (error instanceof SshKeyError) {
        throw new BadRequestException(error.problem === 'malformed' ? 'ssh_key_invalid' : `ssh_key_${error.problem}`);
      }
      throw error;
    }
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Serialises concurrent adds of one user, so the limit holds.
        await tx.$queryRaw`SELECT id FROM users WHERE id = ${current.user.id}::uuid FOR UPDATE`;
        if ((await tx.sshKey.count({ where: { userId: current.user.id } })) >= SSH_KEY_MAX_PER_USER) {
          throw new ConflictException('too_many_ssh_keys');
        }
        const row = await tx.sshKey.create({
          data: {
            userId: current.user.id,
            title: input.title,
            fingerprintSha256: parsed.fingerprint,
            publicKey: parsed.publicKey,
            keyType: parsed.type,
            bits: parsed.bits,
            createdAt: this.clock.now(),
          },
        });
        await this.audit.record(tx, {
          action: 'ssh_key.added',
          actor: { type: 'USER', id: current.user.id, username: current.user.username },
          target: { type: 'ssh_key', id: row.id },
          client,
          metadata: { title: row.title, fingerprint: row.fingerprintSha256, keyType: row.keyType },
        });
        await this.outbox.enqueue(tx, {
          template: 'credential_added',
          to: current.user.email,
          recipientId: current.user.id,
          payload: { username: current.user.username, kind: 'ssh_key', name: `${row.title} (${row.fingerprintSha256})` },
        });
        return toSshKey(row);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException('ssh_key_exists');
      throw error;
    }
  }

  /** Own keys only; someone else's id behaves like an unknown one. */
  async remove(current: ValidSession, id: string, client: ClientContext): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.sshKey.findFirst({ where: { id, userId: current.user.id } });
      if (!row) return false;
      await tx.sshKey.delete({ where: { id: row.id } });
      await this.audit.record(tx, {
        action: 'ssh_key.removed',
        actor: { type: 'USER', id: current.user.id, username: current.user.username },
        target: { type: 'ssh_key', id: row.id },
        client,
        metadata: { title: row.title, fingerprint: row.fingerprintSha256 },
      });
      return true;
    });
  }

  async activeByFingerprint(fingerprint: string): Promise<ActiveSshKey | null> {
    return this.active({ fingerprintSha256: fingerprint });
  }

  async activeById(id: string): Promise<ActiveSshKey | null> {
    return this.active({ id });
  }

  /** last_used_at at most once a minute. */
  async touch(key: SshKeyRow): Promise<void> {
    const now = this.clock.now();
    if (key.lastUsedAt && now.getTime() - key.lastUsedAt.getTime() < TOUCH_INTERVAL) return;
    await this.prisma.sshKey.updateMany({ where: { id: key.id }, data: { lastUsedAt: now } });
  }

  private async active(where: Prisma.SshKeyWhereUniqueInput): Promise<ActiveSshKey | null> {
    const row = await this.prisma.sshKey.findUnique({
      where,
      include: { user: { select: { id: true, username: true, systemRole: true, status: true } } },
    });
    if (!row || row.user.status !== 'ACTIVE') return null;
    const { user, ...key } = row;
    return { key, user: { id: user.id, username: user.username, systemRole: user.systemRole } };
  }
}
