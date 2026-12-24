import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  DEPLOY_LINK_TTL_MINUTES,
  DEPLOY_PATHS,
  DEPLOY_TARGETS_MAX,
  type CreateDeployLinkRequest,
  type DeployFailure,
  type DeployLink,
  type DeployReportRequest,
  type DeployStatus,
  type DeployTarget,
  isLocale,
  type Locale,
} from '@tayyar/shared';
import type { DeployTarget as DeployTargetRow } from '../../generated/prisma/client.js';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { DEPLOY_TOKEN_DISPLAY_LENGTH, generateDeployToken, isWellFormedDeployToken } from '../../core/crypto/pat-format.js';
import { generateToken, sha256 } from '../../core/crypto/tokens.js';
import type { ClientContext } from '../../core/http/client-context.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AuditService, type AuditActor } from '../audit/audit.service.js';
import { GitReader } from '../git/git-reader.js';
import { RepoStorage } from '../git/repo-storage.js';
import type { ResourceGrant } from '../rbac/permission.guard.js';
import type { ResolvedRepository } from '../repositories/repository.resolver.js';
import { deployConnectScript } from './deploy.script.js';

/** One answer for unknown, used and expired codes and for repositories that are gone (no oracle). */
export const INVALID_DEPLOY_CODE = 'invalid_or_expired_code';
const CODE_BYTES = 18;
/** The server asks every minute; its last contact is written at most this often. */
const SEEN_INTERVAL_MS = 60_000;

type Grant = ResourceGrant<ResolvedRepository>;
type TargetWithCreator = DeployTargetRow & { createdBy: { username: string } | null };

function toTarget(row: TargetWithCreator): DeployTarget {
  return {
    id: row.id,
    name: row.name,
    branch: row.branch,
    directory: row.directory,
    command: row.command,
    prefix: row.tokenPrefix,
    createdAt: row.createdAt.toISOString(),
    createdBy: row.createdBy?.username ?? null,
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    lastDeployedAt: row.lastDeployedAt?.toISOString() ?? null,
    lastDeployedSha: row.lastDeployedSha,
    lastStatus: row.lastStatus as DeployStatus | null,
    lastFailure: row.lastFailure as DeployFailure | null,
  };
}

/**
 * "Connect a server" (ADR-082). A maintainer issues a one-time code for a branch
 * and a directory; the script behind it, run once on the server, exchanges
 * the code for a deploy token that reads this one repository over Git HTTPS.
 * The server then pulls the branch every minute and reports what it deployed.
 */
