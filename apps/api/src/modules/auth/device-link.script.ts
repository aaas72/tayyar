import type { Locale } from '@tayyar/shared';

const tr = {
  header: 'Tayyar: bu bilgisayarı hesabınıza bağlar. Tek kullanımlık koddur; kimseyle paylaşmayın.',
  noGit: "git kurulu değil. Önce git'i kurun: https://git-scm.com/downloads",
  noCurl: 'curl bulunamadı.',
  device: 'bilgisayar',
  invalid: "Kod geçersiz, kullanılmış ya da süresi dolmuş. Tayyar'da Ayarlar > Güvenlik > Bilgisayarını bağla ile yeni bir komut oluşturun.",
  unexpected: 'Sunucudan beklenmeyen bir yanıt geldi.',
  connected: '✓ Bağlandı: ${NAME:-$USERNAME} ($USERNAME)',
  identity: '✓ Git kimliği ayarlandı: ${NAME:-$USERNAME} <$EMAIL>',
  saved: '✓ Erişim anahtarı kaydedildi; clone, push ve pull artık şifre sormaz.',
  plain: '  Not: bu sistemde güvenli şifre deposu bulunamadı; anahtar ~/.git-credentials dosyasında duruyor.',
  remove: '  Bu bilgisayarın erişimini kaldırmak için: $ORIGIN/settings/security',
};

/**
 * The script's printed lines (ADR-084), in the language of the person who
 * issued the code. They go inside double quotes: fixed text, the only `$`
 * are the script's own variables, never a `"`, a backtick or a backslash.
 */
export const CONNECT_SCRIPT_TEXTS: Record<Locale, typeof tr> = {
  tr,
  en: {
    header: 'Tayyar: links this computer to your account. The code works once; do not share it.',
    noGit: 'git is not installed. Install git first: https://git-scm.com/downloads',
    noCurl: 'curl not found.',
    device: 'computer',
    invalid: 'Code invalid, used or expired. Create a new command in Tayyar under Settings > Security > Connect your computer.',
    unexpected: 'Unexpected answer from the server.',
    connected: '✓ Connected: ${NAME:-$USERNAME} ($USERNAME)',
    identity: '✓ Git identity set: ${NAME:-$USERNAME} <$EMAIL>',
    saved: '✓ Access token saved; clone, push and pull no longer ask for a password.',
    plain: '  Note: no secure credential store was found on this system; the token is in ~/.git-credentials.',
    remove: "  To remove this computer's access: $ORIGIN/settings/security",
  },
};

/**
 * The shell script behind `curl -fsSL <origin>/api/v1/connect/<code> | sh`
 * (ADR-080). POSIX sh, so it also runs in Git Bash on Windows. It needs git
 * and curl only. Everything is inside main() so that a download cut short
 * runs nothing. The two values put in by the server are an origin from the
 * configuration and a code that matched [A-Za-z0-9_-]{24}; values from the
 * exchange are only ever used as quoted variables.
 */
export function connectScript(origin: string, code: string, locale: Locale = 'tr'): string {
  if (!/^[A-Za-z0-9_-]{24}$/.test(code)) throw new Error('bad code');
  const url = new URL(origin);
  if (/['\\\s]/.test(origin)) throw new Error('bad origin');
  const proto = url.protocol.replace(':', '');
  const t = CONNECT_SCRIPT_TEXTS[locale];
  return `#!/bin/sh
# ${t.header}
main() {
  set -eu
  ORIGIN='${origin}'
  PROTO='${proto}'
  HOST='${url.host}'
  CODE='${code}'

  fail() { printf '%s\\n' "✗ $*" >&2; exit 1; }
  command -v git >/dev/null 2>&1 || fail "${t.noGit}"
  command -v curl >/dev/null 2>&1 || fail "${t.noCurl}"

  DEVICE=$( (hostname 2>/dev/null || uname -n 2>/dev/null || echo ${t.device}) | tr -cd 'A-Za-z0-9._-' | cut -c1-48)
  RESP=$(curl -fsS -X POST "$ORIGIN/api/v1/connect/exchange" \\
    -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \\
    --data "{\\"code\\":\\"$CODE\\",\\"device\\":\\"$DEVICE\\"}") \\
    || fail "${t.invalid}"

  TOKEN=$(printf '%s\\n' "$RESP" | sed -n '1p')
  USERNAME=$(printf '%s\\n' "$RESP" | sed -n '2p')
  EMAIL=$(printf '%s\\n' "$RESP" | sed -n '3p')
  NAME=$(printf '%s\\n' "$RESP" | sed -n '4p')
  [ -n "$TOKEN" ] && [ -n "$USERNAME" ] && [ -n "$EMAIL" ] || fail "${t.unexpected}"

  git config --global user.name "\${NAME:-$USERNAME}"
  git config --global user.email "$EMAIL"

  HELPER=$(git config --get credential.helper || true)
  PLAIN=0
  if [ -z "$HELPER" ]; then
    case "$(uname -s 2>/dev/null || echo unknown)" in
      Darwin) HELPER=osxkeychain ;;
      *) HELPER=store; PLAIN=1 ;;
    esac
    git config --global credential.helper "$HELPER"
  fi
  git config --global "credential.$PROTO://$HOST.username" "$USERNAME"
  printf 'protocol=%s\\nhost=%s\\nusername=%s\\npassword=%s\\n\\n' "$PROTO" "$HOST" "$USERNAME" "$TOKEN" | git credential approve

  printf '%s\\n' "${t.connected}"
  printf '%s\\n' "${t.identity}"
  printf '%s\\n' "${t.saved}"
  if [ "$PLAIN" = 1 ]; then
    printf '%s\\n' "${t.plain}"
  fi
  printf '%s\\n' "${t.remove}"
}
main
`;
}
