import type { Locale } from '@tayyar/shared';

/**
 * The install script behind `curl -fsSL <origin>/api/v1/deploy/connect/<code> | sh`
 * (ADR-082), run once on a server by the person who deploys there. POSIX sh;
 * needs git and curl, no root.
 *
 * It exchanges the code for a deploy token and writes, under
 * ~/.tayyar-deploy/<target id>/ (mode 700):
 *   - one small file per value (token, url, branch, dir, origin, command), so
 *     nothing a person typed is ever sourced or evaluated as shell, except the
 *     command, which is theirs to run;
 *   - `askpass` and `curlrc`, so the token is never on a command line (other
 *     users of a shared server can read process arguments);
 *   - `deploy.sh`, which cron runs every minute: `git ls-remote`, and when the
 *     branch moved, fetch, check out into the directory and run the command.
 *
 * The directory gets no `.git`: the repository data stays under ~/.tayyar-deploy,
 * so a web server that serves the directory cannot leak it. Files that are not
 * in the repository (uploads, .env) are left alone; files removed from the
 * repository are removed.
 *
 * The values put in by this server are an origin from the configuration and a
 * code that matched [A-Za-z0-9_-]{24}. Everything is inside main() so that a
 * download cut short runs nothing. TAYYAR_DEPLOY_NO_CRON=1 skips the cron entry
 * (tests, or a host that schedules deploy.sh itself).
 */

const tr = {
  runHeader: [
    'Tayyar: bu sunucudaki yayın betiği (cron her dakika çalıştırır).',
    'Kaldırmak için: crontab -e ile bu dosyanın satırını silin ve bu klasörü silin.',
  ],
  header: 'Tayyar: bu sunucuyu bir repoya bağlar. Tek kullanımlık koddur; kimseyle paylaşmayın.',
  noGit: "git kurulu değil. Önce git'i kurun (ör. apt install git).",
  noCurl: 'curl bulunamadı (ör. apt install curl).',
  host: 'sunucu',
  invalid: 'Kod geçersiz, kullanılmış ya da süresi dolmuş. Repo Ayarlar > Sunucular bölümünden yeni bir komut oluşturun.',
  unexpected: 'Sunucudan beklenmeyen bir yanıt geldi.',
  mkdirFailed: '$DIR klasörü oluşturulamadı. Klasörü oluşturup bu kullanıcıya yazma izni verin, sonra yeni bir komutla tekrar deneyin.',
  notWritable: '$DIR klasörüne yazma izni yok. İzni verip yeni bir komutla tekrar deneyin.',
  firstDeploy: '… İlk yayın yapılıyor ($BRANCH → $DIR)',
  firstFailed: 'İlk yayın başarısız oldu. Ayrıntı: $BASE/last.log',
  unreachable: 'Repoya ulaşılamadı. Ayrıntı: $BASE/last.log',
  connected: '✓ Sunucu bağlandı: $HOST',
  deployed: '✓ İlk yayın yapıldı: $BRANCH → $DIR',
  scheduled: '✓ Bundan sonra $BRANCH dalındaki her değişiklik yaklaşık bir dakika içinde buraya gelir.',
  notScheduled: '! Zamanlama kurulamadı (crontab yok ya da izin verilmedi). Şu komutu dakikada bir çalıştıracak şekilde kendiniz zamanlayın:',
  remove: '  Kaldırmak için: repo Ayarlar > Sunucular > Bağlantıyı kaldır; sunucuda crontab satırını ve $BASE klasörünü silin.',
};

/**
 * The scripts' printed lines and comments (ADR-084), in the language of the
 * maintainer who created the link. They go inside double quotes (or after
 * `#`): fixed text, the only `$` are the script's own variables, never a
 * `"`, a backtick or a backslash.
 */