@Injectable()
export class DeployService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly reader: GitReader,
    private readonly storage: RepoStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  private get origin(): string {
    return this.config.APP_ORIGINS[0]!;
  }

  async list(grant: Grant): Promise<DeployTarget[]> {
    const rows = await this.prisma.deployTarget.findMany({
      where: { repositoryId: grant.resource.repository.id, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      include: { createdBy: { select: { username: true } } },
    });
    return rows.map(toTarget);
  }

  /** Issues a code for a branch that exists; earlier unused codes of this person for this repository stop working. */
  async issueLink(grant: Grant, actor: AuditActor & { id: string }, input: CreateDeployLinkRequest, client: ClientContext): Promise<DeployLink> {
    const repo = grant.resource.repository;
    if (!(await this.storage.exists(repo.id)) || (await this.reader.branchOid(this.storage.pathFor(repo.id), input.branch)) === null) {
      throw new NotFoundException('ref_not_found');
    }
    const now = this.clock.now();
    const code = generateToken(CODE_BYTES);
    const expiresAt = new Date(now.getTime() + DEPLOY_LINK_TTL_MINUTES * 60_000);
    await this.prisma.$transaction(async (tx) => {
      const active = await tx.deployTarget.count({ where: { repositoryId: repo.id, revokedAt: null } });
      if (active >= DEPLOY_TARGETS_MAX) throw new ConflictException('too_many_deploy_targets');
      await tx.deployLinkCode.deleteMany({ where: { repositoryId: repo.id, createdById: actor.id } });
      await tx.deployLinkCode.create({
        data: { repositoryId: repo.id, createdById: actor.id, codeHash: sha256(code), branch: input.branch, directory: input.directory, command: input.command, expiresAt, createdAt: now },
      });
      await this.audit.record(tx, {
        action: 'deploy_target.link_issued',
        actor,
        target: { type: 'repository', id: repo.id },
        repositoryId: repo.id,
        client,
        metadata: { branch: input.branch, directory: input.directory, hasCommand: input.command !== '', expiresAt: expiresAt.toISOString() },
      });
    });
    const url = `${this.origin}${DEPLOY_PATHS.connect}/${code}`;
    return { command: `curl -fsSL ${url} | sh`, url, expiresAt: expiresAt.toISOString() };
  }

  /**
   * The install script for a code, in the language of the maintainer who
   * created the link (ADR-084). Says nothing about whether the code is valid;
   * the exchange decides. The code is only looked up, never consumed; an
   * unknown, used or expired code gets the installation's default language.
   */
  async script(code: string): Promise<string> {
    return deployConnectScript(this.origin, code, await this.issuerLocale(code));
  }

  private async issuerLocale(code: string): Promise<Locale> {
    const row = await this.prisma.deployLinkCode.findFirst({
      where: { codeHash: sha256(code), usedAt: null, expiresAt: { gt: this.clock.now() } },
      select: { createdBy: { select: { locale: true } } },
    });
    return isLocale(row?.createdBy.locale) ? row.createdBy.locale : this.config.TAYYAR_DEFAULT_LOCALE;
  }

  /**
   * Consumes the code atomically and creates the target with its token.
   * Returns lines for the shell script: token, target id, clone URL, branch,
   * directory, command (may be empty).
   */
  async exchange(code: string, host: string, client: ClientContext): Promise<string> {
    const now = this.clock.now();
    return this.prisma.$transaction(async (tx) => {
      const codeHash = sha256(code);
      const { count } = await tx.deployLinkCode.updateMany({ where: { codeHash, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
      if (count !== 1) throw new BadRequestException(INVALID_DEPLOY_CODE);
      const link = await tx.deployLinkCode.findUniqueOrThrow({
        where: { codeHash },
        include: {
          createdBy: { select: { id: true, username: true, status: true } },
          repository: { select: { id: true, activeSlug: true, deletedAt: true, namespace: { select: { path: true } } } },
        },
      });
      const repo = link.repository;
      if (repo.deletedAt || repo.activeSlug === null || link.createdBy.status !== 'ACTIVE') throw new BadRequestException(INVALID_DEPLOY_CODE);
      const active = await tx.deployTarget.count({ where: { repositoryId: repo.id, revokedAt: null } });
      if (active >= DEPLOY_TARGETS_MAX) throw new ConflictException('too_many_deploy_targets');
      const token = generateDeployToken();
      const target = await tx.deployTarget.create({
        data: {
          repositoryId: repo.id,
          name: host || 'sunucu',
          branch: link.branch,
          directory: link.directory,
          command: link.command,
          tokenPrefix: token.slice(0, DEPLOY_TOKEN_DISPLAY_LENGTH),
          tokenHash: sha256(token),
          createdById: link.createdBy.id,
          createdAt: now,
        },
      });
      await this.audit.record(tx, {
        action: 'deploy_target.connected',
        actor: { type: 'USER', id: link.createdBy.id, username: link.createdBy.username },
        target: { type: 'deploy_target', id: target.id },
        repositoryId: repo.id,
        client,
        metadata: { name: target.name, branch: target.branch, directory: target.directory, prefix: target.tokenPrefix },
      });
      const url = `${this.origin}/${repo.namespace.path}/${repo.activeSlug}.git`;
      return [token, target.id, url, target.branch, target.directory, target.command].join('\n') + '\n';
    });
  }

  async revoke(grant: Grant, actor: AuditActor, id: string, client: ClientContext): Promise<void> {
    const repositoryId = grant.resource.repository.id;
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.deployTarget.updateMany({ where: { id, repositoryId, revokedAt: null }, data: { revokedAt: this.clock.now() } });
      if (count === 0) throw new NotFoundException('deploy_target_not_found');
      await this.audit.record(tx, { action: 'deploy_target.revoked', actor, target: { type: 'deploy_target', id }, repositoryId, client });
    });
  }

  /**
   * A deploy token: its live target, or null for malformed, unknown and
   * revoked ones and for repositories that are deleted. Notes the contact.
   */
  async authenticate(token: string): Promise<{ targetId: string; repositoryId: string } | null> {
    if (!isWellFormedDeployToken(token)) return null;
    const row = await this.prisma.deployTarget.findUnique({
      where: { tokenHash: sha256(token) },
      select: { id: true, repositoryId: true, revokedAt: true, lastSeenAt: true, repository: { select: { deletedAt: true } } },
    });
    if (!row || row.revokedAt || row.repository.deletedAt) return null;
    const now = this.clock.now();
    if (!row.lastSeenAt || now.getTime() - row.lastSeenAt.getTime() >= SEEN_INTERVAL_MS) {
      await this.prisma.deployTarget.updateMany({ where: { id: row.id }, data: { lastSeenAt: now } });
    }
    return { targetId: row.id, repositoryId: row.repositoryId };
  }

  /** What the server deployed (or failed to). The token is the only proof; an unknown one is refused. */
  async report(token: string, input: DeployReportRequest): Promise<boolean> {
    const auth = await this.authenticate(token);
    if (!auth) return false;
    const failed = input.status === 'failure';
    await this.prisma.deployTarget.update({
      where: { id: auth.targetId },
      data: {
        lastDeployedAt: this.clock.now(),
        lastDeployedSha: input.sha,
        lastStatus: failed ? 'FAILURE' : 'SUCCESS',
        lastFailure: failed ? (input.reason ?? 'command_failed') : null,
      },
    });
    return true;
  }
}
