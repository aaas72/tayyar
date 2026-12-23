import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { DockerClient, DockerError, splitImage } from './docker.js';

const frame = (type: number, data: Buffer) => {
  const header = Buffer.alloc(8);
  header[0] = type;
  header.writeUInt32BE(data.length, 4);
  return Buffer.concat([header, data]);
};

describe('DockerClient (fake Engine API on a unix socket)', () => {
  let dir: string;
  let server: Server;
  let docker: DockerClient;
  const seen: Array<{ method: string; url: string; body: string }> = [];
  let handler: (req: IncomingMessage, body: string, res: ServerResponse) => void;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'tayyar-docker-'));
    const socket = join(dir, 'docker.sock');
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        seen.push({ method: req.method!, url: req.url!, body });
        handler(req, body, res);
      });
    });
    await new Promise<void>((r) => server.listen(socket, r));
    docker = new DockerClient(socket);
  });

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    seen.length = 0;
  });

  it('splits image references at the tag', () => {
    expect(splitImage('node:22')).toEqual({ name: 'node', tag: '22' });
    expect(splitImage('reg.local:5000/web/node:22-alpine')).toEqual({ name: 'reg.local:5000/web/node', tag: '22-alpine' });
    expect(splitImage('reg.local:5000/node')).toEqual({ name: 'reg.local:5000/node', tag: 'latest' });
  });

  it('a pull that fails inside the progress stream throws its message', async () => {
    handler = (_req, _body, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"status":"Pulling"}\n{"errorDetail":{"message":"x"},"error":"manifest for node:99 not found"}\n');
    };
    await expect(docker.pull('node:99')).rejects.toThrow('manifest for node:99 not found');
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/images/create?fromImage=node&tag=99' });
  });

  it('image existence: 200 yes, 404 no, anything else is an error with the daemon message', async () => {
    handler = (req, _body, res) => {
      const status = req.url!.includes('yes') ? 200 : req.url!.includes('no') ? 404 : 500;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(status === 500 ? '{"message":"daemon unhappy"}' : '{}');
    };
    expect(await docker.imageExists('yes:1')).toBe(true);
    expect(await docker.imageExists('no:1')).toBe(false);
    await expect(docker.imageExists('bad:1')).rejects.toEqual(new DockerError(500, 'daemon unhappy'));
    expect(seen[0]!.url).toBe('/images/yes%3A1/json');
  });

  it('exec: creates, streams demultiplexed output (UTF-8 split across frames) and returns the exit code', async () => {
    const text = Buffer.from('çıktı\n');
    handler = (req, body, res) => {
      if (req.url === '/containers/c1/exec') {
        expect(JSON.parse(body)).toEqual({ AttachStdin: false, AttachStdout: true, AttachStderr: true, Tty: false, Cmd: ['/bin/sh', '-e', '-c', 'npm test'], User: '1000:1000', Env: ['A=1'], WorkingDir: '/workspace' });
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end('{"Id":"e1"}');
      } else if (req.url === '/exec/e1/start') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.docker.multiplexed-stream' });
        res.write(frame(1, text.subarray(0, 1)));
        res.write(frame(2, Buffer.from('uyarı\n')));
        res.end(frame(1, text.subarray(1)));
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ExitCode":3,"Running":false}');
      }
    };
    let out = '';
    const code = await docker.exec('c1', { cmd: ['/bin/sh', '-e', '-c', 'npm test'], user: '1000:1000', env: ['A=1'], workdir: '/workspace' }, (t) => (out += t));
    expect(code).toBe(3);
    expect(out).toBe('uyarı\nçıktı\n');
  });

  it('puts a tar stream as application/x-tar; kill and remove tolerate a gone container', async () => {
    handler = (req, _body, res) => {
      res.writeHead(req.method === 'PUT' ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(req.method === 'PUT' ? '' : '{"message":"No such container"}');
    };
    await docker.putArchive('c1', '/workspace', Readable.from([Buffer.from('TAR')]));
    await docker.kill('c1');
    await docker.remove('c1');
    expect(seen.map((s) => [s.method, s.url, s.body])).toEqual([
      ['PUT', '/containers/c1/archive?path=%2Fworkspace', 'TAR'],
      ['POST', '/containers/c1/kill', ''],
      ['DELETE', '/containers/c1?force=true&v=true', ''],
    ]);
  });

  it('lists containers by label', async () => {
    handler = (_req, _body, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('[{"Id":"a"},{"Id":"b"}]');
    };
    expect(await docker.listByLabel('tayyar.ci=1')).toEqual(['a', 'b']);
    expect(decodeURIComponent(seen[0]!.url)).toBe('/containers/json?all=true&filters={"label":["tayyar.ci=1"]}');
  });
});
