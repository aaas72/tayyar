import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';
import { APP_CONFIG } from './core/config/config.module.js';
import { EnvValidationError, loadConfig, type AppConfig } from './core/config/env.js';
import { loadRootEnv } from './core/config/load-env.js';
import { startInternalApp } from './internal/internal-app.js';

async function bootstrap() {
  loadRootEnv();

  // Fail fast with a readable message (no values) before Nest starts.
  try {
    loadConfig();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      console.error(error.message);
      process.exit(1);
    }
    throw error;
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  configureApp(app);

  const { API_HOST, API_PORT, MFA_ENABLED, MFA_ENFORCE } = app.get<AppConfig>(APP_CONFIG);
  await app.listen(API_PORT, API_HOST);
  Logger.log(`API listening on http://${API_HOST}:${API_PORT}/api`, 'Bootstrap');
  if (!MFA_ENABLED) Logger.warn('MFA_ENABLED=false: two-step verification is off, everyone signs in with the password alone (ADR-061)', 'Bootstrap');
  else if (!MFA_ENFORCE) Logger.warn('MFA_ENFORCE=false: ADMIN and AUDITOR sign in without MFA (development only, ADR-052)', 'Bootstrap');
  // Hooks and git-ssh only (ADR-027): a separate listener and Nest
  // application sharing this one's services; it ends with the process.
  await startInternalApp(app);
}
await bootstrap();
