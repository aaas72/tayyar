import { z } from 'zod';
import { PasswordInputSchema } from './password.js';

export const MFA_PATHS = {
  verify: '/api/v1/auth/mfa/verify',
  totpSetup: '/api/v1/auth/mfa/totp/setup',
  totpConfirm: '/api/v1/auth/mfa/totp/confirm',
  totpDisable: '/api/v1/auth/mfa/totp/disable',
  recoveryCodes: '/api/v1/auth/mfa/recovery-codes',
} as const;

/** 6-digit TOTP code; spaces are tolerated ("123 456"). */
export const TotpCodeSchema = z
  .string()
  .transform((v) => v.replace(/\s/g, ''))
  .pipe(z.string().regex(/^\d{6}$/, 'totp_code_invalid'));

/** XXXX-XXXX-XXXX-XXXX (base32); case, spaces and hyphens are tolerated. */
export const RecoveryCodeSchema = z
  .string()
  .max(40)
  .transform((v) => v.toUpperCase().replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^[A-Z2-7]{16}$/, 'recovery_code_invalid'));

/** Second login step: exactly one of code / recoveryCode. */
export const MfaVerifyRequestSchema = z.union([
  z.strictObject({ code: TotpCodeSchema }),
  z.strictObject({ recoveryCode: RecoveryCodeSchema }),
]);
export type MfaVerifyRequest = z.infer<typeof MfaVerifyRequestSchema>;

export const TotpSetupRequestSchema = z.strictObject({ password: PasswordInputSchema });
export const TotpSetupResponseSchema = z.object({
  /** base32, for manual entry */
  secret: z.string(),
  otpauthUri: z.string().startsWith('otpauth://totp/'),
});
export type TotpSetupResponse = z.infer<typeof TotpSetupResponseSchema>;

export const TotpConfirmRequestSchema = z.strictObject({ code: TotpCodeSchema });

/** Shown once; the server keeps only hashes. */
export const RecoveryCodesResponseSchema = z.object({ recoveryCodes: z.array(z.string()).length(10) });
export type RecoveryCodesResponse = z.infer<typeof RecoveryCodesResponseSchema>;

export const PasswordAndCodeRequestSchema = z.strictObject({ password: PasswordInputSchema, code: TotpCodeSchema });

export const PasswordChangeRequestSchema = z.strictObject({
  currentPassword: PasswordInputSchema,
  newPassword: PasswordInputSchema,
  /** Required when the user has MFA enabled. */
  code: TotpCodeSchema.optional(),
});
export type PasswordChangeRequest = z.infer<typeof PasswordChangeRequestSchema>;
