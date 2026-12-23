import type { server as reference } from "../tr/server";

type P = Readonly<Record<string, string | number | undefined>>;

/** Where in `.tayyar/ci.yml`: "Line 5 (jobs.build): ", "File: ". */
const at = (p: P) => `${p.line ? `Line ${p.line}` : "File"}${p.path ? ` (${p.path})` : ""}: `;

/** What people bring over from GitHub Actions (ADR-060 §2). */
const KEY_HINTS: Readonly<Record<string, string>> = {
  uses: "Ready-made actions (uses:) are not supported; write the command with run:. The code is already in the working directory.",
  "runs-on": "You choose an image instead of a machine: image: node:22, for example.",
  needs: "Dependencies between jobs (needs:) are not in this version; jobs run in parallel.",
  strategy: "Matrices (strategy:) are not in this version.",
  with: "with: is only used with ready-made actions; not supported.",
};
const hint = (key: unknown) => (Object.hasOwn(KEY_HINTS, String(key)) ? ` ${KEY_HINTS[String(key)]}` : "");

export const server: typeof reference = {
  codes: {
    ci_config_too_large: (p: P) => `The file can be at most ${p.kb} KB.`,
    ci_config_not_utf8: "The file is not UTF-8.",
    ci_config_yaml: (p: P) => `${at(p)}YAML error (${p.detail}).`,
    ci_config_aliases: "YAML aliases (&/*) are not supported.",
    ci_config_empty: "The file is empty.",
    ci_config_required: (p: P) => `${at(p)}The "${p.field}" field is required.`,
    ci_config_expected_text: (p: P) =>
      `${at(p)}Text expected; YAML read "${p.value}" as a ${p.kind === "boolean" ? "boolean" : "number"}. Put it in quotes: "${p.value}".`,
    ci_config_unknown_key: (p: P) => `${at(p)}Unknown field "${p.key}".${hint(p.key)}`,
    // zod's own words in English; the API sends both
    ci_config_invalid: (p: P) => `${at(p)}${p.messageEn ?? p.message}`,
    ci_config_not_file: (p: P) => `${p.path} must be a file.`,
    ci_config_missing: (p: P) => `${p.path} is not in this commit.`,
    ci_config_image_refused: (p: P) =>
      `The image of job "${p.job}" (${p.image}) is not allowed; ${p.allowed ? `allowed: ${p.allowed}` : "no images are allowed"}. An administrator can add it to the allow list.`,

    pages_tar_checksum: "The archive is corrupt (header checksum mismatch).",
    pages_tar_bad_size: "The archive is corrupt (invalid size).",
    pages_tar_truncated: "The archive is incomplete (a file is cut off).",
    pages_tar_header_too_large: "The archive is corrupt (extended header too large).",
    pages_tar_bad_path: (p: P) => `Invalid file path: ${p.path}`,
    pages_tar_unnamed: "The archive is corrupt (a file without a name).",
    pages_tar_duplicate: "The archive contains the same file twice.",
    pages_tar_pax: "The archive is corrupt (PAX header).",
    pages_tar_pax_size: "The archive is corrupt (PAX size).",
    pages_file_too_large: (p: P) => `File too large: ${p.path} (at most ${p.max}).`,
    pages_too_many_files: (p: P) => `Too many files (at most ${p.max}).`,
    pages_site_too_large: (p: P) => `The site is too large (at most ${p.max}).`,
    pages_dir_and_file: (p: P) => `The same name is both a folder and a file: ${p.path}`,
    pages_symlink: (p: P) => `A symbolic link cannot be published: ${p.path}`,
    pages_hardlink: (p: P) => `A hard link cannot be published: ${p.path}`,
    pages_unsupported_type: (p: P) => `Unsupported file type: ${p.path}`,
    pages_folder_missing: (p: P) => `The folder is not in this commit: ${p.folder}`,
    pages_commit_unreadable: "The commit could not be read.",
    pages_extract_timeout: "The files could not be extracted in time (timed out).",
    pages_empty: "Nothing to publish (the folder is empty).",
    pages_env_file: (p: P) => `A .env file cannot be published: ${p.files}`,
    pages_secrets: (p: P) => `Publishing refused, the files contain secrets: ${p.listEn ?? p.list}`,
    pages_repo_deleted: "The repository was deleted.",
    pages_unexpected: "An unexpected error occurred while preparing the site.",
    pages_files_gone: "The files are not in the backup; run CI again to publish again.",
    pages_ci_folder_missing: (p: P) => `No folder after the CI job: ${p.folder}`,
    pages_upload_interrupted: "The upload was interrupted.",

    advisory_busy: "Another import is running; try again shortly.",
    advisory_sync_disabled: "Online update is off (ADVISORY_SYNC_ENABLED).",
    advisory_no_records: (p: P) => `The archive has no advisories for ${p.ecosystem}; check the ecosystem and the file.`,
    advisory_unexpected: "An unexpected error occurred during the import.",
    advisory_zip_not_zip: "The file is not a ZIP archive.",
    advisory_zip_corrupt: "The archive is corrupt or incomplete.",
    advisory_zip_too_large: "The archive exceeds the allowed size (compression ratio or total size).",
    advisory_zip_too_many_entries: "The archive has too many files.",
    advisory_zip_unsupported: "The archive is in an unsupported format (encrypted or another compression).",
    advisory_download_http: (p: P) => `The archive could not be downloaded (HTTP ${p.status}).`,
    advisory_download_too_large: "The downloaded archive exceeds the allowed size.",
    advisory_download_failed: "The archive could not be downloaded (connection error or timeout).",

    scan_repo_missing: "The repository was not found on disk.",
    scan_unexpected: "An unexpected error occurred during the scan.",
    code_index_repo_missing: "The repository was not found on disk.",
    code_index_unexpected: "An unexpected error occurred while indexing.",
  },
  otherLanguage: "Other",
};
