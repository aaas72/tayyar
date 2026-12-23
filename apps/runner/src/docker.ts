import { request, type IncomingMessage } from 'node:http';
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { Demuxer } from './demux.js';

export class DockerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface ExecOptions {
  cmd: string[];
  user: string;
  env?: string[];
  workdir?: string;
}

/** What a job needs from Docker; DockerClient implements it, tests fake it. */
export interface Docker {
  imageExists(image: string): Promise<boolean>;
  pull(image: string): Promise<void>;
  create(name: string, spec: object): Promise<string>;
  start(id: string): Promise<void>;
  putArchive(id: string, path: string, tar: Readable): Promise<void>;
  /** the path as a tar stream (top entry: its own name); null if it does not exist */
  getArchive(id: string, path: string): Promise<Readable | null>;
  /** runs a command, streams its output, returns the exit code */
  exec(id: string, opts: ExecOptions, onOutput: (text: string) => void): Promise<number>;
  kill(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  listByLabel(label: string): Promise<string[]>;
  /** bytes the container has written to its own layer (workspace, /tmp, caches); null if unknown */
  diskUsage(id: string): Promise<number | null>;
}

/** `node:22` → node / 22; `reg.local:5000/web/node:22` → reg.local:5000/web/node / 22. */
export function splitImage(image: string): { name: string; tag: string } {
  const slash = image.lastIndexOf('/');
  const colon = image.lastIndexOf(':');
  if (colon <= slash) return { name: image, tag: 'latest' };
  return { name: image.slice(0, colon), tag: image.slice(colon + 1) };
}

async function readBody(res: IncomingMessage, limit = 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function errorMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as { message?: unknown };
    if (typeof parsed.message === 'string') return parsed.message;
  } catch {
    // not JSON
  }
  return body.trim().slice(0, 300) || 'docker error';
}

/**
 * The Docker Engine API over the unix socket with plain `http` (ADR-060 §4):
 * no docker CLI, no shell. Paths are built here; values are URL-encoded.
 */
export class DockerClient implements Docker {
  constructor(private readonly socketPath: string) {}

