import { Logger, Module, StandardSchemaValidationPipe, type DynamicModule, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AddressInfo } from 'node:net';
import { APP_CONFIG } from '../core/config/config.module.js';
import type { AppConfig } from '../core/config/env.js';
import { CiRunnerService } from '../modules/ci/ci-runner.service.js';
import { HookContextService } from '../modules/git-transport/hook-context.service.js';
import { PushPolicyService } from '../modules/git-transport/push-policy.service.js';
import { SshGatewayService } from '../modules/git-transport/ssh-gateway.service.js';
import { InternalCiController } from './internal-ci.controller.js';
import { InternalHooksController } from './internal-hooks.controller.js';
import { InternalSshController } from './internal-ssh.controller.js';

/** Services of the main application the internal controllers may use; same instances, not copies. */
const SHARED = [HookContextService, PushPolicyService, SshGatewayService, CiRunnerService] as const;

@Module({})
class InternalModule {
  static from(main: INestApplication): DynamicModule {
    return {
      module: InternalModule,
      controllers: [InternalHooksController, InternalSshController, InternalCiController],
      providers: [
        ...SHARED.map((type) => ({ provide: type, useValue: main.get(type) })),
        { provide: APP_CONFIG, useValue: main.get(APP_CONFIG) },
      ],
    };
  }
}

/**
 * The internal listener (ADR-027, ADR-040 §5): a second Nest application
 * with only the internal controllers, bound to API_INTERNAL_HOST (loopback
 * in development, the gitint alias in containers). The public application
 * has no /internal routes at all. No session guard, no CORS; each
 * controller checks its own token.
 */
export async function startInternalApp(main: INestApplication, port?: number): Promise<INestApplication> {
  const config = main.get<AppConfig>(APP_CONFIG);
  // No `logger` option: it would set Nest's global log levels and silence
  // the public application's logs too.
  const app = await NestFactory.create<NestExpressApplication>(InternalModule.from(main), { bodyParser: false });
  app.disable('x-powered-by');
  app.useBodyParser('json', { limit: '4mb' });
  app.useGlobalPipes(new StandardSchemaValidationPipe());
  await app.listen(port ?? config.API_INTERNAL_PORT, config.API_INTERNAL_HOST);
  const address = app.getHttpServer().address() as AddressInfo;
  main.get(HookContextService).useInternalAddress(config.API_INTERNAL_HOST, address.port);
  Logger.log(`Internal API listening on ${config.API_INTERNAL_HOST}:${address.port}`, 'Bootstrap');
  return app;
}
