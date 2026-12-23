import { containerSpec, jobEnv, runJob } from './job.js';
import { FakeApi, FakeDocker, lease } from './testing/fakes.js';

const config = { network: 'tayyar-ci-jobs', httpProxy: null, noProxy: '', memoryBytes: 4 * 1024 ** 3, nanoCpus: 2e9, pidsLimit: 1024 };

describe('runJob', () => {
  it('runs the steps in order as uid 1000 in the workspace and reports success', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    docker.onExec = (opts, out) => {
      if (opts.user !== '0:0') out(`ran ${opts.cmd.at(-1)}\n`);
      return 0;
    };
    const result = await runJob(lease(), { api, docker, config });
    expect(result.reported).toEqual({ state: 'SUCCESS' });
    expect(api.finished).toEqual([{ state: 'SUCCESS' }]);
    expect(api.steps).toEqual([
      [0, { state: 'RUNNING' }],
      [0, { state: 'SUCCESS', exitCode: 0 }],
      [1, { state: 'RUNNING' }],
      [1, { state: 'SUCCESS', exitCode: 0 }],
    ]);
    expect(docker.execs.map((e) => [e.user, e.cmd])).toEqual([
      ['0:0', ['mkdir', '-p', '/workspace', '/home/ci']],
      ['0:0', ['chown', '-R', '1000:1000', '/workspace', '/home/ci']],
      ['1000:1000', ['/bin/sh', '-e', '-c', 'npm ci']],
      ['1000:1000', ['/bin/sh', '-e', '-c', 'npm test']],
    ]);
    expect(docker.execs[2]).toMatchObject({ workdir: '/workspace' });
    expect(docker.archives).toEqual(['c1:/workspace:TAR']);
    expect(docker.calls).toEqual([`create tayyar-ci-${lease().id}`, 'start c1', 'remove c1']);
    // step output carries its step; the platform lines have none
    expect(api.logs.find((l) => l[2].includes('ran npm test'))?.[1]).toBe(1);
    expect(api.logs[0]![1]).toBeNull();
    expect(api.text()).toContain('$ npm ci');
    // job output may contain anything; the env never goes to the log
    expect(api.text()).not.toContain('gizli');
  });

  it('a failing step fails the job; later steps do not run', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    docker.onExec = (opts) => (opts.cmd.at(-1) === 'npm ci' ? 2 : 0);
    expect((await runJob(lease(), { api, docker, config })).reported).toEqual({ state: 'FAILURE' });
    expect(api.steps).toEqual([
      [0, { state: 'RUNNING' }],
      [0, { state: 'FAILURE', exitCode: 2 }],
    ]);
    expect(docker.execs.filter((e) => e.user === '1000:1000')).toHaveLength(1);
    expect(api.text()).toContain('Adım 2 çıkış koduyla bitti.');
    expect(docker.live.size).toBe(0);
  });

  it('pulls a missing image; a failed pull is an error with a short message', async () => {
    const docker = new FakeDocker();
    docker.images.clear();
    docker.pullError = 'manifest unknown';
    const api = new FakeApi();
    expect((await runJob(lease(), { api, docker, config })).reported).toEqual({ state: 'ERROR', error: 'İmaj indirilemedi: node:22' });
    expect(docker.calls).toEqual(['pull node:22']);
    expect(api.text()).toContain('manifest unknown');
  });

  it('writes its own lines and errors in the lease language (ADR-084)', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    docker.onExec = (opts) => (opts.cmd.at(-1) === 'npm ci' ? 2 : 0);
    expect((await runJob(lease({ locale: 'en' }), { api, docker, config })).reported).toEqual({ state: 'FAILURE' });
    expect(api.text()).toContain('[Tayyar] Image: node:22');
    expect(api.text()).toContain('[Tayyar] Source ready: aaaaaaaaaaaa (main)');
    expect(api.text()).toContain('[Tayyar] Step exited with code 2.');
    expect(api.text()).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);

    const missing = new FakeDocker();
    missing.images.clear();
    missing.pullError = 'manifest unknown';
    expect((await runJob(lease({ locale: 'en' }), { api: new FakeApi(), docker: missing, config })).reported).toEqual({ state: 'ERROR', error: 'Could not pull the image: node:22' });
  });

  it('a cancel from the heartbeat kills the container and reports CANCELLED', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    docker.onExec = (opts) => (opts.user === '0:0' ? 0 : new Promise<number>(() => {}));
    const job = runJob(lease(), { api, docker, config, heartbeatMs: 10 });
    await vi.waitFor(() => expect(api.steps.length).toBe(1));
    api.cancel = true;
    expect((await job).reported).toEqual({ state: 'CANCELLED' });
    expect(docker.killed.has('c1')).toBe(true);
    expect(api.steps).toEqual([[0, { state: 'RUNNING' }]]);
    expect(docker.live.size).toBe(0);
  });

  it('the timeout kills the container and reports an error', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    docker.onExec = (opts) => (opts.user === '0:0' ? 0 : new Promise<number>(() => {}));
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
    try {
      const job = runJob(lease({ timeoutMinutes: 1 }), { api, docker, config });
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await job).reported).toEqual({ state: 'ERROR', error: 'Süre aşıldı (1 dk).' });
    } finally {
      vi.useRealTimers();
    }
    expect(docker.killed.has('c1')).toBe(true);
  });

  it('a job that writes past the disk limit is stopped before it fills the server', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    docker.onExec = (opts) => (opts.user === '0:0' ? 0 : new Promise<number>(() => {}));
    const job = runJob(lease(), { api, docker, config: { ...config, diskBytes: 1024 ** 3 }, diskCheckMs: 10 });
    await vi.waitFor(() => expect(api.steps.length).toBe(1));
    docker.written = 1024 ** 3 - 1;
    await new Promise((r) => setTimeout(r, 50));
    expect(docker.killed.has('c1')).toBe(false);
    docker.written = 1024 ** 3 + 1;
    expect((await job).reported).toEqual({ state: 'ERROR', error: 'İş disk sınırını aştı (1 GB yazılabilir); büyük dosyaları silin ya da yöneticinizden sınırı yükseltmesini isteyin.' });
    expect(docker.killed.has('c1')).toBe(true);
    expect(docker.live.size).toBe(0);
  });

  it('a lost lease stops the job and reports nothing', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    docker.onExec = (opts) => (opts.user === '0:0' ? 0 : new Promise<number>(() => {}));
    const job = runJob(lease(), { api, docker, config, heartbeatMs: 10 });
    await vi.waitFor(() => expect(api.steps.length).toBe(1));
    api.lost = true;
    expect((await job).reported).toBeNull();
    expect(api.finished).toEqual([]);
    expect(docker.live.size).toBe(0);
  });

  it('runner shutdown ends the job with an error', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    const shutdown = new AbortController();
    docker.onExec = (opts) => (opts.user === '0:0' ? 0 : new Promise<number>(() => {}));
    const job = runJob(lease(), { api, docker, config, shutdown: shutdown.signal });
    await vi.waitFor(() => expect(api.steps.length).toBe(1));
    shutdown.abort();
    expect((await job).reported).toEqual({ state: 'ERROR', error: 'Çalıştırıcı durduruldu; iş yarıda kaldı.' });
  });

  it('a failing setup command is a runner error, not a job failure', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    docker.onExec = (opts) => (opts.cmd[0] === 'chown' ? 1 : 0);
    const result = await runJob(lease(), { api, docker, config });
    expect(result.reported?.state).toBe('ERROR');
    expect(result.reported?.error).toMatch(/^Çalıştırıcı hatası: hazırlık komutu başarısız \(chown/);
    expect(api.steps).toEqual([]);
  });
});

