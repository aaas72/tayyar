import { z } from 'zod';

/**
 * "Bilgisayarını bağla" (ADR-080): a signed-in user gets a one-time code and
 * a one-line command; run in a terminal, it sets the git identity and stores
 * an access token for this computer. No password is typed in the terminal.
 */
export const DEVICE_LINK_PATHS = {
  /** POST, session only: issues a code */
  issue: '/api/v1/user/device-links',
  /** GET <connect>/<code>: the shell script; POST <connect>/exchange: code → token */
  connect: '/api/v1/connect',
} as const;

export const DEVICE_LINK_TTL_MINUTES = 10;
/** Lifetime of the token a link creates. */
export const DEVICE_LINK_TOKEN_DAYS = 365;

/** 144 random bits, base64url. */
export const DeviceLinkCodeSchema = z.string().regex(/^[A-Za-z0-9_-]{24}$/);
/** Host name of the computer, already reduced to safe characters by the script. */
export const DeviceNameSchema = z.string().regex(/^[A-Za-z0-9._-]{0,48}$/);

export const DeviceLinkSchema = z.object({
  /** `curl -fsSL <url> | sh`, ready to copy */
  command: z.string(),
  url: z.string(),
  expiresAt: z.iso.datetime(),
});
export type DeviceLink = z.infer<typeof DeviceLinkSchema>;

export const DeviceLinkExchangeRequestSchema = z.strictObject({
  code: DeviceLinkCodeSchema,
  device: DeviceNameSchema.default(''),
});
export type DeviceLinkExchangeRequest = z.infer<typeof DeviceLinkExchangeRequestSchema>;

/** Name of the token a link creates; one per computer name. */
export const deviceTokenName = (device: string): string => `Bilgisayar: ${device || 'adsız'}`;
