import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Controller, Get, HttpCode, Post, Query, Res } from '@nestjs/common';
import {
  AUDIT_EXPORT_MAX_ROWS,
  AuditExportQuerySchema,
  AuditLogQuerySchema,
  type AuditChainStatus,
  type AuditExportQuery,
  type AuditLogPage,
  type AuditLogQuery,
  type AuditVerifyResult,
} from '@tayyar/shared';
import type { Response } from 'express';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { auditActorOf, CurrentAuth, Roles, type AuthContext } from '../auth/auth.decorators.js';
import { AuditChainService } from './audit-chain.service.js';
import { AuditQueryService, auditEntry, CSV_COLUMNS, csvRow } from './audit-query.service.js';
import { AuditService } from './audit.service.js';

const EXPORT_PAGE = 1_000;

/** Read-only audit trail for ADMIN and AUDITOR (company owner, ADR-026; ADR-049). */
@Roles('ADMIN', 'AUDITOR')
@Controller('v1/admin/audit-logs')
export class AuditLogsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly query: AuditQueryService,
    private readonly chain: AuditChainService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  async list(@Query({ schema: AuditLogQuerySchema }) q: AuditLogQuery): Promise<AuditLogPage> {
    const { before, limit, ...filter } = q;
    const where = await this.query.where(filter);
    const rows = await this.prisma.auditLog.findMany({
      where: before ? { AND: [where, { seq: { lt: BigInt(before) } }] } : where,
      orderBy: { seq: 'desc' },
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    return { items: page.map(auditEntry), nextBefore: rows.length > limit ? page[page.length - 1]!.seq.toString() : null };
  }

  @Get('chain')
  status(): Promise<AuditChainStatus> {
    return this.chain.status();
  }

  @Post('verify')
  @HttpCode(200)
  verify(@CurrentAuth() auth: AuthContext): Promise<AuditVerifyResult> {
    return this.chain.verify(auditActorOf(auth), auth.user.id);
  }

  /**
   * CSV or NDJSON of the filtered records, oldest first, at most
   * AUDIT_EXPORT_MAX_ROWS (ADR-049 §6). The export itself is recorded first.
   */
  @Get('export')
  async export(@CurrentAuth() auth: AuthContext, @Query({ schema: AuditExportQuerySchema }) q: AuditExportQuery, @Res() res: Response): Promise<void> {
    const { format, ...filter } = q;
    const where = await this.query.where(filter);
    const total = await this.prisma.auditLog.count({ where });
    const rows = Math.min(total, AUDIT_EXPORT_MAX_ROWS);
    await this.audit.record(this.prisma, {
      action: 'audit.exported',
      actor: auditActorOf(auth),
      metadata: { format, rows, truncated: total > rows, filter: Object.fromEntries(Object.entries(filter).filter(([, v]) => v !== undefined)) as Record<string, string> },
    });
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-');
    res.status(200).set({
      'Content-Type': format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8',
      'Content-Disposition': `attachment; filename="tayyar-audit-${stamp}.${format === 'csv' ? 'csv' : 'ndjson'}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Audit-Rows': String(rows),
      'X-Audit-Truncated': String(total > rows),
    });
    const prisma = this.prisma;
    async function* lines(): AsyncGenerator<string> {
      if (format === 'csv') yield `﻿${CSV_COLUMNS.join(',')}\r\n`;
      let after = 0n;
      let sent = 0;
      while (sent < rows) {
        const page = await prisma.auditLog.findMany({ where: { AND: [where, { seq: { gt: after } }] }, orderBy: { seq: 'asc' }, take: Math.min(EXPORT_PAGE, rows - sent) });
        if (page.length === 0) break;
        let chunk = '';
        for (const r of page) chunk += format === 'csv' ? csvRow(auditEntry(r)) : `${JSON.stringify(auditEntry(r))}\n`;
        yield chunk;
        sent += page.length;
        after = page[page.length - 1]!.seq;
      }
    }
    await pipeline(Readable.from(lines()), res).catch(() => undefined);
  }
}