export const DEPLOY_SCRIPT_TEXTS: Record<Locale, typeof tr> = {
  tr,
  en: {
    runHeader: ['Tayyar: the deploy script of this server (cron runs it every minute).', 'To remove it: delete its line with crontab -e and delete this folder.'],
    header: 'Tayyar: links this server to a repository. The code works once; do not share it.',
    noGit: 'git is not installed. Install git first (e.g. apt install git).',
    noCurl: 'curl not found (e.g. apt install curl).',
    host: 'server',
    invalid: 'Code invalid, used or expired. Create a new command in the repository under Settings > Servers.',
    unexpected: 'Unexpected answer from the server.',
    mkdirFailed: 'Could not create the folder $DIR. Create it, give this user write access, then try again with a new command.',
    notWritable: 'No write access to the folder $DIR. Grant it, then try again with a new command.',
    firstDeploy: '… First deployment ($BRANCH → $DIR)',
    firstFailed: 'The first deployment failed. Details: $BASE/last.log',
    unreachable: 'Could not reach the repository. Details: $BASE/last.log',
    connected: '✓ Server connected: $HOST',
    deployed: '✓ First deployment done: $BRANCH → $DIR',
    scheduled: '✓ From now on every change on $BRANCH arrives here within about a minute.',
    notScheduled: '! Could not schedule it (no crontab, or not allowed). Schedule this command yourself to run every minute:',
    remove: '  To remove it: repository Settings > Servers > Remove; on the server, delete the crontab line and the $BASE folder.',
  },
};

/** deploy.sh: static, reads its settings from the files beside it. */
export function deployRunScript(locale: Locale = 'tr'): string {
  const t = DEPLOY_SCRIPT_TEXTS[locale];
  return `#!/bin/sh
# ${t.runHeader[0]}
# ${t.runHeader[1]}
set -u
BASE=$(cd "$(dirname "$0")" && pwd)
URL=$(cat "$BASE/url")
BRANCH=$(cat "$BASE/branch")
DIR=$(cat "$BASE/dir")
ORIGIN=$(cat "$BASE/origin")
GIT_DIR_PATH="$BASE/repo.git"
export GIT_ASKPASS="$BASE/askpass" GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1

# One run at a time; a lock left by a killed run is taken over after 30 minutes.
LOCK="$BASE/lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  find "$LOCK" -maxdepth 0 -mmin +30 -exec rmdir {} \\; 2>/dev/null
  exit 0
fi
trap 'rmdir "$LOCK" 2>/dev/null' EXIT

report() {
  curl -fsS -m 20 -K "$BASE/curlrc" -X POST "$ORIGIN/api/v1/deploy/report" \\
    -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \\
    --data "{\\"sha\\":\\"$1\\",\\"status\\":\\"$2\\"$3}" >/dev/null 2>&1 || true
}

SHA=$(git -c credential.helper= ls-remote "$URL" "refs/heads/$BRANCH" 2>/dev/null | cut -f1)
# No answer (network, or the access was removed): try again next minute.
[ -n "$SHA" ] || exit 0
[ "$SHA" = "$(cat "$BASE/deployed" 2>/dev/null || true)" ] && exit 0

[ -d "$GIT_DIR_PATH" ] || git init -q --bare "$GIT_DIR_PATH"
if ! git -c credential.helper= --git-dir="$GIT_DIR_PATH" fetch -q --depth 1 "$URL" "+refs/heads/$BRANCH:refs/heads/deploy" 2>"$BASE/last.log"; then
  report "$SHA" failure ',"reason":"fetch_failed"'
  exit 1
fi
# From here on this commit counts as tried: a failing command is reported once, not every minute.
printf '%s\\n' "$SHA" > "$BASE/deployed"
mkdir -p "$DIR" 2>>"$BASE/last.log"
if ! git --git-dir="$GIT_DIR_PATH" --work-tree="$DIR" checkout -q -f --detach "$SHA" 2>>"$BASE/last.log"; then
  report "$SHA" failure ',"reason":"checkout_failed"'
  exit 1
fi
if [ -s "$BASE/command" ]; then
  if ! (cd "$DIR" && sh "$BASE/command") >>"$BASE/last.log" 2>&1; then
    report "$SHA" failure ',"reason":"command_failed"'
    exit 1
  fi
fi
report "$SHA" success ''
`;
}

