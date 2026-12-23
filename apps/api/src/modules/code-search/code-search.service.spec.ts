import { ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { CodeSearchService } from './code-search.service.js';

const repo = { id: '00000000-0000-7000-8000-00000000000a', slug: 'site', defaultBranch: 'main', isEmpty: false, namespace: { path: 'ayse' } };
const service = (error: unknown) =>
  new CodeSearchService(
    {
      repository: { findMany: async () => [repo] },
      $transaction: async () => {
        throw error;
      },
    } as never,
    { CODE_SEARCH_ENABLED: true, CODE_SEARCH_TIMEOUT_MS: 5000 } as never,
  );

describe('CodeSearchService timeouts (ADR-068 §6)', () => {
  it('a cancelled statement becomes 503 search_timeout; other errors pass through', async () => {
    const timeout = Object.assign(new Error('canceling statement due to statement timeout'), { code: 'P2010', meta: { code: '57014' } });
    const scope = { kind: 'repository' as const, repositoryId: repo.id };
    await expect(service(timeout).search(scope, 'useAuth', 1)).rejects.toEqual(new ServiceUnavailableException('search_timeout'));
    await expect(service(new Error('boom')).search(scope, 'useAuth', 1)).rejects.toThrow('boom');
  });
});
