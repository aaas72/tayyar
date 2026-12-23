import { Controller, Get, Inject, Logger, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { PatScope } from '@tayyar/shared';
import type { Request, Response } from 'express';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { clientContextOf } from '../../core/http/client-context.js';
import { GitTransportAuth } from '../auth/auth.decorators.js';
import { PatService, scopeSatisfies } from '../auth/pat.service.js';
import { GitBusyError, GitError, GitTimeoutError } from '../git/git.errors.js';
import { GitRunner } from '../git/git-runner.js';
import { NoResourcePermission } from '../rbac/permission.guard.js';
import { parseBasicAuth } from './basic-auth.js';
import { DEPLOY_TOKEN_PREFIX } from '../../core/crypto/pat-format.js';
import { DeployService } from '../deploy/deploy.service.js';
import { RepoStorage } from '../git/repo-storage.js';
import { RepositoryResolver } from '../repositories/repository.resolver.js';
import { BodyTooLargeError, byteLimit } from './byte-limit.js';
import { GitAccessService, type GitService, type TransportPrincipal } from './git-access.service.js';
import { HookContextService } from './hook-context.service.js';
import { FLUSH_PKT, pktLine } from './pkt-line.js';

const REALM = 'Basic realm="Tayyar", charset="UTF-8"';
const SCOPE: Record<GitService, PatScope> = { 'upload-pack': 'repository:read', 'receive-pack': 'repository:write' };
/** Negotiation requests (wants/haves) of upload-pack; packs only flow the other way. */
const UPLOAD_REQUEST_MAX = 100 * 1024 * 1024;
/** principal is null for a deploy token (read only, ADR-082). */
type Grant = { principal: TransportPrincipal | null; gitDir: string; repositoryId: string };

const WHY = 'Basic PAT, then GitAccessService (AccessPolicy) per request (ADR-040 §3-4)';

/**
 * Smart HTTP (ADR-012, ADR-032, ADR-040 §3-4). Nginx / Next.js map the three
 * public patterns `/<ns>/<repo>.git/…` here, outside the `/api` prefix.
 * Authentication is Basic `username:PAT` only, cookies are never read, so
 * the global session guard does not apply (GitTransportAuth). A POST must
 * carry Git's own content type: a browser cannot send that cross-site
 * without a preflight, which nothing here answers.
 */
@Controller('git')
@GitTransportAuth()
export class GitHttpController {
  private readonly logger = new Logger('GitHttp');

  constructor(
    private readonly pats: PatService,
    private readonly access: GitAccessService,
    private readonly runner: GitRunner,
    private readonly hooks: HookContextService,
    private readonly deploy: DeployService,
    private readonly repositories: RepositoryResolver,
    private readonly storage: RepoStorage,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get(':namespace/:repo/info/refs')
  @NoResourcePermission(WHY)
  async infoRefs(
    @Req() req: Request,
    @Res() res: Response,
    @Param('namespace') namespace: string,
    @Param('repo') repo: string,
    @Query('service') service: unknown,
  ): Promise<void> {
    // Dumb HTTP is not served (ADR-032): only the two smart services.
    const svc = service === 'git-upload-pack' ? 'upload-pack' : service === 'git-receive-pack' ? 'receive-pack' : null;
    if (!svc) return plain(res, 404, 'Not found');
    const grant = await this.authorize(req, res, namespace, repo, svc);
    if (!grant) return;
    const v2 = svc === 'upload-pack' && req.get('git-protocol') === 'version=2';
    res.status(200);
    setGitHeaders(res, `application/x-git-${svc}-advertisement`);
    // Protocol v2 starts with the capability advertisement, no service line.
    if (!v2) res.write(Buffer.concat([pktLine(`# service=git-${svc}\n`), FLUSH_PKT]));
    await this.serve(req, res, svc, grant, ['--stateless-rpc', '--http-backend-info-refs'], Readable.from([]), v2);
  }

  @Post(':namespace/:repo/git-upload-pack')
  @NoResourcePermission(WHY)
  uploadPack(@Req() req: Request, @Res() res: Response, @Param('namespace') namespace: string, @Param('repo') repo: string) {
    return this.rpc(req, res, namespace, repo, 'upload-pack');
  }

  @Post(':namespace/:repo/git-receive-pack')
  @NoResourcePermission(WHY)
  receivePack(@Req() req: Request, @Res() res: Response, @Param('namespace') namespace: string, @Param('repo') repo: string) {
    return this.rpc(req, res, namespace, repo, 'receive-pack');
  }

  private async rpc(req: Request, res: Response, namespace: string, repo: string, svc: GitService): Promise<void> {
    if (req.get('content-type') !== `application/x-git-${svc}-request`) return plain(res, 415, 'Unsupported content type');
    const encoding = (req.get('content-encoding') ?? 'identity').toLowerCase();
    if (encoding !== 'identity' && encoding !== 'gzip' && encoding !== 'x-gzip') return plain(res, 415, 'Unsupported content encoding');
    const grant = await this.authorize(req, res, namespace, repo, svc);
    if (!grant) return;
    const max = svc === 'receive-pack' ? this.config.GIT_PUSH_MAX_BYTES + 1024 * 1024 : UPLOAD_REQUEST_MAX;
    // The limit applies to the compressed and to the decompressed body; any
    // failure on the way reaches the runner as an error of `body`.
    const body = new PassThrough();
    const stages = encoding === 'identity' ? [byteLimit(max)] : [byteLimit(max), createGunzip(), byteLimit(max)];
    const failed = { error: null as Error | null };
    pipeline([req, ...stages, body]).catch((error: unknown) => {
      failed.error = error as Error;
      body.destroy(error as Error);
    });
    res.status(200);
    setGitHeaders(res, `application/x-git-${svc}-result`);
    await this.serve(req, res, svc, grant, ['--stateless-rpc'], body, svc === 'upload-pack' && req.get('git-protocol') === 'version=2', failed);
  }

  /** Basic PAT, scope, then the repository decision; answers the client itself when refused. */
  private async authorize(
    req: Request,
    res: Response,
    namespace: string,
    repoWithSuffix: string,
    svc: GitService,
  ): Promise<Grant | null> {
    const client = clientContextOf(req);
    const credentials = parseBasicAuth(req.get('authorization'));
    if (credentials?.password.startsWith(DEPLOY_TOKEN_PREFIX)) return this.authorizeDeploy(res, credentials.password, namespace, repoWithSuffix, svc);
    const pat = credentials ? await this.pats.authenticate(credentials.password, client) : null;
    // A Git client forgets stored credentials on 401: only for missing or wrong ones.
    if (!credentials || !pat || pat.user.username !== credentials.username.toLowerCase()) {
      res.setHeader('WWW-Authenticate', REALM);
      plain(res, 401, credentials ? 'Invalid username or token' : 'Authentication required');
      return null;
    }
    if (!scopeSatisfies(pat.scopes, SCOPE[svc])) {
      plain(res, 403, `The token needs the ${SCOPE[svc]} scope`);
      return null;
    }
    const slug = repoWithSuffix.endsWith('.git') ? repoWithSuffix.slice(0, -4) : null;
    const principal: TransportPrincipal = { user: pat.user, credential: { kind: 'pat', id: pat.tokenId } };
    const decision = slug ? await this.access.authorize(principal, namespace, slug, svc, 'https', client) : null;
    if (!decision || !decision.ok) {
      if (decision?.status === 403) {
        plain(res, 403, decision.reason === 'archived' ? 'This repository is archived (read-only)' : 'Permission denied');
      } else {
        plain(res, 404, 'Repository not found');
      }
      return null;
    }
    return { principal, gitDir: decision.gitDir, repositoryId: decision.repo.repository.id };
  }

  /**
   * A deploy token (ADR-082): reads the one repository it was made for and
   * nothing else. It never pushes. A token for another repository gets the
   * same answer as a repository that does not exist.
   */
  private async authorizeDeploy(res: Response, token: string, namespace: string, repoWithSuffix: string, svc: GitService): Promise<Grant | null> {
    const target = await this.deploy.authenticate(token);
    if (!target) {
      res.setHeader('WWW-Authenticate', REALM);
      plain(res, 401, 'Invalid username or token');
      return null;
    }
    if (svc !== 'upload-pack') {
      plain(res, 403, 'A deploy token can only read');
      return null;
    }
    const slug = repoWithSuffix.endsWith('.git') ? repoWithSuffix.slice(0, -4) : null;
    const repo = slug ? await this.repositories.byPath(namespace, slug) : null;
    if (!repo || repo.repository.id !== target.repositoryId || !(await this.storage.exists(repo.repository.id))) {
      plain(res, 404, 'Repository not found');
      return null;
    }
    return { principal: null, gitDir: this.storage.pathFor(repo.repository.id), repositoryId: repo.repository.id };
  }

  private async serve(
    req: Request,
    res: Response,
    svc: GitService,
    grant: Grant,
    flags: string[],
    input: Readable,
    v2: boolean,
    body: { error: Error | null } = { error: null },
  ): Promise<void> {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    const extraEnv: Record<string, string> = v2 ? { GIT_PROTOCOL: 'version=2' } : {};
    if (svc === 'receive-pack') {
      // Only a person's token gets here: authorizeDeploy refuses receive-pack.
      if (!grant.principal) throw new GitError('push without a principal');
      Object.assign(extraEnv, this.hooks.environment(grant.repositoryId, grant.principal, 'https'));
    }
    try {
      await this.runner.stream({ args: [svc, ...flags], gitDir: grant.gitDir, input, output: res, signal: controller.signal, extraEnv });
      res.end();
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      res.removeHeader('Content-Type');
      if (error instanceof GitBusyError) {
        res.setHeader('Retry-After', '5');
        plain(res, 503, 'Too many Git operations, try again shortly');
      } else if (body.error instanceof BodyTooLargeError) {
        plain(res, 413, 'Request too large');
      } else if (body.error) {
        plain(res, 400, 'Invalid request body');
      } else if (error instanceof GitTimeoutError) {
        plain(res, 504, 'Timed out');
      } else {
        if (!(error instanceof GitError)) this.logger.error(error instanceof Error ? error.message : String(error));
        plain(res, 500, 'Internal error');
      }
    }
  }
}

function setGitHeaders(res: Response, contentType: string): void {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'no-cache, max-age=0, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', 'Fri, 01 Jan 1980 00:00:00 GMT');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

/** Git prints text/plain error bodies to the user. */
function plain(res: Response, status: number, message: string): void {
  res.status(status).type('text/plain; charset=utf-8').setHeader('Cache-Control', 'no-store');
  res.send(`${message}\n`);
}