export function deployConnectScript(origin: string, code: string, locale: Locale = 'tr'): string {
  const t = DEPLOY_SCRIPT_TEXTS[locale];
  const run = deployRunScript(locale);
  if (!/^[A-Za-z0-9_-]{24}$/.test(code)) throw new Error('bad code');
  if (/['\\\s]/.test(origin)) throw new Error('bad origin');
  // The run script travels inside a quoted here-document: the shell copies it byte for byte.
  if (run.includes('\nTAYYAR_DEPLOY_EOF\n')) throw new Error('here-document marker inside the script');
  return `#!/bin/sh
# ${t.header}
main() {
  set -eu
  ORIGIN='${origin}'
  CODE='${code}'

  fail() { printf '%s\\n' "✗ $*" >&2; exit 1; }
  command -v git >/dev/null 2>&1 || fail "${t.noGit}"
  command -v curl >/dev/null 2>&1 || fail "${t.noCurl}"

  HOST=$( (hostname 2>/dev/null || uname -n 2>/dev/null || echo ${t.host}) | tr -cd 'A-Za-z0-9._-' | cut -c1-48)
  RESP=$(curl -fsS -X POST "$ORIGIN/api/v1/deploy/connect/exchange" \\
    -H "Origin: $ORIGIN" -H 'Content-Type: application/json' \\
    --data "{\\"code\\":\\"$CODE\\",\\"host\\":\\"$HOST\\"}") \\
    || fail "${t.invalid}"

  line() { printf '%s\\n' "$RESP" | sed -n "$1p"; }
  TOKEN=$(line 1); TARGET=$(line 2); URL=$(line 3); BRANCH=$(line 4); DIR=$(line 5); CMD=$(line 6)
  [ -n "$TOKEN" ] && [ -n "$TARGET" ] && [ -n "$URL" ] && [ -n "$BRANCH" ] && [ -n "$DIR" ] || fail "${t.unexpected}"
  case "$TARGET" in *[!0-9a-f-]*) fail "${t.unexpected}" ;; esac

  umask 077
  BASE="$HOME/.tayyar-deploy/$TARGET"
  mkdir -p "$BASE"
  chmod 700 "$HOME/.tayyar-deploy" "$BASE"
  printf '%s\\n' "$TOKEN" > "$BASE/token"
  printf '%s\\n' "$URL" | sed 's|://|://deploy@|' > "$BASE/url"
  printf '%s\\n' "$BRANCH" > "$BASE/branch"
  printf '%s\\n' "$DIR" > "$BASE/dir"
  printf '%s\\n' "$ORIGIN" > "$BASE/origin"
  if [ -n "$CMD" ]; then printf '%s\\n' "$CMD" > "$BASE/command"; else rm -f "$BASE/command"; fi
  printf 'header = "Authorization: Bearer %s"\\n' "$TOKEN" > "$BASE/curlrc"
  cat > "$BASE/askpass" <<'TAYYAR_DEPLOY_EOF'
#!/bin/sh
case "$1" in Username*) echo deploy ;; *) cat "$(dirname "$0")/token" ;; esac
TAYYAR_DEPLOY_EOF
  cat > "$BASE/deploy.sh" <<'TAYYAR_DEPLOY_EOF'
${run}TAYYAR_DEPLOY_EOF
  chmod 700 "$BASE/askpass" "$BASE/deploy.sh"

  mkdir -p "$DIR" 2>/dev/null || fail "${t.mkdirFailed}"
  [ -w "$DIR" ] || fail "${t.notWritable}"

  printf '%s\\n' "${t.firstDeploy}"
  "$BASE/deploy.sh" || fail "${t.firstFailed}"
  [ -s "$BASE/deployed" ] || fail "${t.unreachable}"

  SCHEDULED=0
  if [ "\${TAYYAR_DEPLOY_NO_CRON:-0}" != 1 ] && command -v crontab >/dev/null 2>&1; then
    if (crontab -l 2>/dev/null | grep -v -F "$BASE/deploy.sh"; printf '%s\\n' "* * * * * $BASE/deploy.sh >/dev/null 2>&1") | crontab - 2>/dev/null; then SCHEDULED=1; fi
  fi

  printf '%s\\n' "${t.connected}"
  printf '%s\\n' "${t.deployed}"
  if [ "$SCHEDULED" = 1 ]; then
    printf '%s\\n' "${t.scheduled}"
  else
    printf '%s\\n' "${t.notScheduled}"
    printf '%s\\n' "  $BASE/deploy.sh"
  fi
  printf '%s\\n' "${t.remove}"
}
main
`;
}
