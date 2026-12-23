import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * P9-11 (ZAP 10024): a form without method="post" that is submitted before
 * the page hydrates sends its fields as a GET query string, so a password or
 * code would land in the URL, the browser history and the Nginx access log.
 * Every form on these pages carries a password, code or token.
 */
const FILES = [
  "app/login/login-form.tsx",
  "app/login/mfa/mfa-verify-form.tsx",
  "app/forgot-password/forgot-password-form.tsx",
  "app/setup-password/setup-password-form.tsx",
  "app/mfa-setup/mfa-setup-flow.tsx",
  "app/settings/security/security-settings.tsx",
];

describe("credential forms post (P9-11)", () => {
  it.each(FILES)("%s: every <form> has method=\"post\"", (file) => {
    const forms = readFileSync(join(import.meta.dirname, file), "utf8").match(/<form\b[^>]*>/g) ?? [];
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) expect(form).toContain('method="post"');
  });
});
