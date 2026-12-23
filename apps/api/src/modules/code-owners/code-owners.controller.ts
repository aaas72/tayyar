import { Controller, Get, NotFoundException, Query } from '@nestjs/common';
import { RefSchema, type CodeOwnersFile } from '@tayyar/shared';
import { z } from 'zod';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AllowPat } from '../auth/auth.decorators.js';
import { GitReader } from '../git/git-reader.js';
import { RepositoryStorageMissingError } from '../git/git.errors.js';
import { RepoStorage } from '../git/repo-storage.js';
import { CurrentGrant, RequirePermission, type ResourceGrant } from '../rbac/permission.guard.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { CodeOwnersService } from './code-owners.service.js';

const QuerySchema = z.strictObject({ ref: RefSchema });

/** The CODEOWNERS of a ref and its problems (ADR-073 §7–8), for the file view. */
@Controller('v1/repos')
export class CodeOwnersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    private readonly codeOwners: CodeOwnersService,
  ) {}

  @Get(':namespace/:repo/code-owners')
  @AllowPat('api:read')
  @RequirePermission('repository.read', RepositoryResolver)
  async check(@CurrentGrant() grant: ResourceGrant<ResolvedRepository>, @Query({ schema: QuerySchema }) q: z.infer<typeof QuerySchema>): Promise<CodeOwnersFile> {
    const { id } = grant.resource.repository;
    if (!(await this.storage.exists(id))) throw new RepositoryStorageMissingError(`repository ${id} is missing on disk`);
    const gitDir = this.storage.pathFor(id);
    const resolved = await this.reader.resolve(gitDir, q.ref);
    if (!resolved) throw new NotFoundException('ref_not_found');
    return this.codeOwners.check(this.prisma, gitDir, grant.resource.ctx, q.ref, resolved.oid);
  }
}
