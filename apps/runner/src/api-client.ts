import { Readable } from 'node:stream';
import type { ReadableStream as WebReadableStream } from 'node:stream/web';
import {
  CI_LEASE_HEADER,
  CiClaimResponseSchema,
  CiHeartbeatResponseSchema,
  CiPagesResultSchema,
  type CiClaimRequest,
  type CiFinishRequest,
  type CiLease,
  type CiPagesResult,
  type CiStepUpdate,
} from '@tayyar/shared';

/** The job is no longer ours (finished, swept, cancelled by the platform): stop without reporting. */
export class LeaseLostError extends Error {
  constructor() {
    super('lease lost');
  }
}

export class ApiError extends Error {
  constructor(readonly status: number) {
    super(`internal API answered ${status}`);
  }
}

/** Job-scoped calls of the internal API, as a job sees them. */
export interface JobApi {
  heartbeat(id: string, lease: string): Promise<boolean>;
  source(id: string, lease: string): Promise<Readable>;
  log(id: string, lease: string, seq: number, step: number | null, content: string): Promise<void>;
  step(id: string, lease: string, index: number, update: CiStepUpdate): Promise<void>;
  finish(id: string, lease: string, req: CiFinishRequest): Promise<void>;
  /** ADR-066 §6: the job's Pages folder as a tar, or null when it was not there */
  pages(id: string, lease: string, tar: Readable | null): Promise<CiPagesResult>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The runner side of /internal/ci (ADR-060 §4). Calls are retried a few
 * times on network errors and 5xx (the lease outlives them); 409 is final.
 */
export class ApiClient implements JobApi {
  constructor(
    private readonly base: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly retryMs = 1000,
  ) {}

  async claim(runner: CiClaimRequest['runner']): Promise<CiLease | null> {
    const res = await this.call('POST', '/internal/ci/claim', null, { runner }, 1);
    return CiClaimResponseSchema.parse(await res.json()).job;
  }

  async heartbeat(id: string, lease: string): Promise<boolean> {
    const res = await this.call('POST', `/internal/ci/jobs/${id}/heartbeat`, lease, undefined, 1);
    return CiHeartbeatResponseSchema.parse(await res.json()).cancel;
  }

  async source(id: string, lease: string): Promise<Readable> {
    const res = await this.call('GET', `/internal/ci/jobs/${id}/source`, lease);
    if (!res.body) throw new ApiError(res.status);
    return Readable.fromWeb(res.body as WebReadableStream<Uint8Array>);
  }

  async log(id: string, lease: string, seq: number, step: number | null, content: string): Promise<void> {
    await this.call('POST', `/internal/ci/jobs/${id}/log`, lease, { seq, step, content });
  }

  async step(id: string, lease: string, index: number, update: CiStepUpdate): Promise<void> {
    await this.call('POST', `/internal/ci/jobs/${id}/steps/${index}`, lease, update);
  }

  async finish(id: string, lease: string, req: CiFinishRequest): Promise<void> {
    await this.call('POST', `/internal/ci/jobs/${id}/finish`, lease, req);
  }

  /** One attempt: a stream cannot be sent twice. */
  async pages(id: string, lease: string, tar: Readable | null): Promise<CiPagesResult> {
    const res = await this.fetchImpl(`${this.base}/internal/ci/jobs/${id}/pages${tar ? '' : '?missing=1'}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${this.token}`, [CI_LEASE_HEADER]: lease, ...(tar ? { 'Content-Type': 'application/x-tar' } : {}) },
      body: tar ? (Readable.toWeb(tar) as ReadableStream<Uint8Array>) : undefined,
      ...(tar ? { duplex: 'half' } : {}),
    } as RequestInit);
    if (res.status === 409) throw new LeaseLostError();
    if (!res.ok) throw new ApiError(res.status);
    return CiPagesResultSchema.parse(await res.json());
  }

  private async call(method: string, path: string, lease: string | null, body?: object, attempts = 3): Promise<Response> {
    let last: unknown;
    for (let i = 0; i < attempts; i++) {
      if (i > 0) await sleep(this.retryMs * i);
      try {
        const res = await this.fetchImpl(`${this.base}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            ...(lease ? { [CI_LEASE_HEADER]: lease } : {}),
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        if (res.status === 409) throw new LeaseLostError();
        if (res.ok) return res;
        last = new ApiError(res.status);
        if (res.status < 500) throw last;
      } catch (error) {
        if (error instanceof LeaseLostError || (error instanceof ApiError && error.status < 500)) throw error;
        last = error;
      }
    }
    throw last;
  }
}
