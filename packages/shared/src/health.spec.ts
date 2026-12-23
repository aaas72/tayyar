import { describe, expect, it } from 'vitest';
import { HealthLiveSchema, HealthReadySchema } from './health.js';

const now = new Date().toISOString();

describe('HealthLiveSchema', () => {
  it('accepts a valid live response', () => {
    expect(HealthLiveSchema.parse({ status: 'ok', uptime: 3, timestamp: now })).toBeTruthy();
  });

  it('rejects a negative uptime and a non-ISO timestamp', () => {
    expect(HealthLiveSchema.safeParse({ status: 'ok', uptime: -1, timestamp: now }).success).toBe(false);
    expect(HealthLiveSchema.safeParse({ status: 'ok', uptime: 1, timestamp: 'yesterday' }).success).toBe(false);
  });
});

describe('HealthReadySchema', () => {
  it('accepts the up and the down shape', () => {
    expect(HealthReadySchema.parse({ status: 'ok', database: 'up', uptime: 1, timestamp: now }).status).toBe('ok');
    expect(HealthReadySchema.parse({ status: 'error', database: 'down', timestamp: now }).status).toBe('error');
  });

  it('rejects inconsistent combinations', () => {
    expect(HealthReadySchema.safeParse({ status: 'ok', database: 'down', uptime: 1, timestamp: now }).success).toBe(false);
    expect(HealthReadySchema.safeParse({ status: 'error', database: 'up', timestamp: now }).success).toBe(false);
  });
});