  private send(method: string, path: string, body?: object | Readable, headers: Record<string, string> = {}): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const isStream = body !== undefined && typeof (body as Readable).pipe === 'function';
      const req = request(
        {
          socketPath: this.socketPath,
          method,
          path,
          headers: {
            Host: 'docker',
            ...(body === undefined ? {} : { 'Content-Type': isStream ? 'application/x-tar' : 'application/json' }),
            ...headers,
          },
        },
        resolve,
      );
      req.on('error', reject);
      if (body === undefined) req.end();
      else if (isStream) {
        const stream = body as Readable;
        stream.on('error', (e) => req.destroy(e));
        stream.pipe(req);
      } else req.end(JSON.stringify(body));
    });
  }

  private async call<T>(method: string, path: string, body?: object | Readable, ok: number[] = [200, 201, 204]): Promise<{ status: number; data: T | null }> {
    const res = await this.send(method, path, body);
    const text = await readBody(res);
    const status = res.statusCode ?? 0;
    if (!ok.includes(status)) throw new DockerError(status, errorMessage(text));
    return { status, data: text ? (JSON.parse(text) as T) : null };
  }

  async ping(): Promise<void> {
    const res = await this.send('GET', '/_ping');
    await readBody(res);
    if (res.statusCode !== 200) throw new DockerError(res.statusCode ?? 0, 'docker ping failed');
  }

  async networkExists(name: string): Promise<boolean> {
    const { status } = await this.call('GET', `/networks/${encodeURIComponent(name)}`, undefined, [200, 404]);
    return status === 200;
  }

  /**
   * Creates the job network when it is missing (Compose does not create a
   * network no service joins): a bridge with a fixed Linux name, for the
   * host firewall, and no traffic between job containers. An existing
   * network is used as it is.
   */
  async ensureNetwork(name: string, bridge: string): Promise<'exists' | 'created'> {
    if (await this.networkExists(name)) return 'exists';
    const { status } = await this.call(
      'POST',
      '/networks/create',
      {
        Name: name,
        Driver: 'bridge',
        CheckDuplicate: true,
        Labels: { 'tayyar.ci': '1' },
        Options: { 'com.docker.network.bridge.name': bridge, 'com.docker.network.bridge.enable_icc': 'false' },
      },
      [201, 409],
    );
    return status === 201 ? 'created' : 'exists';
  }

  async removeNetwork(name: string): Promise<void> {
    await this.call('DELETE', `/networks/${encodeURIComponent(name)}`, undefined, [204, 404]);
  }

  async imageExists(image: string): Promise<boolean> {
    const { status } = await this.call('GET', `/images/${encodeURIComponent(image)}/json`, undefined, [200, 404]);
    return status === 200;
  }

  /** The pull answers 200 and reports failures inside its progress stream. */
  async pull(image: string): Promise<void> {
    const { name, tag } = splitImage(image);
    const res = await this.send('POST', `/images/create?${new URLSearchParams({ fromImage: name, tag })}`);
    const text = await readBody(res, 8 * 1024 * 1024);
    if (res.statusCode !== 200) throw new DockerError(res.statusCode ?? 0, errorMessage(text));
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const event = JSON.parse(line) as { error?: unknown };
        if (typeof event.error === 'string') throw new DockerError(500, event.error);
      } catch (error) {
        if (error instanceof DockerError) throw error;
      }
    }
  }

  async create(name: string, spec: object): Promise<string> {
    const { data } = await this.call<{ Id: string }>('POST', `/containers/create?${new URLSearchParams({ name })}`, spec);
    return data!.Id;
  }

  async start(id: string): Promise<void> {
    await this.call('POST', `/containers/${encodeURIComponent(id)}/start`, undefined, [204, 304]);
  }

  async putArchive(id: string, path: string, tar: Readable): Promise<void> {
    await this.call('PUT', `/containers/${encodeURIComponent(id)}/archive?${new URLSearchParams({ path })}`, tar, [200]);
  }

  async getArchive(id: string, path: string): Promise<Readable | null> {
    const res = await this.send('GET', `/containers/${encodeURIComponent(id)}/archive?${new URLSearchParams({ path })}`);
    const status = res.statusCode ?? 0;
    if (status === 200) return res;
    const text = await readBody(res);
    if (status === 404) return null;
    throw new DockerError(status, errorMessage(text));
  }

  async exec(id: string, opts: ExecOptions, onOutput: (text: string) => void): Promise<number> {
    const { data } = await this.call<{ Id: string }>('POST', `/containers/${encodeURIComponent(id)}/exec`, {
      AttachStdin: false,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      Cmd: opts.cmd,
      User: opts.user,
      Env: opts.env ?? [],
      WorkingDir: opts.workdir ?? '',
    });
    const execId = encodeURIComponent(data!.Id);
    const res = await this.send('POST', `/exec/${execId}/start`, { Detach: false, Tty: false });
    if (res.statusCode !== 200) throw new DockerError(res.statusCode ?? 0, errorMessage(await readBody(res)));
    const demux = new Demuxer();
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    for await (const chunk of res as AsyncIterable<Buffer>) {
      for (const frame of demux.push(chunk)) {
        const text = decoders[frame.stream].write(frame.data);
        if (text) onOutput(text);
      }
    }
    for (const d of Object.values(decoders)) {
      const rest = d.end();
      if (rest) onOutput(rest);
    }
    const { data: info } = await this.call<{ ExitCode: number | null; Running: boolean }>('GET', `/exec/${execId}/json`);
    // Killed with the container: no exit code; report it as a failure.
    return info?.ExitCode ?? 137;
  }

  async diskUsage(id: string): Promise<number | null> {
    const { data } = await this.call<{ SizeRw?: number }>('GET', `/containers/${encodeURIComponent(id)}/json?size=true`, undefined, [200, 404]);
    return typeof data?.SizeRw === 'number' ? data.SizeRw : null;
  }

  async kill(id: string): Promise<void> {
    await this.call('POST', `/containers/${encodeURIComponent(id)}/kill`, undefined, [204, 404, 409]);
  }

  async remove(id: string): Promise<void> {
    await this.call('DELETE', `/containers/${encodeURIComponent(id)}?force=true&v=true`, undefined, [204, 404, 409]);
  }

  async listByLabel(label: string): Promise<string[]> {
    const filters = JSON.stringify({ label: [label] });
    const { data } = await this.call<Array<{ Id: string }>>('GET', `/containers/json?${new URLSearchParams({ all: 'true', filters })}`);
    return (data ?? []).map((c) => c.Id);
  }
}
