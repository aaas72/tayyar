import { z } from 'zod';

/** Paths of the health endpoints, relative to the API global prefix (`/api`). */
export const HEALTH_PATHS = {
  live: 'health/live',
  ready: 'health/ready',
  /** Backwards-compatible alias of `ready`. */
  legacy: 'health',
} as const;

/** `GET /api/health/live`: the process is up. Never touches the database. */
export const HealthLiveSchema = z.object({
  status: z.literal('ok'),
  uptime: z.number().int().nonnegative(),
  timestamp: z.iso.datetime(),
});
export type HealthLive = z.infer<typeof HealthLiveSchema>;

/** `GET /api/health/ready`: 200 when the database answers, 503 otherwise. */
export const HealthReadySchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    database: z.literal('up'),
    uptime: z.number().int().nonnegative(),
    timestamp: z.iso.datetime(),
  }),
  z.object({
    status: z.literal('error'),
    database: z.literal('down'),
    timestamp: z.iso.datetime(),
  }),
]);
export type HealthReady = z.infer<typeof HealthReadySchema>;
