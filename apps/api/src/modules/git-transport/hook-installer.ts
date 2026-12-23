import { chmod, mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { RepoStorage } from '../git/repo-storage.js';
import { hookScript, type HookName } from './hook-script.js';

const HOOKS: HookName[] = ['pre-receive', 'post-receive'];

/**
 * Writes the platform hooks into <storage>/hooks at startup (ADR-040 §7):
 * every repository points there and receive-pack is started with
 * core.hooksPath pointing there too. The shebang names this process's Node
 * binary, so the hook never depends on PATH. Writes are atomic (rename).
 */
@Injectable()
export class HookInstaller implements OnModuleInit {
  constructor(private readonly storage: RepoStorage) {}

  async onModuleInit(): Promise<void> {
    await this.install(process.execPath);
  }

  async install(nodeBinary: string): Promise<void> {
    await mkdir(this.storage.hooks, { recursive: true, mode: 0o700 });
    await this.put('package.json', '{ "type": "commonjs" }\n', 0o400);
    for (const name of HOOKS) await this.put(name, hookScript(name, nodeBinary), 0o500);
  }

  private async put(name: string, content: string, mode: number): Promise<void> {
    const target = join(this.storage.hooks, name);
    const temp = `${target}.${process.pid}.tmp`;
    await writeFile(temp, content, { mode: 0o600 });
    await chmod(temp, mode);
    await rename(temp, target);
  }
}
