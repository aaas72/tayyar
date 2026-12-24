import { z } from 'zod';
import { LOCALES, type Locale } from './locale.js';

/**
 * "Connect your computer" (ADR-080): a signed-in user gets a one-time code and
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

const DEVICE_TOKEN_WORDS: Record<Locale, [string, string]> = { tr: ['Bilgisayar', 'adsız'], en: ['Computer', 'unnamed'] };
/** Name of the token a link creates; one per computer name, in the person's language. */
export const deviceTokenName = (device: string, locale: Locale = 'tr'): string => {
  const [computer, unnamed] = DEVICE_TOKEN_WORDS[locale];
  return `${computer}: ${device || unnamed}`;
};
/** Every name the same computer's token may have, so a new link replaces it after a language change. */
export const deviceTokenNames = (device: string): string[] => LOCALES.map((l) => deviceTokenName(device, l));
