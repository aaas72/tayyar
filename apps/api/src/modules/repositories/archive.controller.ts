import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Controller, Get, NotFoundException, Query, Res } from '@nestjs/common';
import { ArchiveQuerySchema } from '@tayyar/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { AllowPat } from '../auth/auth.decorators.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { ArchiveService } from './archive.service.js';
import { contentDisposition, RAW_SECURITY_HEADERS } from './content-type.js';
import { RepositoryResolver, type ResolvedRepository } from './repository.resolver.js';

/**
 * Archive downloads (Phase 8, ADR-044 §8): zip or tar.gz of a branch, tag or
 * commit, behind repository.read. `…/archive` (POST) archives the
 * repository itself, so downloads live under `…/download`.
 */
@Controller('v1/repos')
export class ArchiveController {
  constructor(private readonly archives: ArchiveService) {}

  @Get(':namespace/:repo/download')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  async download(
    @CurrentGrant() grant: ResourceGrant<ResolvedRepository>,
    @Query({ schema: ArchiveQuerySchema }) q: z.infer<typeof ArchiveQuerySchema>,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.archives.prepare(grant, q.ref, q.format);
    // Opened before the headers go out: if the cleanup job removes the name now, the open file stays readable.
    const handle = await open(file.path, 'r').catch(() => {
      throw new NotFoundException('archive_expired');
    });
    const { size } = await handle.stat();
    res.status(200).set({
      ...RAW_SECURITY_HEADERS,
      'Content-Type': file.contentType,
      'Content-Length': String(size),
      'Content-Disposition': contentDisposition('attachment', file.filename),
    });
    // pipeline closes the file when the client goes away or reading fails (the response is then cut).
    await pipeline(handle.createReadStream(), res).catch(() => undefined);
  }
}
