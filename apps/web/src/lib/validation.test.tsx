import { cleanup, render } from "@testing-library/react";
import { DeployDirectorySchema } from "@tayyar/shared";
import { afterEach, describe, expect, it } from "vitest";
import { LocaleProvider } from "@/i18n";
import { syncCurrentLocale } from "@/i18n/dictionaries";
import { ApiError, messageFor } from "./api";
import { issueText, validationText } from "./validation";

afterEach(() => {
  cleanup();
  syncCurrentLocale("tr");
});

const english = () => render(<LocaleProvider initial="en">{null}</LocaleProvider>);
/** The body of the API's validation pipe: `message: ["path: code"]`. */
const invalid = (...messages: string[]) => new ApiError(400, "validation_failed", [], undefined, { message: messages });

describe("shared schema codes (ADR-084 stage 4)", () => {
  it("a schema reports a code; the interface shows the text in its language", () => {
    const parsed = DeployDirectorySchema.safeParse("/var/../etc");
    expect(parsed.success).toBe(false);
    expect(issueText(parsed.error, "x")).toBe("Geçersiz klasör.");
    english();
    expect(issueText(parsed.error, "x")).toBe("Invalid folder.");
    expect(issueText(undefined, "fallback")).toBe("fallback");
  });

  it("falls back to API codes, then the CI configuration texts of @tayyar/shared, then the message itself", () => {
    expect(validationText("ci_image_tag_required")).toBe("İmaj etiketi gerekli (ör. node:22).");
    english();
    expect(validationText("username_reserved")).toBe("This username is reserved.");
    expect(validationText("invalid_path")).toMatch(/^Invalid path/);
    expect(validationText("ci_image_tag_required")).toBe("The image needs a tag (e.g. node:22).");
    expect(validationText("something else")).toBe("something else");
    expect(validationText("constructor")).toBe("constructor");
  });

  it("messageFor shows the code a validation error carries", () => {
    expect(messageFor(invalid("directory: deploy_directory_format"))).toMatch(/^Tam yol yazın/);
    expect(messageFor(invalid("x: Invalid input"))).toBe("Girilen bilgiler geçersiz.");
    expect(messageFor(new ApiError(422, "ci_secret_name_reserved"))).toBe("Bu ad platforma ayrılmış (TAYYAR_*, CI, HOME, PATH).");
    english();
    expect(messageFor(invalid("x: Invalid input", "jobs.a.b: label_color_invalid"))).toBe("The color must be in #rrggbb format.");
    expect(messageFor(invalid("x: Invalid input"))).toBe("The information entered is invalid.");
    expect(messageFor(new ApiError(422, "ci_secret_name_invalid"))).toMatch(/^A name may contain uppercase letters/);
  });

  it("password policy problems from the API in English", () => {
    english();
    expect(messageFor(new ApiError(400, "password_policy", ["too_short", "common"]))).toBe(
      "The password must be at least 6 characters. This password is too common; choose another one.",
    );
  });
});
