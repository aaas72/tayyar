import { Readable } from 'node:stream';
import type { CiFinishRequest, CiLease, CiPagesResult, CiStepUpdate } from '@tayyar/shared';
import { LeaseLostError, type JobApi } from '../api-client.js';
import type { Docker, ExecOptions } from '../docker.js';

export const lease = (extra: Partial<CiLease> = {}): CiLease => ({
  id: '0190a000-0000-7000-8000-000000000001',
  leaseToken: 'l'.repeat(43),
  name: 'build',
  image: 'node:22',
  timeoutMinutes: 5,
  env: { CI: 'true', API_KEY: 'gizli', TAYYAR_SHA: 'a'.repeat(40) },
  steps: [
    { index: 0, name: 'Kur', script: 'npm ci' },
    { index: 1, name: 'Test', script: 'npm test' },
  ],
  run: { number: 3, repository: 'ali/site', sha: 'a'.repeat(40), branch: 'main' },
  pagesPath: null,
  locale: 'tr',
  ...extra,
});

export type ExecScript = (opts: ExecOptions, out: (text: string) => void, docker: FakeDocker) => Promise<number> | number;

export class FakeDocker implements Docker {
  images = new Set<string>(['node:22']);
  pullError: string | null = null;
  calls: string[] = [];
  specs: object[] = [];
  execs: ExecOptions[] = [];
  archives: string[] = [];
  /** what getArchive returns per path; missing paths give null */
  files = new Map<string, string>();
  gets: string[] = [];
  live = new Set<string>();
  killed = new Set<string>();
  private killers = new Map<string, () => void>();
  onExec: ExecScript = (opts) => (opts.user === '0:0' ? 0 : 0);

  async imageExists(image: string) {
    return this.images.has(image);
  }
  async pull(image: string) {
    this.calls.push(`pull ${image}`);
    if (this.pullError) throw new Error(this.pullError);
    this.images.add(image);
  }
  async create(name: string, spec: object) {
    this.calls.push(`create ${name}`);
    this.specs.push(spec);
    this.live.add('c1');
    return 'c1';
  }
  async start(id: string) {
    this.calls.push(`start ${id}`);
  }
  async putArchive(id: string, path: string, tar: Readable) {
    const chunks: Buffer[] = [];
    for await (const c of tar) chunks.push(Buffer.from(c as Buffer));
    this.archives.push(`${id}:${path}:${Buffer.concat(chunks).toString()}`);
  }
  async getArchive(id: string, path: string) {
    this.gets.push(`${id}:${path}`);
    const content = this.files.get(path);
    return content === undefined ? null : Readable.from([Buffer.from(content)]);
  }
  async exec(id: string, opts: ExecOptions, onOutput: (text: string) => void) {
    this.execs.push(opts);
    return new Promise<number>((resolve) => {
      this.killers.set(id, () => resolve(137));
      void Promise.resolve(this.onExec(opts, onOutput, this)).then(resolve);
    });
  }
  async kill(id: string) {
    this.killed.add(id);
    this.killers.get(id)?.();
  }
  async remove(id: string) {
    this.calls.push(`remove ${id}`);
    this.live.delete(id);
  }
  async listByLabel() {
    return [...this.live];
  }
  /** what diskUsage reports */
  written = 0;
  async diskUsage() {
    return this.written;
  }
}

export class FakeApi implements JobApi {
  logs: Array<[number, number | null, string]> = [];
  steps: Array<[number, CiStepUpdate]> = [];
  finished: CiFinishRequest[] = [];
  cancel = false;
  lost = false;
  heartbeats = 0;
  pagesUploads: Array<string | null> = [];
  pagesRaw: Buffer[] = [];
  pagesResult: CiPagesResult | Error = { state: 'ready', error: null };

  private guard() {
    if (this.lost) throw new LeaseLostError();
  }
  async heartbeat() {
    this.heartbeats++;
    this.guard();
    return this.cancel;
  }
  async source() {
    this.guard();
    return Readable.from([Buffer.from('TAR')]);
  }
  async log(_id: string, _lease: string, seq: number, step: number | null, content: string) {
    this.guard();
    this.logs.push([seq, step, content]);
  }
  async step(_id: string, _lease: string, index: number, update: CiStepUpdate) {
    this.guard();
    this.steps.push([index, update]);
  }
  async finish(_id: string, _lease: string, req: CiFinishRequest) {
    this.guard();
    this.finished.push(req);
  }
  async pages(_id: string, _lease: string, tar: Readable | null) {
    this.guard();
    if (tar) {
      const chunks: Buffer[] = [];
      for await (const c of tar) chunks.push(Buffer.from(c as Buffer));
      this.pagesRaw.push(Buffer.concat(chunks));
      this.pagesUploads.push(Buffer.concat(chunks).toString());
    } else this.pagesUploads.push(null);
    if (this.pagesResult instanceof Error) throw this.pagesResult;
    return this.pagesResult;
  }
  text() {
    // eslint-disable-next-line no-control-regex
    return this.logs.map((l) => l[2]).join('').replace(/\u001b\[[0-9;]*m/g, '');
  }
}
