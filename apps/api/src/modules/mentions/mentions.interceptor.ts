import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { from, mergeMap, type Observable } from 'rxjs';
import { PrismaService } from '../../core/prisma/prisma.service.js';

/** Objects in a response that carry a text and its candidate mentions. */
type WithMentions = { body: string; mentions: string[] };

const isWithMentions = (v: object): v is WithMentions =>
  'mentions' in v && Array.isArray((v as { mentions: unknown }).mentions) && typeof (v as { body?: unknown }).body === 'string';

function collect(value: unknown, out: WithMentions[], depth = 0): void {
  if (depth > 8 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collect(item, out, depth + 1);
    return;
  }
  if (isWithMentions(value)) out.push(value);
  for (const child of Object.values(value)) collect(child, out, depth + 1);
}

/**
 * ADR-070 §8: the mappers list the names written in each text; this keeps
 * only those that belong to an existing user, with one query per response,
 * so the web links real people only. Deactivated users keep their link
 * (their profile still exists); unknown names stay plain text.
 */
@Injectable()
export class MentionsInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(mergeMap((value: unknown) => from(this.resolve(value))));
  }

  async resolve<T>(value: T): Promise<T> {
    const texts: WithMentions[] = [];
    collect(value, texts);
    const names = [...new Set(texts.flatMap((t) => t.mentions))];
    if (names.length === 0) return value;
    const found = new Set((await this.prisma.user.findMany({ where: { username: { in: names } }, select: { username: true } })).map((u) => u.username));
    for (const t of texts) t.mentions = t.mentions.filter((n) => found.has(n));
    return value;
  }
}
