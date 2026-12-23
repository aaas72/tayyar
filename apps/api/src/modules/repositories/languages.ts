/**
 * Language breakdown of a commit's files (ADR-079), by file size like
 * GitHub's language bar. Only programming and markup languages count; data,
 * prose and configuration (JSON, YAML, Markdown, lock files) and vendored or
 * generated paths are left out. Colours follow GitHub Linguist.
 */
import type { LanguageStat } from '@tayyar/shared';

type Lang = readonly [name: string, color: string];

const L = {
  ts: ['TypeScript', '#3178c6'],
  js: ['JavaScript', '#f1e05a'],
  html: ['HTML', '#e34c26'],
  css: ['CSS', '#663399'],
  scss: ['SCSS', '#c6538c'],
  sass: ['Sass', '#a53b70'],
  less: ['Less', '#1d365d'],
  vue: ['Vue', '#41b883'],
  svelte: ['Svelte', '#ff3e00'],
  astro: ['Astro', '#ff5a03'],
  py: ['Python', '#3572a5'],
  ipynb: ['Jupyter Notebook', '#da5b0b'],
  java: ['Java', '#b07219'],
  kt: ['Kotlin', '#a97bff'],
  cs: ['C#', '#178600'],
  php: ['PHP', '#4f5d95'],
  blade: ['Blade', '#f7523f'],
  rb: ['Ruby', '#701516'],
  go: ['Go', '#00add8'],
  rs: ['Rust', '#dea584'],
  c: ['C', '#555555'],
  cpp: ['C++', '#f34b7d'],
  objc: ['Objective-C', '#438eff'],
  swift: ['Swift', '#f05138'],
  dart: ['Dart', '#00b4ab'],
  sh: ['Shell', '#89e051'],
  ps1: ['PowerShell', '#012456'],
  bat: ['Batchfile', '#c1f12e'],
  docker: ['Dockerfile', '#384d54'],
  make: ['Makefile', '#427819'],
  lua: ['Lua', '#000080'],
  r: ['R', '#198ce7'],
  pl: ['Perl', '#0298c3'],
  scala: ['Scala', '#c22d40'],
  ex: ['Elixir', '#6e4a7e'],
  hs: ['Haskell', '#5e5086'],
  groovy: ['Groovy', '#4298b8'],
  ejs: ['EJS', '#a91e50'],
  hbs: ['Handlebars', '#f7931e'],
  pug: ['Pug', '#a86454'],
  twig: ['Twig', '#c1d026'],
} as const satisfies Record<string, Lang>;

const BY_EXTENSION: Record<string, Lang> = {
  ts: L.ts, tsx: L.ts, mts: L.ts, cts: L.ts,
  js: L.js, jsx: L.js, mjs: L.js, cjs: L.js,
  html: L.html, htm: L.html, xhtml: L.html,
  css: L.css, scss: L.scss, sass: L.sass, less: L.less,
  vue: L.vue, svelte: L.svelte, astro: L.astro,
  py: L.py, pyw: L.py, ipynb: L.ipynb,
  java: L.java, kt: L.kt, kts: L.kt, cs: L.cs,
  php: L.php, rb: L.rb, go: L.go, rs: L.rs,
  c: L.c, h: L.c, cpp: L.cpp, cc: L.cpp, cxx: L.cpp, hpp: L.cpp, hh: L.cpp, hxx: L.cpp, m: L.objc, mm: L.objc,
  swift: L.swift, dart: L.dart,
  sh: L.sh, bash: L.sh, zsh: L.sh, ps1: L.ps1, psm1: L.ps1, bat: L.bat, cmd: L.bat,
  dockerfile: L.docker, mk: L.make, lua: L.lua, r: L.r, pl: L.pl, pm: L.pl,
  scala: L.scala, ex: L.ex, exs: L.ex, hs: L.hs, groovy: L.groovy, gradle: L.groovy,
  ejs: L.ejs, hbs: L.hbs, handlebars: L.hbs, pug: L.pug, twig: L.twig,
};

const BY_NAME: Record<string, Lang> = {
  dockerfile: L.docker,
  containerfile: L.docker,
  makefile: L.make,
  gnumakefile: L.make,
  rakefile: L.rb,
  gemfile: L.rb,
  jenkinsfile: L.groovy,
};

/** Directories whose content is third-party or generated. */
const SKIPPED_DIRS = new Set(['node_modules', 'vendor', 'bower_components', 'dist', 'build', 'out', '.next', '.nuxt', 'coverage', '__pycache__', 'venv', '.venv', 'target', 'Pods']);
const GENERATED = /\.min\.(js|css)$|\.(map|lock)$|-lock\.(json|yaml)$/i;

/** The bucket of the rest: a neutral name and `other: true`; the web shows its own word (ADR-084). */
export const OTHER_LANGUAGE = 'Other';
const OTHER_COLOR = '#8b949e';
/** Languages listed by name; the rest are folded into one "other" entry. */
export const LANGUAGES_SHOWN = 8;

/** Language of one path, or null when it does not count. */
export function languageOf(path: string): Lang | null {
  const parts = path.split('/');
  for (const dir of parts.slice(0, -1)) if (SKIPPED_DIRS.has(dir)) return null;
  const file = (parts.at(-1) ?? '').toLowerCase();
  if (GENERATED.test(file)) return null;
  if (BY_NAME[file]) return BY_NAME[file];
  if (file.endsWith('.blade.php')) return L.blade;
  if (file.startsWith('dockerfile.')) return L.docker;
  const dot = file.lastIndexOf('.');
  if (dot <= 0) return null;
  return BY_EXTENSION[file.slice(dot + 1)] ?? null;
}

/** Sums sizes per language; largest first, percentages with one decimal. */
export function languageBreakdown(files: ReadonlyArray<{ path: string; size: number }>): (LanguageStat & { other?: true })[] {
  const totals = new Map<string, { color: string; bytes: number }>();
  for (const f of files) {
    const lang = languageOf(f.path);
    if (!lang || f.size <= 0) continue;
    const entry = totals.get(lang[0]) ?? { color: lang[1], bytes: 0 };
    entry.bytes += f.size;
    totals.set(lang[0], entry);
  }
  const all = [...totals.entries()].map(([name, v]) => ({ name, color: v.color, bytes: v.bytes })).sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  const sum = all.reduce((n, l) => n + l.bytes, 0);
  if (sum === 0) return [];
  const shown = all.length > LANGUAGES_SHOWN ? all.slice(0, LANGUAGES_SHOWN - 1) : all;
  const rest = all.slice(shown.length);
  const out: { name: string; color: string; bytes: number; other?: true }[] = shown;
  if (rest.length > 0) out.push({ name: OTHER_LANGUAGE, color: OTHER_COLOR, bytes: rest.reduce((n, l) => n + l.bytes, 0), other: true });
  return out.map((l) => ({ ...l, percent: Math.round((l.bytes / sum) * 1000) / 10 }));
}
