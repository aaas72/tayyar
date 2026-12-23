import { Injectable } from '@nestjs/common';
import type { AuditLogEntry, AuditLogQuery } from '@tayyar/shared';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import type { AuditLog, Prisma } from '../../generated/prisma/client.js';

export type AuditFilter = Omit<AuditLogQuery, 'before' | 'limit'>;

const DAY_MS = 86_400_000;

/** Prisma condition for the audit filters (ADR-049 §6–7). */
@Injectable()
export class AuditQueryService {
  constructor(private readonly prisma: PrismaService) {}

  async where(f: AuditFilter): Promise<Prisma.AuditLogWhereInput> {
    const and: Prisma.AuditLogWhereInput[] = [];
    if (f.action) and.push(f.action.endsWith('.') ? { action: { startsWith: f.action } } : { action: f.action });
    if (f.actorId) and.push({ actorId: f.actorId });
    if (f.actor) and.push({ actorUsername: f.actor });
    if (f.repository) {
      // The record outlives the repository: deleted ones are matched too.
      const [path, slug] = f.repository.split('/') as [string, string];
      const repos = await this.prisma.repository.findMany({ where: { slug, namespace: { path } }, select: { id: true } });
      and.push({ repositoryId: { in: repos.map((r) => r.id) } });
    }
    if (f.from) and.push({ occurredAt: { gte: new Date(`${f.from}T00:00:00Z`) } });
    if (f.to) and.push({ occurredAt: { lt: new Date(Date.parse(`${f.to}T00:00:00Z`) + DAY_MS) } });
    return and.length ? { AND: and } : {};
  }
}

export function auditEntry(r: AuditLog): AuditLogEntry {
  return {
    seq: r.seq.toString(),
    occurredAt: r.occurredAt.toISOString(),
    actorType: r.actorType,
    actorId: r.actorId,
    actorUsername: r.actorUsername,
    action: r.action,
    targetType: r.targetType,
    targetId: r.targetId,
    adminOverride: r.adminOverride,
    namespaceId: r.namespaceId,
    repositoryId: r.repositoryId,
    ip: r.ip,
    userAgent: r.userAgent,
    requestId: r.requestId,
    metadata: r.metadata,
    sealed: r.chainHash !== null,
  };
}

export const CSV_COLUMNS = [
  'seq',
  'occurred_at',
  'actor_type',
  'actor_username',
  'actor_id',
  'action',
  'target_type',
  'target_id',
  'namespace_id',
  'repository_id',
  'admin_override',
  'ip',
  'user_agent',
  'request_id',
  'metadata',
  'sealed',
] as const;

/**
 * One CSV field. Spreadsheet formula injection: a cell starting with = + - @
 * (or a tab / carriage return) gets a leading apostrophe. Fields with a
 * comma, quote or line break are quoted, quotes doubled.
 */
export function csvField(value: unknown): string {
  let text = value === null || value === undefined ? '' : typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function csvRow(e: AuditLogEntry): string {
  const values = [
    e.seq,
    e.occurredAt,
    e.actorType,
    e.actorUsername,
    e.actorId,
    e.action,
    e.targetType,
    e.targetId,
    e.namespaceId,
    e.repositoryId,
    e.adminOverride,
    e.ip,
    e.userAgent,
    e.requestId,
    e.metadata,
    e.sealed,
  ];
  return `${values.map(csvField).join(',')}\r\n`;
}
