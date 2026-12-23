import { existsSync } from 'node:fs';
import { DockerClient } from './docker.js';
import { runJob } from './job.js';
import { FakeApi, lease } from './testing/fakes.js';

/**
 * Against the real Docker daemon (PHASE_12 plan P12-07): only with
 * TAYYAR_DOCKER_TESTS=1 (`pnpm --filter @tayyar/runner test:docker`). Uses
 * alpine:3 and the default bridge network; the egress firewall of the
 * ci-jobs network is an installation rule and checked on staging.
 */
const SOCKET = process.env.DOCKER_SOCKET ?? (existsSync('/var/run/docker.sock') ? '/var/run/docker.sock' : `${process.env.HOME}/.docker/run/docker.sock`);
const enabled = process.env.TAYYAR_DOCKER_TESTS === '1';

describe.skipIf(!enabled)('runner against Docker (integration)', () => {
  const docker = new DockerClient(SOCKET);
  const config = { network: 'bridge', httpProxy: null, noProxy: '', memoryBytes: 512 * 1024 * 1024, nanoCpus: 1e9, pidsLimit: 256 };
  const tar = async () => {
    // a one-file tar built by hand: 512-byte header + content + padding + two empty blocks
    const content = Buffer.from('<h1>site</h1>\n');
    const header = Buffer.alloc(512);
    header.write('index.html', 0);
    header.write('0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124);
    header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136);
    header.write('        ', 148);
    header.write('0', 156);
    header.write('ustar\0', 257);
    header.write('00', 263);
    let sum = 0;
    for (const b of header) sum += b;
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
    const pad = Buffer.alloc((512 - (content.length % 512)) % 512);
    return Buffer.concat([header, content, pad, Buffer.alloc(1024)]);
  };
  const api = async () => {
    const a = new FakeApi();
    const body = await tar();
    a.source = async () => (await import('node:stream')).Readable.from([body]);
    return a;
  };

  beforeAll(async () => {
    await docker.ping();
    if (!(await docker.imageExists('alpine:3'))) await docker.pull('alpine:3');
  }, 120_000);

  it('steps run as uid 1000 without capabilities, in the workspace, with the source, no Docker socket; the container is removed', async () => {
    const a = await api();
    const script = [
      'id -u; id -g',
      'grep CapEff /proc/self/status',
      'pwd; cat index.html; touch new-file && echo writable',
      'test ! -e /var/run/docker.sock && echo no-socket',
      'echo "home=$HOME sha=$TAYYAR_SHA"',
      'grep NoNewPrivs /proc/self/status',
    ].join('\n');
    const result = await runJob(lease({ image: 'alpine:3', steps: [{ index: 0, name: 'probe', script }] }), { api: a, docker, config });
    const out = a.text();
    expect(result.reported).toEqual({ state: 'SUCCESS' });
    expect(out).toMatch(/^1000$/m);
    expect(out).toMatch(/CapEff:\s+0000000000000000/);
    expect(out).toContain('/workspace');
    expect(out).toContain('<h1>site</h1>');
    expect(out).toContain('writable');
    expect(out).toContain('no-socket');
    expect(out).toContain(`home=/home/ci sha=${'a'.repeat(40)}`);
    expect(out).toMatch(/NoNewPrivs:\s+1/);
    expect(await docker.listByLabel(`tayyar.ci.job=${lease().id}`)).toEqual([]);
  }, 120_000);

  it('Pages: the job folder comes out of the container as a tar named after it; a missing folder is null', async () => {
    const a = await api();
    const script = 'mkdir -p dist/assets && echo built > dist/index.html && echo js > dist/assets/app.js';
    const result = await runJob(lease({ image: 'alpine:3', pagesPath: 'dist', steps: [{ index: 0, name: 'build', script }] }), { api: a, docker, config });
    expect(result.reported).toEqual({ state: 'SUCCESS' });
    expect(a.pagesUploads).toHaveLength(1);
    const tarText = a.pagesUploads[0]!;
    expect(tarText).toContain('dist/index.html');
    expect(tarText).toContain('dist/assets/app.js');
    expect(tarText).toContain('built\n');
    if (process.env.TAYYAR_PAGES_TAR_OUT) (await import('node:fs')).writeFileSync(process.env.TAYYAR_PAGES_TAR_OUT, a.pagesRaw[0]!);

    const b = await api();
    await runJob(lease({ image: 'alpine:3', pagesPath: 'out', steps: [{ index: 0, name: 'build', script: 'true' }] }), { api: b, docker, config });
    expect(b.pagesUploads).toEqual([null]);
  }, 120_000);

  it('a failing command fails the job with its exit code; root-only actions are refused', async () => {
    const a = await api();
    const result = await runJob(
      lease({ image: 'alpine:3', steps: [{ index: 0, name: 'root', script: 'touch /etc/x 2>/dev/null && echo wrote-etc || echo no-etc\nchown 0 index.html 2>/dev/null && echo chowned || echo no-chown\nexit 4' }] }),
      { api: a, docker, config },
    );
    expect(result.reported).toEqual({ state: 'FAILURE' });
    expect(a.steps.at(-1)).toEqual([0, { state: 'FAILURE', exitCode: 4 }]);
    expect(a.text()).toContain('no-etc');
    expect(a.text()).toContain('no-chown');
  }, 120_000);

  it('a job writing past the disk limit is stopped and its container removed', async () => {
    const a = await api();
    // 600 MB into the workspace, then wait: only the disk check can end it
    const script = 'dd if=/dev/zero of=big bs=1M count=600 2>/dev/null; echo written; sleep 600';
    const result = await runJob(lease({ image: 'alpine:3', steps: [{ index: 0, name: 'fill', script }] }), {
      api: a,
      docker,
      config: { ...config, diskBytes: 512 * 1024 * 1024 },
      diskCheckMs: 500,
    });
    expect(a.text()).toContain('written');
    expect(result.reported).toMatchObject({ state: 'ERROR', error: expect.stringContaining('disk sınırını aştı') });
    expect(await docker.listByLabel(`tayyar.ci.job=${lease().id}`)).toEqual([]);
  }, 120_000);

  it('the timeout kills a step that never ends', async () => {
    const a = await api();
    const job = lease({ image: 'alpine:3', timeoutMinutes: 1, steps: [{ index: 0, name: 'sleep', script: 'sleep 600' }] });
    const started = Date.now();
    const result = await runJob(job, { api: a, docker, config });
    expect(result.reported).toEqual({ state: 'ERROR', error: 'Süre aşıldı (1 dk).' });
    expect(Date.now() - started).toBeLessThan(90_000);
    expect(await docker.listByLabel(`tayyar.ci.job=${job.id}`)).toEqual([]);
  }, 120_000);

  it('creates the job network with a fixed bridge name and no traffic between jobs, once', async () => {
    const name = `tayyar-ci-test-${process.pid}`;
    const bridge = `tyrci${process.pid % 100000}`;
    try {
      expect(await docker.ensureNetwork(name, bridge)).toBe('created');
      expect(await docker.ensureNetwork(name, bridge)).toBe('exists');
      const res = await fetchNetwork(name);
      expect(res.Options).toMatchObject({ 'com.docker.network.bridge.name': bridge, 'com.docker.network.bridge.enable_icc': 'false' });
      expect(res.Labels).toMatchObject({ 'tayyar.ci': '1' });
    } finally {
      await docker.removeNetwork(name);
    }
    expect(await docker.networkExists(name)).toBe(false);
  });
});

/** GET /networks/<name> over the socket, for the assertions above. */
async function fetchNetwork(name: string): Promise<{ Options: Record<string, string>; Labels: Record<string, string> }> {
  const { request } = await import('node:http');
  return new Promise((resolve, reject) => {
    const req = request({ socketPath: SOCKET, path: `/networks/${encodeURIComponent(name)}`, method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve(JSON.parse(body)));
    });
    req.on('error', reject);
    req.end();
  });
}