describe('runJob and Pages (ADR-066 §6)', () => {
  it('uploads the folder after a successful job; the job stays a success whatever Pages says', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    docker.files.set('/workspace/dist', 'DIST-TAR');
    expect((await runJob(lease({ pagesPath: 'dist' }), { api, docker, config })).reported).toEqual({ state: 'SUCCESS' });
    expect(docker.gets).toEqual(['c1:/workspace/dist']);
    expect(api.pagesUploads).toEqual(['DIST-TAR']);
    expect(api.text()).toContain('Pages: yüklendi');

    const rejected = new FakeApi();
    rejected.pagesResult = { state: 'failed', error: 'Yayın reddedildi, dosyalarda gizli bilgi var: app.js' };
    expect((await runJob(lease({ pagesPath: 'dist' }), { api: rejected, docker, config })).reported).toEqual({ state: 'SUCCESS' });
    expect(rejected.text()).toContain('Pages: yayın reddedildi: Yayın reddedildi, dosyalarda gizli bilgi var: app.js');

    const broken = new FakeApi();
    broken.pagesResult = new Error('ağ hatası');
    expect((await runJob(lease({ pagesPath: 'dist' }), { api: broken, docker, config })).reported).toEqual({ state: 'SUCCESS' });
    expect(broken.text()).toContain('Pages: yüklenemedi: ağ hatası');
  });

  it('a missing folder is reported as missing; the root is the workspace', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    await runJob(lease({ pagesPath: 'build' }), { api, docker, config });
    expect(api.pagesUploads).toEqual([null]);
    docker.files.set('/workspace', 'ROOT');
    await runJob(lease({ pagesPath: '' }), { api, docker, config });
    expect(api.pagesUploads).toEqual([null, 'ROOT']);
  });

  it('nothing is uploaded without a Pages path or after a failed step', async () => {
    const docker = new FakeDocker();
    const api = new FakeApi();
    docker.files.set('/workspace/dist', 'X');
    await runJob(lease(), { api, docker, config });
    docker.onExec = (opts) => (opts.user === '0:0' ? 0 : 1);
    await runJob(lease({ pagesPath: 'dist' }), { api, docker, config });
    expect(docker.gets).toEqual([]);
    expect(api.pagesUploads).toEqual([]);
  });
});

