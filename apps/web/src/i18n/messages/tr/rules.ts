import { CI_SECRET_MAX_BYTES, ISSUE_QUERY_MIN, PAGES_LABEL_MAX, PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, REQUIRED_STATUS_CHECKS_MAX } from "@tayyar/shared";

/**
 * Rule texts (ADR-084, stage 4): the shared schemas report codes, the
 * interface picks the text. CI configuration codes the API puts into its own
 * messages keep their texts in @tayyar/shared (ciConfigProblemText).
 */
export const rules = {
  /** zod message code → text (lib/validation validationText). */
  validation: {
    project_slug_invalid: "Proje adresi 3-32 karakter olmalı; küçük harf, rakam ve tire içerebilir.",
    project_slug_double_hyphen: "Proje adresinde art arda iki tire olamaz.",
    name_reserved: "Bu ad ayrılmış.",
    username_invalid: "Kullanıcı adı 3-32 karakter olmalı; küçük harf, rakam ve tire içerebilir.",
    username_double_hyphen: "Kullanıcı adında art arda iki tire olamaz.",
    username_reserved: "Bu kullanıcı adı ayrılmış.",
    totp_code_invalid: "Kod 6 haneli olmalı.",
    recovery_code_invalid: "Kurtarma kodu geçersiz.",
    pat_scope_duplicate: "Scope tekrarlanamaz.",
    repo_slug_invalid: "Repo adı 1-100 karakter olmalı; küçük harf, rakam, nokta, tire ve alt çizgi içerebilir, harf veya rakamla başlayıp bitmeli.",
    repo_slug_git_suffix: "Repo adı .git ile bitemez.",
    repo_slug_double_dot: "Repo adında art arda iki nokta olamaz.",
    template_name_invalid: "Geçersiz şablon adı.",
    template_with_starter_files: "Şablonla birlikte README veya .gitignore seçilemez.",
    transfer_target_invalid: "Geçersiz hedef.",
    change_field_required: "Değiştirilecek bir alan gerekli.",
    no_change_field: "Değiştirilecek bir alan yok.",
    no_change: "Değişiklik yok.",
    branch_name_invalid: "Geçersiz dal adı.",
    tag_name_invalid: "Geçersiz etiket adı.",
    release_tag_invalid: "Sürüm v1.2.3 biçiminde olmalı (SemVer).",
    title_required: "Başlık gerekli.",
    comment_empty: "Yorum boş olamaz.",
    label_name_required: "Etiket adı gerekli.",
    label_color_invalid: "Renk #rrggbb biçiminde olmalı.",
    issue_query_too_short: `Arama en az ${ISSUE_QUERY_MIN} karakter olmalı.`,
    pull_same_branch: "Kaynak ve hedef dal aynı olamaz.",
    reviewer_required_not_listed: "Zorunlu inceleyen listede olmalı.",
    status_check_invalid: "Geçersiz kontrol adı (ör. ci/build).",
    status_checks_too_many: `En çok ${REQUIRED_STATUS_CHECKS_MAX} kontrol.`,
    commit_message_required: "Commit mesajı gerekli.",
    pages_label_invalid: `Adres en çok ${PAGES_LABEL_MAX} karakter olmalı; küçük harf, rakam ve tek tire içerebilir, harf veya rakamla başlayıp bitmeli.`,
    pages_label_reserved: "Bu ad ayrılmış; başka bir ad seçin.",
    reason_too_short: "Gerekçe en az 5 karakter olmalı.",
    ci_image_pattern_invalid: 'Geçersiz desen: etiketli bir imaj adı, "*" joker karakteriyle (ör. node:22*).',
    ci_secret_name_invalid: 'Ad büyük harf, rakam ve "_" olmalı (en çok 64), rakamla başlamamalı.',
    ci_secret_name_reserved: "Bu ad platforma ayrılmış (TAYYAR_*, CI, HOME, PATH).",
    ci_secret_value_required: "Değer boş olamaz.",
    ci_secret_value_too_long: `Değer en çok ${CI_SECRET_MAX_BYTES / 1024} KB.`,
    deploy_directory_format: "Tam yol yazın: / ile başlar; harf, rakam, nokta, tire, alt çizgi ve / içerebilir.",
    deploy_directory_invalid: "Geçersiz klasör.",
    deploy_command_single_line: "Komut tek satır olmalı.",
  },
  /** passwordProblems() codes; the API returns the same ones with password_policy. */
  passwordProblems: {
    too_short: `Parola en az ${PASSWORD_MIN_LENGTH} karakter olmalı.`,
    too_long: `Parola en fazla ${PASSWORD_MAX_LENGTH} karakter olabilir.`,
    contains_username: "Parola kullanıcı adınızı içeremez.",
    common: "Bu parola çok yaygın; başka bir parola seçin.",
  },
  /** Why a deployment failed, as the server's script reports it. */
  deployFailures: {
    fetch_failed: "Sunucu yeni sürümü indiremedi.",
    checkout_failed: "Dosyalar klasöre yazılamadı (izin ya da disk).",
    command_failed: "Güncellemeden sonra çalışan komut hata verdi.",
  },
};
