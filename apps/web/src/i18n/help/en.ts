import { ciSuggestedConfig, DEPLOY_LINK_TTL_MINUTES, DEPLOY_OFFLINE_MINUTES, DEVICE_LINK_TOKEN_DAYS, DEVICE_LINK_TTL_MINUTES, PASSWORD_MIN_LENGTH } from "@tayyar/shared";
import type { HelpGuide } from "@/lib/help";

/**
 * The English user guide: the same groups, section ids, quick start and
 * structure as the Turkish one (`./tr`), with the English interface labels.
 * Messages printed by the server (terminal scripts, git push, CI) are quoted
 * as they appear, in Turkish until the server messages are translated, with
 * an English gloss. No other Turkish letters belong here (the help tests
 * check it outside quotes and code).
 */
const FENCE = "```";

const PAGES_EXAMPLE = `jobs:
  site:
    image: node:22
    steps:
      - npm ci
      - npm run build
    pages:
      path: dist`;

const QUICK_START: HelpGuide["quickStart"] = [
  { id: "giris", title: "Sign in", text: "Set your password from the link you received." },
  { id: "baglan", title: "Connect your computer", text: "One command; git stops asking for a password." },
  { id: "repo", title: "Create a repository", text: "For yourself or for your project." },
  { id: "git", title: "Make your first push", text: "Clone, commit, push." },
];

