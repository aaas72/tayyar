import {
  applyDecorators,
  BadRequestException,
  createParamDecorator,
  ForbiddenException,
  Injectable,
  NotFoundException,
  SetMetadata,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
  type Type,
} from '@nestjs/common';
import { ModuleRef, Reflector } from '@nestjs/core';
import { ReasonSchema } from '@tayyar/shared';
import type { Request } from 'express';
import { clientContextOf } from '../../core/http/client-context.js';
import { AccessService, actorOf } from './access.service.js';
import { decide, type Access, type ResourceContext } from './access-policy.js';
import type { Permission } from './permissions.js';

export const REQUIRED_PERMISSION = 'tayyar:rbac:permission';
export const NO_RESOURCE_PERMISSION = 'tayyar:rbac:none';

/** A resource found from the route, as the owning module describes it. */
export interface ResolvedResource {
  ctx: ResourceContext;
  namespaceId: string;
  /** "namespace" or "namespace/repo", for audit records */
  label: string;
}

/**
 * Implemented by the module that owns the resource table (Project,
 * Repository) and named in @RequirePermission, so Rbac never depends on
 * those modules (SYSTEM_ARCHITECTURE §5.3/5). null = not found.
 */
export interface ResourceResolver<R extends ResolvedResource = ResolvedResource> {
  resolve(req: Request): Promise<R | null>;
}

/** What the guard decided, for the handler and the service's second check. */
export interface ResourceGrant<R extends ResolvedResource = ResolvedResource> {
  resource: R;
  access: Access;
  /** ADMIN management on a resource they do not belong to (ADR-026) */
  override: { reason: string } | null;
}

declare module 'express' {
  interface Request {
    grant?: ResourceGrant;
  }
}

interface PermissionRule {
  permission: Permission;
  resolver: Type<ResourceResolver>;
  /** when the route's `param` is the caller's own id, `permission` applies instead */
  self?: { param: string; permission: Permission };
}

/**
 * The single place where resource permissions are checked (SECURITY §4.3):
 * resolve the resource, decide with AccessPolicy, answer 404 for a hidden
 * resource and 403 for a visible one, require a reason for ADMIN overrides,
 * and audit ADMIN/AUDITOR access to repositories.
 */
export function RequirePermission(
  permission: Permission,
  resolver: Type<ResourceResolver>,
  self?: PermissionRule['self'],
): MethodDecorator {
  return applyDecorators(
    SetMetadata(REQUIRED_PERMISSION, { permission, resolver, self } satisfies PermissionRule),
    UseGuards(PermissionGuard),
  );
}

/** Marks a route under a resource controller that is not about one resource (list, create). */
export const NoResourcePermission = (why: string) => SetMetadata(NO_RESOURCE_PERMISSION, why);

export const CurrentGrant = createParamDecorator((_data: unknown, ctx: ExecutionContext): ResourceGrant => {
  const grant = ctx.switchToHttp().getRequest<Request>().grant;
  if (!grant) throw new Error('CurrentGrant used on a route without @RequirePermission');
  return grant;
});

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly moduleRef: ModuleRef,
    private readonly access: AccessService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<PermissionRule | undefined>(REQUIRED_PERMISSION, context.getHandler());
    if (!rule) throw new Error('PermissionGuard without @RequirePermission');
    const req = context.switchToHttp().getRequest<Request>();
    const auth = req.auth;
    if (!auth) throw new UnauthorizedException('authentication_required');

    const resolver = this.moduleRef.get(rule.resolver, { strict: false });
    const resource = await resolver.resolve(req);
    if (!resource) throw new NotFoundException('not_found');

    const actor = actorOf(auth);
    const access = await this.access.resolve(actor, resource.ctx);
    const permission = rule.self && req.params[rule.self.param] === actor.userId ? rule.self.permission : rule.permission;
    const decision = decide(access, permission);
    if (decision === 'hidden') throw new NotFoundException('not_found');
    if (decision === 'forbidden') throw new ForbiddenException('insufficient_permission');

    const rawReason = (req.body as { reason?: unknown } | undefined)?.reason;
    let override: ResourceGrant['override'] = null;
    if (decision === 'needs_reason') {
      const reason = ReasonSchema.safeParse(rawReason);
      if (!reason.success) throw new BadRequestException('reason_required');
      override = { reason: reason.data };
    } else if (rawReason !== undefined) {
      // A reason where none is needed would make the record look like an override.
      throw new BadRequestException('reason_not_applicable');
    }

    if (access.viaSystemRole) await this.access.recordSystemAccess(auth, resource, clientContextOf(req));
    req.grant = { resource, access, override };
    return true;
  }
}

/** Second check of the guard's decision before any write (SECURITY §4.3). */
export function assertGranted(grant: ResourceGrant, permission: Permission): void {
  const decision = decide(grant.access, permission);
  if (decision === 'allow' || (decision === 'needs_reason' && grant.override)) return;
  throw decision === 'hidden' ? new NotFoundException('not_found') : new ForbiddenException('insufficient_permission');
}
