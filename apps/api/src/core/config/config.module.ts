import { Global, Module } from '@nestjs/common';
import { CLOCK, systemClock } from '../clock/clock.js';
import { loadConfig, type AppConfig } from './env.js';

/** Injection token for the validated, frozen {@link AppConfig}. */
export const APP_CONFIG = Symbol('APP_CONFIG');

@Global()
@Module({
  providers: [
    { provide: APP_CONFIG, useFactory: (): AppConfig => loadConfig() },
    { provide: CLOCK, useValue: systemClock },
  ],
  exports: [APP_CONFIG, CLOCK],
})
export class ConfigModule {}