describe('job container', () => {
  it('is unprivileged, limited, labelled and only on the CI network', () => {
    const spec = containerSpec(lease(), config) as { User: string; Labels: object; HostConfig: Record<string, unknown> };
    expect(spec.User).toBe('0:0');
    expect(spec.Labels).toEqual({ 'tayyar.ci': '1', 'tayyar.ci.job': lease().id });
    expect(spec.HostConfig).toMatchObject({
      NetworkMode: 'tayyar-ci-jobs',
      Memory: 4 * 1024 ** 3,
      MemorySwap: 4 * 1024 ** 3,
      NanoCpus: 2e9,
      PidsLimit: 1024,
      CapDrop: ['ALL'],
      CapAdd: ['CHOWN', 'FOWNER'],
      SecurityOpt: ['no-new-privileges:true'],
      Privileged: false,
      Binds: [],
      Mounts: [],
      Devices: [],
    });
    expect(JSON.stringify(spec)).not.toContain('docker.sock');
    expect(spec.HostConfig.Runtime).toBeUndefined();
    expect((containerSpec(lease(), { ...config, runtime: 'runsc' }) as { HostConfig: { Runtime: string } }).HostConfig.Runtime).toBe('runsc');
    // secrets go to the steps only, not into the container definition
    expect(JSON.stringify(spec)).not.toContain('gizli');
  });

  it('step env: proxy first, the lease env over it, HOME last', () => {
    expect(jobEnv(lease({ env: { A: '1', HTTP_PROXY: 'mine' } }), { ...config, httpProxy: 'http://proxy:3128', noProxy: 'localhost' })).toEqual([
      'HTTP_PROXY=mine',
      'HTTPS_PROXY=http://proxy:3128',
      'http_proxy=http://proxy:3128',
      'https_proxy=http://proxy:3128',
      'NO_PROXY=localhost',
      'no_proxy=localhost',
      'A=1',
      'HOME=/home/ci',
    ]);
  });
});
