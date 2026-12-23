import { realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { effectiveProtection, isLocale, protectionRefusal, type BranchChange, type Locale } from '@tayyar/shared';
import { z } from 'zod';
import { CLOCK, type Clock } from '../../core/clock/clock.js';
import { APP_CONFIG } from '../../core/config/config.module.js';
import type { AppConfig } from '../../core/config/env.js';
import { PrismaService } from '../../core/prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { BranchProtectionService, PROTECTION_MESSAGES } from '../branch-protection/branch-protection.service.js';
import { GitRunner } from '../git/git-runner.js';
import { RepoStorage } from '../git/repo-storage.js';
import { WRITE_BLOCK_MESSAGES, WriteGate } from '../git/write-gate.js';
import { decide, type Access } from '../rbac/access-policy.js';
import { RefUpdatesService } from '../ref-updates/ref-updates.service.js';
import { publishedReleaseTags } from '../releases/release-tags.js';
import { AccessService } from '../rbac/access.service.js';
import { RepositoryResolver, type ResolvedRepository } from '../repositories/repository.resolver.js';
import { localizedFinding } from '../secret-scan/secret-rules.js';
import { SecretScanService, type SecretFinding } from '../secret-scan/secret-scan.service.js';
import { GitAccessService, transportActor, type TransportPrincipal } from './git-access.service.js';
import type { HookClaims } from './hook-context.service.js';

const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

function hasControlCharacter(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}
const ZERO = /^0+$/;
/** Audit records keep at most this many ref updates (the count is always there). */
const AUDIT_REFS = 100;
/** Secret findings shown to the pusher and kept in the audit record (ADR-064 §3, §6). */
const SHOWN_FINDINGS = 20;
const AUDIT_FINDINGS = 50;

/** ADR-064 §3: what was found (masked) and what to do, in the pusher's language (ADR-084). */
export function secretMessages(findings: SecretFinding[], locale: Locale = 'tr'): string[] {
  const t = PUSH_MESSAGES[locale];
  const lines = [t.secretHeader];
  for (const f of findings.slice(0, SHOWN_FINDINGS)) {
    const { label, preview } = localizedFinding(f, locale);
    lines.push(`  ${f.commit.slice(0, 7)} ${f.path}:${f.line}  ${label}  ${preview}`);
  }
  if (findings.length > SHOWN_FINDINGS) lines.push(t.secretMore(findings.length - SHOWN_FINDINGS));
  lines.push(...t.secretAdvice);
  return lines;
}

/** Push messages that were written in Turkish (ADR-064); the rest of the push texts are English for everyone. */
export const PUSH_MESSAGES: Record<Locale, { secretHeader: string; secretMore: (n: number) => string; secretAdvice: string[]; scanIncomplete: (reason: string) => string }> = {
  tr: {
    secretHeader: 'push reddedildi: gizli bilgi (secret) içeriyor olabilir. Değer gösterilmez, yalnızca ilk karakterleri:',
    secretMore: (n) => `  … ve ${n} bulgu daha.`,
    secretAdvice: [
      'Ne yapmalı:',
      "  1. Değeri koddan çıkarın; ortam değişkeni veya repo ayarlarındaki CI secret'larını kullanın.",
      '  2. Commit\'i düzeltin: son commit ise "git commit --amend", daha eskiyse "git rebase -i" ile; sonra yeniden push edin.',
      '  3. Değer gerçekse, sağlayıcısında iptal edip yenisini oluşturun: push edilmemiş olsa da bilgisayarınızda ve geçmişte duruyor.',
      'Yanlış alarm ise o satıra "tayyar:allow-secret" yorumunu ekleyin.',
    ],
    scanIncomplete: (reason) =>
      `secret taraması tamamlanamadı (${reason === 'timeout' ? 'süre doldu' : 'değişiklik çok büyük'}); push kabul edildi, lütfen gizli bilgi göndermediğinizden emin olun.`,
  },
  en: {
    secretHeader: 'push refused: it may contain a secret. Values are not shown, only their first characters:',
    secretMore: (n) => `  … and ${n} more finding(s).`,
    secretAdvice: [
      'What to do:',
      '  1. Remove the value from the code; use an environment variable or the CI secrets in the repository settings.',
      '  2. Fix the commit: "git commit --amend" for the last commit, "git rebase -i" for older ones; then push again.',
      '  3. If the value is real, revoke it at its provider and create a new one: even unpushed, it is on your computer and in the history.',
      'If this is a false alarm, add the comment "tayyar:allow-secret" to that line.',
    ],
    scanIncomplete: (reason) =>
      `the secret scan could not finish (${reason === 'timeout' ? 'timed out' : 'change too large'}); the push was accepted, please make sure you did not push a secret.`,
  },
};

export const HookRequestSchema = z.strictObject({
  updates: z
    .array(
      z.strictObject({
        oldOid: z.string().regex(OID),
        newOid: z.string().regex(OID),
        // Git has validated the name; control characters would still garble messages.
        ref: z
          .string()
          .min(1)
          .max(1024)
          .refine((ref) => !hasControlCharacter(ref)),
      }),
    )
    .max(20_000),
  quarantine: z.string().max(4096).nullable(),
});
export type HookRequest = z.infer<typeof HookRequestSchema>;
type Update = HookRequest['updates'][number];

export interface HookVerdict {
  allow: boolean;
  messages: string[];
}

interface PushContext {
  principal: TransportPrincipal;
  repo: ResolvedRepository;
  access: Access;
  gitDir: string;
  /** the pusher's account language, else the installation default (ADR-084) */
  locale: Locale;
}

const prefixed = (lines: string[]) => lines.map((l) => `Tayyar: ${l}`);

/**
 * pre-receive and post-receive decisions (GIT_ENGINE §9, ADR-040 §7-9). The
 * hook only carries the ref updates; everything is re-checked here at push
 * time: the user is still ACTIVE, the credential still valid, the
 * repository not deleted, push still allowed, branch protection rules
 * (ADR-043 §4) satisfied.
 */
@Injectable()
export class PushPolicyService {
  private readonly logger = new Logger('PushPolicy');

  constructor(
    private readonly prisma: PrismaService,
    private readonly repositories: RepositoryResolver,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly gitAccess: GitAccessService,
    private readonly runner: GitRunner,
    private readonly storage: RepoStorage,
    private readonly gate: WriteGate,
    private readonly refUpdates: RefUpdatesService,
    private readonly protection: BranchProtectionService,
    private readonly secrets: SecretScanService,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async preReceive(claims: HookClaims, request: HookRequest): Promise<HookVerdict> {
    const context = await this.context(claims);
    if (!context) return { allow: false, messages: prefixed(['permission denied.']) };
    const { principal, repo, access } = context;
    const refuse = async (reason: string, messages: string[], extra: Record<string, string[]> = {}) => {
      await this.gitAccess.recordRejected(principal, repo, claims.transport, reason, undefined, {
        refs: request.updates.slice(0, AUDIT_REFS).map((u) => u.ref),
        ...extra,
      });
      return { allow: false, messages: prefixed(messages) };
    };

    const decision = decide(access, 'repository.push');
    if (decision !== 'allow') {
      const archived = repo.ctx.isArchived && access.role !== null;
      return refuse(archived ? 'archived' : 'insufficient_permission', [archived ? 'this repository is archived (read-only).' : 'permission denied.']);
    }
    const block = await this.gate.blocked();
    if (block) return refuse(block, [WRITE_BLOCK_MESSAGES[block]]);

    const quarantine = await this.quarantineEnv(context.gitDir, request.quarantine);
    if (quarantine === null) {
      this.logger.warn(`pre-receive for ${repo.label}: quarantine path outside the repository`);
      return refuse('invalid_hook_context', ['the push could not be verified.']);
    }

    const problems = this.rules(context, request.updates);
    if (problems.length > 0) return refuse('ref_rule', problems);
    const releaseProblems = await this.releaseTagRules(context, request.updates);
    if (releaseProblems.length > 0) return refuse('release_tag', releaseProblems);

    // Force pushes are told apart in the quarantine, where the new objects are (GIT_ENGINE §9).
    const refs = await this.describe(context.gitDir, request.updates, quarantine);
    const protectedProblems = await this.protectionRules(context, refs);
    if (protectedProblems.length > 0) return refuse('branch_protection', protectedProblems);

    // ADR-064: secrets in the lines this push adds; values never leave the scan (only mask()).
    const warnings: string[] = [];
    if (repo.repository.secretScanEnabled) {
      const scan = await this.secrets.scan(
        context.gitDir,
        request.updates.map((u) => u.newOid),
        quarantine,
      );
      if (scan.complete && scan.findings.length > 0) {
        return refuse('secret_detected', secretMessages(scan.findings, context.locale), {
          findings: scan.findings.slice(0, AUDIT_FINDINGS).map((f) => `${f.rule} ${f.path}:${f.line} ${f.commit}`),
        });
      }
      if (!scan.complete && scan.reason === 'error') return refuse('secret_scan_failed', ['the push could not be verified.']);
      if (!scan.complete) {
        warnings.push(PUSH_MESSAGES[context.locale].scanIncomplete(scan.reason));
        await this.audit.record(this.prisma, {
          action: 'git.push.secret_scan_incomplete',
          actor: transportActor(principal),
          target: { type: 'repository', id: repo.repository.id },
          namespaceId: repo.namespaceId,
          repositoryId: repo.repository.id,
          metadata: { repository: repo.label, transport: claims.transport, reason: scan.reason, refs: refs.slice(0, AUDIT_REFS).map((r) => r.ref) },
        });
      }
    }
    await this.audit.record(this.prisma, {
      action: 'git.push.attempted',
      actor: transportActor(principal),
      target: { type: 'repository', id: repo.repository.id },
      namespaceId: repo.namespaceId,
      repositoryId: repo.repository.id,
      metadata: { repository: repo.label, transport: claims.transport, credential: principal.credential.kind, refCount: refs.length, refs: refs.slice(0, AUDIT_REFS) },
    });
    return { allow: true, messages: prefixed(warnings) };
  }

  async postReceive(claims: HookClaims, request: HookRequest): Promise<HookVerdict> {
    const context = await this.context(claims, { forPostReceive: true });
    if (!context) return { allow: true, messages: [] };
    const { principal, repo, gitDir } = context;
    const refs = await this.describe(gitDir, request.updates, {});
    const branches = await this.branches(gitDir);
    const now = this.clock.now();

    let defaultBranch = repo.repository.defaultBranch;
    const messages: string[] = [];
    if (!branches.includes(defaultBranch) && branches.length > 0) {
      const pushed = request.updates.filter((u) => u.ref.startsWith('refs/heads/') && !ZERO.test(u.newOid)).map((u) => u.ref.slice('refs/heads/'.length));
      const pick = pushed.length === 1 ? pushed[0]! : (['main', 'master'].find((b) => branches.includes(b)) ?? branches[0]!);
      const result = await this.runner.run({ args: ['symbolic-ref', 'HEAD', `refs/heads/${pick}`], gitDir, pool: 'write' });
      if (result.exitCode === 0) {
        defaultBranch = pick;
        messages.push(`default branch set to ${pick}.`);
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.repository.update({
        where: { id: repo.repository.id },
        data: { pushedAt: now, isEmpty: branches.length === 0, defaultBranch },
      });
      const prs = await this.refUpdates.applied(
        tx,
        {
          repository: { id: repo.repository.id, namespaceId: repo.namespaceId, label: repo.label },
          gitDir,
          actor: transportActor(principal),
          transport: claims.transport,
        },
        refs,
      );
      for (const n of prs.updated) messages.push(`pull request #${n} updated.`);
      for (const n of prs.merged) messages.push(`pull request #${n} merged.`);
      await this.audit.record(tx, {
        action: 'git.push',
        actor: transportActor(principal),
        target: { type: 'repository', id: repo.repository.id },
        namespaceId: repo.namespaceId,
        repositoryId: repo.repository.id,
        metadata: { repository: repo.label, transport: claims.transport, credential: principal.credential.kind, refCount: refs.length, refs: refs.slice(0, AUDIT_REFS) },
      });
    });
    return { allow: true, messages: prefixed(messages) };
  }

  /** Ref rules of Phase 5 (ADR-040 §8); every problem is reported, not just the first. */
  private rules(context: PushContext, updates: Update[]): string[] {
    const problems: string[] = [];
    const canTag = decide(context.access, 'tag.create') === 'allow';
    for (const u of updates) {
      if (u.ref.startsWith('refs/heads/')) {
        if (u.ref === `refs/heads/${context.repo.repository.defaultBranch}` && ZERO.test(u.newOid)) {
          problems.push(`${u.ref}: the default branch cannot be deleted.`);
        }
      } else if (u.ref.startsWith('refs/tags/')) {
        if (!canTag) problems.push(`${u.ref}: creating, moving or deleting tags needs the Maintainer role.`);
      } else {
        problems.push(`${u.ref}: only branches (refs/heads/) and tags (refs/tags/) can be pushed.`);
      }
    }
    return problems;
  }

  /**
   * Tags of published releases are never moved or deleted (ADR-044 §2),
   * whoever pushes; creating a tag is not affected.
   */
  private async releaseTagRules(context: PushContext, updates: Update[]): Promise<string[]> {
    const changed = updates.filter((u) => u.ref.startsWith('refs/tags/') && !ZERO.test(u.oldOid) && u.oldOid !== u.newOid);
    if (changed.length === 0) return [];
    const names = changed.map((u) => u.ref.slice('refs/tags/'.length));
    const released = await publishedReleaseTags(this.prisma, context.repo.repository.id, names);
    return changed
      .filter((u) => released.has(u.ref.slice('refs/tags/'.length)))
      .map((u) => `${u.ref}: the tag of a published release cannot be ${ZERO.test(u.newOid) ? 'deleted' : 'moved'}; delete the release first.`);
  }

  /**
   * Branch protection (ADR-043 §4): every protected branch the push touches
   * is checked for what the update does to it. No one bypasses a rule.
   */
  private async protectionRules(context: PushContext, refs: Array<{ ref: string; oldOid: string; newOid: string; forced: boolean }>): Promise<string[]> {
    const branches = refs.filter((r) => r.ref.startsWith('refs/heads/'));
    if (branches.length === 0) return [];
    const rules = await this.protection.rules(this.prisma, context.repo.repository.id);
    if (rules.length === 0) return [];
    const problems: string[] = [];
    for (const r of branches) {
      const protection = effectiveProtection(rules, r.ref.slice('refs/heads/'.length));
      const change: BranchChange = ZERO.test(r.oldOid) ? 'create' : ZERO.test(r.newOid) ? 'delete' : r.forced ? 'force' : 'update';
      const reason = protectionRefusal(protection, change, context.access.role);
      if (reason) problems.push(PROTECTION_MESSAGES[reason](r.ref, protection!));
    }
    return problems;
  }

  /** Re-checks everything the token was issued for; null = refuse. */
  private async context(claims: HookClaims, opts: { forPostReceive?: boolean } = {}): Promise<PushContext | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: claims.userId },
      select: { id: true, username: true, systemRole: true, status: true, locale: true },
    });
    // post-receive records what already happened, even if the user was suspended meanwhile.
    if (!user || (!opts.forPostReceive && (user.status !== 'ACTIVE' || !(await this.credentialValid(claims))))) return null;
    const repo = await this.repositories.byId(claims.repositoryId);
    if (!repo) return null;
    const access = await this.access.resolve({ userId: user.id, systemRole: user.systemRole }, repo.ctx);
    return {
      principal: { user, credential: claims.credential },
      repo,
      access,
      gitDir: this.storage.pathFor(repo.repository.id),
      locale: isLocale(user.locale) ? user.locale : this.config.TAYYAR_DEFAULT_LOCALE,
    };
  }

  private async credentialValid(claims: HookClaims): Promise<boolean> {
    if (claims.credential.kind === 'pat') {
      const pat = await this.prisma.personalAccessToken.findUnique({ where: { id: claims.credential.id } });
      return !!pat && pat.userId === claims.userId && !pat.revokedAt && pat.expiresAt > this.clock.now();
    }
    const key = await this.prisma.sshKey.findUnique({ where: { id: claims.credential.id }, select: { userId: true } });
    return key?.userId === claims.userId;
  }

  /**
   * GIT_QUARANTINE_PATH must be <repo>/objects/tmp_objdir-incoming-*; the
   * new objects live there until pre-receive accepts them. null = invalid.
   */
  private async quarantineEnv(gitDir: string, quarantine: string | null): Promise<Record<string, string> | null> {
    if (quarantine === null) return {};
    const objects = join(gitDir, 'objects');
    const [real, realObjects] = await Promise.all([realpath(quarantine).catch(() => null), realpath(objects).catch(() => null)]);
    if (!real || !realObjects || dirname(real) !== realObjects || !/^tmp_objdir-incoming-[A-Za-z0-9]+$/.test(basename(real))) return null;
    return { GIT_OBJECT_DIRECTORY: join(objects, basename(real)), GIT_ALTERNATE_OBJECT_DIRECTORIES: objects };
  }

  /** Ref updates for audit, with `forced` for branch updates that are not fast-forwards. */
  private async describe(gitDir: string, updates: Update[], env: Record<string, string>) {
    const out: Array<{ ref: string; oldOid: string; newOid: string; forced: boolean }> = [];
    for (const u of updates) {
      let forced = false;
      if (u.ref.startsWith('refs/heads/') && !ZERO.test(u.oldOid) && !ZERO.test(u.newOid)) {
        const result = await this.runner.run({
          args: ['merge-base', '--is-ancestor', u.oldOid, u.newOid],
          gitDir,
          extraEnv: env,
        });
        forced = result.exitCode !== 0;
      }
      out.push({ ref: u.ref, oldOid: u.oldOid, newOid: u.newOid, forced });
    }
    return out;
  }

  private async branches(gitDir: string): Promise<string[]> {
    const result = await this.runner.run({ args: ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads'], gitDir });
    return result.stdout.toString('utf8').split('\n').filter(Boolean);
  }
}
