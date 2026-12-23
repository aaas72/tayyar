import { describe, expect, it } from 'vitest';
import { activationHint } from './admin-create.js';

describe('activationHint', () => {
  it('mentions MFA only when the first login will ask for it', () => {
    expect(activationHint({ MFA_ENABLED: true, MFA_ENFORCE: true })).toMatch(/requires setting up MFA/);
    expect(activationHint({ MFA_ENABLED: false, MFA_ENFORCE: true })).not.toMatch(/MFA/);
    expect(activationHint({ MFA_ENABLED: true, MFA_ENFORCE: false })).not.toMatch(/MFA/);
  });
});