const GROUPS: HelpGuide["groups"] = [
  {
    title: "Getting started",
    sections: [
      {
        id: "giris",
        title: "First sign-in and password",
        summary: "Activating your account, the password rules and what to do when you forget your password.",
        body: () => `
### How your account is created

Accounts are created by the system administrator; you cannot sign up yourself.

1. Your administrator creates your account.
2. You receive a **set-password link** (by email or from the administrator). It is valid for 24 hours.
3. Set your password from the link, then sign in with **your username or email** and your password.

### Password rules

- At least **${PASSWORD_MIN_LENGTH} characters**.
- Common passwords such as "123456" are not accepted.
- It cannot contain your username.

> A long sentence that is easy to remember is safer than a short, complicated password.

### Forgot password

Use the **Forgot password** link on the **Sign in** page; you receive an email with a link that is valid for 30 minutes. If you do not see this link, contact your administrator.

> When your password is **reset**, all your sessions are ended and your access tokens and SSH keys are deleted. You need to [connect your computer again](#baglan). Changing your password in Settings (by entering the old one) keeps them.

### Sessions and security notifications

- Your session ends after 8 hours without activity.
- You can see and end your open sessions in the **Sessions** card on the [Security settings](/settings/security) page.
- You receive an email when a new access token or SSH key is added to your account. If it was not you, reset your password at once.
`,
      },
      {
        id: "baglan",
        title: "Connect your computer",
        summary: "Set up git with one command: no password prompts, and your commits are linked to your account.",
        body: () => `
This is the easiest way to use \`git\` from your computer. There is no token to copy and no password to type into the terminal.

### Steps

1. On the [Security settings](/settings/security#bilgisayar) page, press **Connect your computer**.
2. **Copy** the command that appears.
3. Open a terminal, paste the command and press Enter. On Windows, use **Git Bash** as the terminal.
4. When you see **"✓ Connected"**, you are done.

### What the command does

- It takes your name and email from your account and sets them in Git, so your commits are linked to you in the **Contributors** box on the repository page.
- It creates an access key for this computer only and saves it in the system's credential store.
- From then on, clone, push and pull no longer ask for a password.

> The command is **single-use** and valid for **${DEVICE_LINK_TTL_MINUTES} minutes**. Do not share it with anyone: the computer that runs it can push on your behalf.

### Connected computers

Every connected computer appears in the token list on the [Security settings](/settings/security#bilgisayar) page, named **Bilgisayar: …** ("Computer: …").

- To remove a computer's access, press **Revoke** on its row.
- The key is valid for ${DEVICE_LINK_TOKEN_DAYS} days. When it expires, connect again with the same steps.
- If you connect the same computer again, the new key replaces the old one.

### Something went wrong?

| What you see | What to do |
|---|---|
| "Code invalid, used or expired" | The command is single-use and expires after ${DEVICE_LINK_TTL_MINUTES} minutes. Get a new one with **Generate a new command** on the page |
| "git is not installed" | Install git first (git-scm.com), then get a new command and try again |
| The command does not work on Windows | Run the command in **Git Bash**, not in PowerShell or Command Prompt |
| Git still asks for a password | The repository address must use this server's address. Copy it from the **Code** button on the repository page |
| You reset your password | A reset deletes all keys; connect your computer again |

If you cannot use the command, you can also connect [with a token or SSH by hand](#erisim).
`,
      },
      {
        id: "erisim",
        title: "Other ways: tokens and SSH",
        summary: "A personal access token or an SSH key by hand, if you cannot use the Connect your computer command.",
        body: ({ origin, username }) => `
For most people [Connect your computer](#baglan) is all they need. The two ways below are for special cases.

### HTTPS and a personal access token

When Git asks for a password, **your account password does not work**; you enter an access token instead.

1. On the [Security settings](/settings/security) page, go to the **Personal access tokens** card.
2. Give it a **Name** (e.g. "laptop").
3. Under **Git (HTTPS) access**, choose **Clone, fetch and push (repository:write)** and press **Generate token**.
4. The token is shown only once; copy it.
5. When Git asks for a username, enter your username (\`${username}\`); when it asks for a password, enter the token.

On Windows and macOS, Git remembers it after the first time. When the token expires (after at most 365 days), generate a new one. If you lose a token, disable it with **Revoke** on the same card.

With this method you also set your name and email in Git yourself:

${FENCE}bash
git config --global user.name "First Last"
git config --global user.email "your-account@email"
${FENCE}

### SSH key

${FENCE}bash
ssh-keygen -t ed25519 -C "laptop"
cat ~/.ssh/id_ed25519.pub
${FENCE}

On the [SSH keys](/settings/ssh-keys) page, press **Add SSH key**, paste the printed line into the **Public key** field and press **Add**.

- Ed25519, ECDSA and RSA of at least 2048 bits are accepted.
- The SSH address is shown on the repository page under **Code** → **Clone** → **SSH**.

### Repository address

Every repository's address is ready in the **Code** button; take it with **Copy**. HTTPS addresses look like this:

${FENCE}text
${origin}/<user-or-project>/<repository>.git
${FENCE}
`,
      },
    ],
  },
  {
    title: "Everyday work",
    sections: [
      {
        id: "repo",
        title: "Repositories and roles",
        summary: "Creating a repository, adding someone to it and what each role can do.",
        body: () => `
### New repository

1. In the top bar, **+** (**Create**) → **New repository**.
2. As the **Owner**, choose yourself (personal) or a project you are a member of.
3. Enter a **Repository name** and press **Create**.

- If **Initialize with a README** stays checked, the repository is ready to use at once.
- If you choose a **Template**, the repository starts with the template's files.

All repositories are private: only people with access can see them.

### Adding someone to a repository

Repository **Settings** → **Additional access** → **Username** and **Role** → **Add**.

As the person commits, they appear in the **Contributors** box on the repository's home page.

### Roles

| Role | What they can do |
|---|---|
| Reporter | Read, clone, comment, open issues |
| Developer | Also push, open pull requests, approve, merge if the rules allow it, re-run CI |
| Maintainer | Also releases and tags, settings, branch protection and members |
| Owner | Also delete, transfer and archive the repository |

### What is on the repository page

The repository's sections are in the left menu, under the **This repository** heading: **Code**, **Issues**, **Pull requests**, **CI**, **Releases**, **Security** and (if you have permission) **Settings**.

The right column of the home page shows the repository's description, its latest release, **Contributors** and **Languages**.
`,
      },
      {
        id: "git",
        title: "Clone, commit, push",
        summary: "Downloading a repository to your computer, sending changes and uploading an existing folder.",
        body: ({ origin, username }) => `
Before you start, [connect your computer](#baglan); git then does not ask for a password and your commits are linked to your account.

### Working in an existing repository

${FENCE}bash
git clone ${origin}/${username}/example.git
cd example
# change the files
git add .
git commit -m "Add login page"
git push
${FENCE}

### Sending a folder on your computer to a new repository

If you created the repository without a README (empty):

${FENCE}bash
cd project-folder
git init -b main
git add .
git commit -m "First commit"
git remote add origin ${origin}/${username}/example.git
git push -u origin main
${FENCE}

### Limits

- At most 2 GB in a single push.
- At most 10 MB per file when uploading in the browser.
`,
      },
      {
        id: "tarayici",
        title: "Editing and uploading in the browser",
        summary: "Editing, adding and uploading files without installing Git.",
        body: () => `
You can also work without installing Git.

### Changing a file

1. Open the file and press the **Edit this file** (pencil) button.
2. Make your change and press **Commit changes…**.
3. Write a **Commit message** and choose where the change goes.

### Adding or uploading files

In the folder view, **Add file** → **Create new file** or **Upload files**. You can drag and drop files and folders.

### Two choices when you commit

- **Commit directly to the … branch**: the change goes into that branch at once.
- **Create a new branch for this commit and start a pull request**: the change waits for review.

> On protected branches the direct commit option is disabled; the change comes in through a [pull request](#pr).

### Limits

10 MB per file; at most 25 MB and 100 files in one commit.
`,
      },
      {
        id: "pr",
        title: "Pull requests and reviews",
        summary: "Making a change on a branch, having it reviewed, suggesting changes and merging.",
        body: () => `
You make changes on a branch instead of directly on \`main\`, and merge them with a pull request (PR). That way someone else reviews them before they are merged.

### 1. Create a branch and push it

${FENCE}bash
git switch -c login-page
# change, commit
git push -u origin login-page
${FENCE}

### 2. Open a pull request

1. Repository → **Pull requests** → **New pull request**.
2. **base** \`main\`, **compare** your branch → **Compare**.
3. Write a **Title** and a description → **Create pull request**. If it is not ready yet, **Create draft pull request**.
4. In the **Reviewers** section on the right, choose who reviews it with **Add**.

### 3. Review

1. On the **Files changed** tab, write a comment with the **+** next to a line number → **Add review comment**.
2. When you are done, press **Review changes**.
3. Choose **Comment**, **Approve** or **Request changes** and press **Submit review**.

### Suggesting code

If you write a \`suggestion\` block in a line comment, the author can apply it with one click:

~~~~markdown
${FENCE}suggestion
const title = "Welcome";
${FENCE}
~~~~

The author presses **Apply suggestion**; for several suggestions, **Add suggestion to batch** → **Commit suggestions**.

### 4. Merge

At the bottom of the **Conversation** tab, choose **Create a merge commit** or **Squash and merge** and press **Merge pull request**.

> If the button is disabled, the list above it says why: missing approvals, requested changes, a missing code owner approval, a failed CI check or a conflict.

### Closing an issue automatically

If you write \`Closes #12\` (or \`fixes #12\`, \`resolves #12\`) in the PR description, issue 12 is closed when the PR is merged into the default branch.
`,
      },
      {
        id: "koruma",
        title: "Branch protection and code owners",
        summary: "Protecting important branches and assigning people to files.",
        body: () => `
### Branch protection

Maintainers can protect a branch (e.g. \`main\`) under **Settings** → **Branch protection**. The rules you can choose:

- Changes come in only through pull requests.
- A given number of approvals is required.
- Selected CI checks must pass.
- Code owner approval is required.
- Force pushes and deleting the branch are not allowed.

### Code owners (CODEOWNERS)

You write who is responsible for which files in the \`.tayyar/CODEOWNERS\` file (\`.github/CODEOWNERS\`, \`CODEOWNERS\` and \`docs/CODEOWNERS\` work too). On PRs that touch these files, the owners are added as reviewers automatically.

${FENCE}text
# pattern          owners
*                  @ayse
/web/              @mehmet @zeynep
*.sql              @database-lead
${FENCE}

- Patterns work like \`.gitignore\`.
- If several lines match, the **last** one wins.
- Team names (\`@org/team\`) and email addresses are not supported.
`,
      },
      {
        id: "issue",
        title: "Issues, mentions, notifications",
        summary: "Tracking work, mentioning someone and notification settings.",
        body: () => `
### Opening and closing issues

1. Repository → **Issues** → **New issue**.
2. Choose **Assignees** and **Labels** on the right.
3. When the work is done, **Close as completed** or **Close as not planned**.

### Mentions and links

- Write \`@username\` to mention someone; they get a notification if they can see the issue or pull request.
- Write \`#12\` to link to issue or PR 12.

### Notifications

The bell icon shows your unread notifications: review requests, comments, approvals, merges, issues assigned to you, failed CI runs and new security alerts.

If you do not want emails, uncheck **Also send notifications by email** on the [Notifications settings](/settings/notifications) page.
`,
      },
      {
        id: "arama",
        title: "Search and shortcuts",
        summary: "Searching code, finding files quickly and line history.",
        body: () => `
### Shortcuts

| Key | What it does |
|---|---|
| **/** | Goes to the search box. In a repository it searches that repository, elsewhere all repositories you have access to |
| **t** | Opens quick file finding by file name in a repository |

### Search syntax

| Syntax | Meaning |
|---|---|
| \`"exact phrase"\` | The words next to each other, in this order |
| \`repo:name\` | Only in that repository |
| \`path:src/\` | Only in that folder |
| \`ext:ts\` | Only with that extension |
| \`lang:python\` | Only in that language |
| \`case:yes\` | Case-sensitive |

Search covers the code on the default branch. When searching all repositories, every word must be at least 3 letters long.

### Line history (Blame)

In a file, the **Blame** view shows the commit and the person that last changed each line.
`,
      },
    ],
  },
  {
    title: "Automation",
    sections: [
      {
        id: "ci",
        title: "CI: automatic builds and tests",
        summary: "Running your commands automatically on every push, secrets and following the results.",
        body: () => `
If you add a \`.tayyar/ci.yml\` file to the repository, your commands run in a container on every push (and on the PRs you choose). The results appear in the repository's **CI** section and as checks on PRs.

### Starter file

In a repository without CI, the **CI** section suggests a ready-made file like this one:

${FENCE}yaml
${ciSuggestedConfig("en").trimEnd()}
${FENCE}

### Fields

| Field | Meaning |
|---|---|
| \`on\` | When it runs: \`push\`, \`pull_request\` and branches. If left out, on every push |
| \`jobs.<name>\` | A job. Jobs run in parallel, at most 10 |
| \`image\` | Container image, with its version (\`node:22\`, \`python:3.12\`). Only images the administrator allows |
| \`steps\` | Commands run in order; plain text or \`name\` and \`run\`. At most 30 |
| \`timeout\` | Minutes; 30 by default, at most 60 |
| \`env\` | Environment variables |

### Secrets

Do not write passwords and API keys into the file.

1. Repository **Settings** → **CI secrets**.
2. Enter a **Name** (e.g. \`API_KEY\`) and a **Value**.
3. Use it in commands as \`$API_KEY\`.

The value appears as \`***\` in logs and is never shown in the interface again.

> **Warning:** anyone who can change the CI file (Developer and above) can read the value in a step; masking does not prevent that. Use secrets only for values these people may see.

### Built-in variables

\`CI\`, \`TAYYAR_SHA\`, \`TAYYAR_BRANCH\`, \`TAYYAR_REF\`, \`TAYYAR_REPOSITORY\`, \`TAYYAR_RUN_NUMBER\`, \`TAYYAR_EVENT\`, \`TAYYAR_PR_NUMBER\`.

### Managing runs

- The **Re-run** and **Cancel** buttons are on the run page.
- When a run fails, the person who pushed (and on a PR, the PR author too) gets a notification.

### Differences from GitHub Actions

\`uses:\`, \`needs:\`, \`strategy:\` and \`runs-on:\` are not supported. If the file uses them, the CI section says what to do.
`,
      },
      {
        id: "pages",
        title: "Pages: publishing a static site",
        summary: "Publishing the site in a repository at an address inside the company.",
        body: () => `
You can publish a repository's HTML/CSS/JS files as a website inside the company. Where to set it up: repository **Settings** → **Pages**. The site's address is shown on the same card.

### Source: Branch

A folder of the chosen branch (\`/\`, \`/docs\`, \`/dist\` …) is published as it is and updated on every push. For sites that need no build.

### Source: CI build output

CI builds the site. Add \`pages\` to the job in \`.tayyar/ci.yml\`:

${FENCE}yaml
${PAGES_EXAMPLE}
${FENCE}

### Other settings

- **Who can see it:** **People with repository access** or **Everyone in the company**. Signing in is required either way.
- **Pull request previews:** when on, every PR gets its own preview address; open it from the **Preview** box on the PR page.
- **Single-page application (SPA):** check it for apps such as React or Vue.
`,
      },
      {
        id: "yayin",
        title: "Automatic deployment to a server",
        summary: "Sending the project to your own server (VPS) or hosting automatically when a branch changes.",
        body: () => `
There are two ways. If you can run commands on the server (a VPS you reach over SSH), the first way is the easiest and the safest.

### 1. Connect a server (recommended)

The server checks the chosen branch once a minute and pulls the new version itself when it changes. You do not need to give Tayyar the server's password or key.

1. Repository **Settings** → **Servers** → **Connect a server**.
2. Choose the **Branch** (usually \`main\`) and enter the **Folder on the server** (e.g. \`/var/www/site\`).
3. If something should run after an update, write it in the **command** field (e.g. \`npm ci && npm run build\`). Otherwise leave it empty.
4. Copy the command that appears, connect to the server over SSH and paste it.
5. When you see **"✓ Server connected"**, you are done.

From then on, every change that reaches that branch (for example when a pull request is merged) arrives on the server within about a minute.

### What happens on the server

- The folder is brought to the latest state of the branch. Files deleted from the repository are deleted from the folder too.
- Files that are **not** in the repository are left alone: uploaded images and files such as \`.env\` stay where they are.
- No \`.git\` is created in the folder; the repository data lives in the user's home folder, under \`~/.tayyar-deploy\`.
- If there is a command, it runs inside that folder after every update.

> The command is **single-use** and valid for **${DEPLOY_LINK_TTL_MINUTES} minutes**. The server needs \`git\` and \`curl\`; administrator (root) rights are not required, but the user must be allowed to write to the folder.

### Following the status and disconnecting

Repository **Settings** → **Servers** shows the last contact and the last deployment of each server: which commit, when, **Succeeded** or **Failed**.

- The key the server holds can only **read** this repository; it cannot push and cannot see other repositories.
- **Disconnect** invalidates the key at once. The files on the server stay where they are.
- To remove it from the server completely, follow the two steps printed at the end of the setup: delete the related line with \`crontab -e\` and the folder under \`~/.tayyar-deploy\`.

### Something went wrong?

| What you see | What to do |
|---|---|
| "Code invalid, used or expired" | Generate a new command on the page |
| "No write access to the folder" | Create the folder and give that user write permission (e.g. \`sudo chown user /var/www/site\`), then try again with a new command |
| "Could not schedule it" | The server has no \`crontab\` or it is not allowed. Schedule the \`deploy.sh\` file shown on the screen to run once a minute yourself |
| Last deployment **Failed**: the command returned an error | Look at the \`~/.tayyar-deploy/<id>/last.log\` file on the server; to fix the command, disconnect and connect again |
| **No contact** | The server has not checked in for ${DEPLOY_OFFLINE_MINUTES} minutes: it may be off, or it cannot reach Tayyar |

### 2. Sending with CI (hosting with FTP or SSH)

If you cannot run commands on the server (shared hosting), CI does the sending. The server must be **reachable from the internet**; CI jobs cannot connect to addresses on the company's internal network.

1. On your computer, generate a key for this job only: \`ssh-keygen -t ed25519 -f deploy_key -N ""\`.
2. Add the contents of \`deploy_key.pub\` to the \`~/.ssh/authorized_keys\` file on the server.
3. Repository **Settings** → **CI secrets**: save the **whole** \`deploy_key\` file (all its lines) under the name \`DEPLOY_KEY\`.
4. Add this job to the \`.tayyar/ci.yml\` file (change the address and the folder to yours):

${FENCE}yaml
on:
  push:
    branches: [main]
jobs:
  deploy:
    image: node:22
    steps:
      - npm ci
      - npm run build
      - name: Upload to the server
        run: |
          mkdir -p ~/.ssh && printf '%s\\n' "$DEPLOY_KEY" > ~/.ssh/id && chmod 600 ~/.ssh/id
          scp -i ~/.ssh/id -o StrictHostKeyChecking=accept-new -r dist/* user@server.example.com:/var/www/site/
${FENCE}

> **Warning:** anyone who can change the CI file (Developer and above) can use this key. Give the key only the rights it needs on the server and [protect](#koruma) the \`main\` branch.
`,
      },
    ],
  },
  {
    title: "Security",
    sections: [
      {
        id: "secret",
        title: "Push rejected: secret detected",
        summary: "What to do when your push was rejected because it contains a password or a key.",
        body: () => `
Tayyar looks for passwords, tokens and private keys in the changes you push. If it finds one, it rejects the push. The value itself is not shown; only the file, the line and the first characters:

${FENCE}text
Tayyar: push refused: it may contain a secret. …
${FENCE}

The message lists the file, the line and the first characters of each value it found.

### What to do

1. Take the value out of the code; use an environment variable or [CI secrets](#ci).
2. Fix the commit: \`git commit --amend\` if it is the last commit, \`git rebase -i\` if it is older.
3. Push again.

> If the value is real, revoke it with its provider and create a new one. Even though it was not pushed, it is still on your computer and in the history.

### False alarm

If it really is a false alarm (e.g. test data), add a \`tayyar:allow-secret\` comment at the end of that line.

Commits made in the browser go through the same check.
`,
      },
      {
        id: "uyarilar",
        title: "Security: dependency alerts",
        summary: "When a known vulnerability is found in a package you use.",
        body: () => `
The repository's \`package-lock.json\`, \`pnpm-lock.yaml\`, \`yarn.lock\`, \`requirements.txt\` and \`poetry.lock\` files are compared with known vulnerabilities.

If a vulnerable package version is in use, an alert appears in the repository's **Security** section: the severity (**Critical**, **High**, **Moderate**, **Low**), the version in use and the version that fixes it.

### What to do

- Upgrade the package to the fixed version and push; the alert becomes **Fixed** on its own.
- If that is not possible, maintainers can dismiss the alert with a reason: **Not used**, **Risk accepted**, **False positive**, **No fix available**.

Maintainers of the repository get a notification about new high and critical alerts.
`,
      },
      {
        id: "hatalar",
        title: "Common messages",
        summary: "What error messages mean and how to solve them.",
        body: () => `
Messages from the server (git push, the connect commands, CI) are quoted as they appear. Some are shown in Turkish until the server messages are translated; their meaning follows in brackets.

### Git and push

| Message | What it means, what to do |
|---|---|
| Git asks for a password and does not accept mine | Your account password does not work in Git; [connect your computer](#baglan) |
| "Code invalid, used or expired" | The connect command is single-use; [get a new command](#baglan) |
| \`Tayyar: … protected branch, changes must go through a pull request.\` | The branch is protected; push the change to a branch and open a [pull request](#pr) |
| \`Tayyar: … force push is not allowed.\` | History cannot be rewritten on a protected branch; fix it with a new commit |
| \`Tayyar: … pushing needs the … role.\` | Your role is not enough to push to this branch; contact a maintainer of the repository |
| \`Tayyar: push reddedildi: gizli bilgi …\` (push rejected: secret) | See [Push rejected: secret detected](#secret) |

### Sign-in and links

| Message | What it means, what to do |
|---|---|
| "Too many attempts. Try again in N seconds." | A short wait after a few wrong attempts; try again when it is over |
| "The link is invalid, used or expired." | A set-password link is valid for 24 hours (a reset link for 30 minutes); ask for a new one |

### CI and server

| Message | What it means, what to do |
|---|---|
| CI: "The image of job … is not allowed" | Only allowed images run; ask your administrator to add the image to the allow list |
| "Storage is almost full…" | The server's disk is almost full; tell your administrator |

For a problem that is not listed here, contact your system administrator.
`,
      },
    ],
  },
];

export const guide: HelpGuide = { quickStart: QUICK_START, groups: GROUPS };
