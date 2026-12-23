# Third-party material

Tayyar is licensed under the GNU Affero General Public License, version 3 (see [LICENSE](LICENSE)). The repository also contains or derives from the following material under its own terms.

| What | Where | Source and license |
| --- | --- | --- |
| Common password list | `apps/api/assets/common-passwords.txt.gz` | Built by `scripts/build-common-passwords.mjs` from [SecLists](https://github.com/danielmiessler/SecLists) (`Passwords/Common-Credentials`, commit `ceb2223e`), MIT License, © Daniel Miessler, Jason Haddix and contributors |
| Language colours | `apps/api/src/modules/repositories/languages.ts` | Colour values follow [GitHub Linguist](https://github.com/github-linguist/linguist), MIT License, © GitHub, Inc. |

Runtime dependencies are installed from npm and are not part of this repository; their licenses (MIT, ISC, Apache-2.0, BSD and similar permissive licenses) are listed by `pnpm licenses list --prod`.

Vulnerability data used for dependency alerts is not bundled. Administrators import it from [OSV](https://osv.dev) at run time; each advisory carries the license of its source database.
