import { describe, expect, it } from "vitest";
import { DICTIONARIES } from "@/i18n/dictionaries";
import { paramsOf, serverText } from "./server-text";

const { tr, en } = DICTIONARIES;

describe("server texts (ADR-084, stage 3)", () => {
  it("words a CI configuration error with its place, in both languages", () => {
    const params = { line: 5, path: "jobs.build.steps.0.uses", key: "uses" };
    expect(serverText(tr, "ci_config_unknown_key", params)).toBe(
      '5. satır (jobs.build.steps.0.uses): Bilinmeyen alan "uses". Hazır eylemler (uses:) desteklenmiyor; komutu run: ile yazın. Kod zaten çalışma dizininde.',
    );
    expect(serverText(en, "ci_config_unknown_key", params)).toBe(
      'Line 5 (jobs.build.steps.0.uses): Unknown field "uses". Ready-made actions (uses:) are not supported; write the command with run:. The code is already in the working directory.',
    );
    expect(serverText(tr, "ci_config_yaml", { line: 4, detail: "DUPLICATE_KEY" })).toBe("4. satır: YAML hatası (DUPLICATE_KEY).");
    expect(serverText(en, "ci_config_empty")).toBe("The file is empty.");
  });

  it("a schema problem comes worded in both languages; each screen shows its own", () => {
    const params = { line: 3, path: "jobs.build.image", message: "İmaj etiketi gerekli (ör. node:22).", messageEn: "An image tag is required (e.g. node:22)." };
    expect(serverText(tr, "ci_config_invalid", params)).toBe("3. satır (jobs.build.image): İmaj etiketi gerekli (ör. node:22).");
    expect(serverText(en, "ci_config_invalid", params)).toBe("Line 3 (jobs.build.image): An image tag is required (e.g. node:22).");
    expect(serverText(tr, "ci_config_expected_text", { line: 5, path: "jobs.build.steps.0.run", value: "true", kind: "boolean" })).toBe(
      '5. satır (jobs.build.steps.0.run): Metin bekleniyordu; YAML "true" değerini mantıksal değer olarak okudu. Tırnak içine alın: "true".',
    );
    expect(serverText(tr, "ci_config_image_refused", { job: "build", image: "ubuntu:24.04", allowed: "" })).toBe(
      '"build" işinin imajı (ubuntu:24.04) izinli değil; izinli imaj yok. Yönetici izin listesine ekleyebilir.',
    );
  });

  it("Pages, advisory, scan and index codes", () => {
    expect(serverText(tr, "pages_site_too_large", { max: "100 MB" })).toBe("Site boyutu sınırı aşıldı (en çok 100 MB).");
    expect(serverText(en, "pages_secrets", { list: "a.js (Parola: x…)", listEn: "a.js (Password: x…)" })).toBe("Publishing refused, the files contain secrets: a.js (Password: x…)");
    expect(serverText(en, "advisory_download_http", { status: 404 })).toBe("The archive could not be downloaded (HTTP 404).");
    expect(serverText(tr, "advisory_zip_not_zip")).toBe("Dosya bir ZIP arşivi değil.");
    expect(serverText(en, "scan_repo_missing")).toBe("The repository was not found on disk.");
    expect(serverText(tr, "code_index_unexpected")).toBe("Dizinleme sırasında beklenmeyen bir hata oldu.");
  });

  it("shows anything else as it is: rows from before the codes, unknown codes", () => {
    expect(serverText(en, "Dosya bir ZIP arşivi değil.")).toBe("Dosya bir ZIP arşivi değil.");
    expect(serverText(en, "something_new", { a: 1 })).toBe("something_new");
    expect(serverText(en, "constructor")).toBe("constructor");
  });

  it("reads the parameters next to a code field", () => {
    expect(paramsOf({ errorParams: { path: "x" } }, "errorParams")).toEqual({ path: "x" });
    expect(paramsOf({ errorParams: null }, "errorParams")).toBeNull();
    expect(paramsOf({}, "errorParams")).toBeNull();
    expect(paramsOf({ errorParams: ["x"] }, "errorParams")).toBeNull();
  });
});
