import { relative } from 'node:path';
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { RepoStorage } from '../git/repo-storage.js';
import { SshKeysService } from '../users/ssh-keys.service.js';
import { GitAccessService, type GitService } from './git-access.service.js';
import { HookContextService } from './hook-context.service.js';

export const SshAuthorizeRequestSchema = z.strictObject({
  keyId: z.uuid(),
  service: z.enum(['git-upload-pack', 'git-receive-pack']),
  /** as the client sent it: "ns/repo.git", "/ns/repo" … */
  path: z.string().min(1).max(512),
  /** first field of SSH_CONNECTION, for audit */
  clientIp: z.union([z.ipv4(), z.ipv6()]).nullable().optional(),
});
export type SshAuthorizeRequest = z.infer<typeof SshAuthorizeRequestSchema>;

export type SshAuthorizeResponse =
  | { allowed: true; repositoryPath: string; hookToken: string }
  | { allowed: false; message: string };

const SEGMENT = '[a-z0-9][a-z0-9._-]{0,99}';
const PATH = new RegExp(`^/?(${SEGMENT})/(${SEGMENT}?)(?:\\.git)?/?$`);

/**
 * What git-ssh asks the internal API (ADR-013, ADR-040 §2): which key may
 * log in (AuthorizedKeysCommand) and whether it may run this service on
 * this repository (tayyar-serve). All decisions are made here.
 */
@Injectable()
export class SshGatewayService {
  constructor(
    private readonly keys: SshKeysService,
    private readonly access: GitAccessService,
    private readonly hooks: HookContextService,
    private readonly storage: RepoStorage,
  ) {}

  /** For AuthorizedKeysCommand: only keys of ACTIVE users. */
  async lookup(fingerprint: string): Promise<{ keyId: string; publicKey: string } | null> {
    if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)) return null;
    const found = await this.keys.activeByFingerprint(fingerprint);
    return found ? { keyId: found.key.id, publicKey: found.key.publicKey } : null;
  }

  async authorize(request: SshAuthorizeRequest): Promise<SshAuthorizeResponse> {
    const found = await this.keys.activeById(request.keyId);
    if (!found) return { allowed: false, message: 'Access denied.' };
    await this.keys.touch(found.key);
    const match = PATH.exec(request.path.toLowerCase());
    if (!match?.[1] || !match[2]) return { allowed: false, message: 'Repository not found.' };
    const service = request.service.slice('git-'.length) as GitService;
    const principal = { user: found.user, credential: { kind: 'ssh_key' as const, id: found.key.id } };
    const client = { ip: request.clientIp ?? null, userAgent: 'ssh', requestId: randomUUID() };
    const decision = await this.access.authorize(principal, match[1], match[2], service, 'ssh', client);
    if (!decision.ok) {
      if (decision.status === 404) return { allowed: false, message: 'Repository not found.' };
      return { allowed: false, message: decision.reason === 'archived' ? 'This repository is archived (read-only).' : 'Permission denied.' };
    }
    return {
      allowed: true,
      repositoryPath: relative(this.storage.root, decision.gitDir),
      hookToken: service === 'receive-pack' ? this.hooks.issue(decision.repo.repository.id, principal, 'ssh') : '',
    };
  }
}
