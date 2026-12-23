import type { GitignoreTemplate, Locale } from '@tayyar/shared';

/**
 * Starter .gitignore files (ADR-065 §5). Both keep `.env` files out of the
 * repository (the example file stays in), the most common accident before
 * the push scan (ADR-064) would have to catch it. The comments are in the
 * language of the person who creates the repository (ADR-084).
 */
type Heading = 'env' | 'os' | 'dependencies' | 'buildOutput' | 'testCache' | 'logs' | 'compiled' | 'virtualEnvs' | 'packaging' | 'jupyter';

const HEADINGS: Record<Locale, Record<Heading, string>> = {
  tr: {
    env: "Ortam dosyaları: parolalar ve API anahtarları Git'e girmez",
    os: 'İşletim sistemi ve editör',
    dependencies: 'Bağımlılıklar',
    buildOutput: 'Derleme çıktıları',
    testCache: 'Test ve önbellek',
    logs: 'Loglar',
    compiled: 'Derlenmiş dosyalar',
    virtualEnvs: 'Sanal ortamlar',
    packaging: 'Paketleme',
    jupyter: 'Jupyter',
  },
  en: {
    env: 'Environment files: passwords and API keys stay out of Git',
    os: 'Operating system and editor',
    dependencies: 'Dependencies',
    buildOutput: 'Build output',
    testCache: 'Tests and caches',
    logs: 'Logs',
    compiled: 'Compiled files',
    virtualEnvs: 'Virtual environments',
    packaging: 'Packaging',
    jupyter: 'Jupyter',
  },
};

const SECTIONS: Record<GitignoreTemplate, [Heading, string[]][]> = {
  node: [
    ['dependencies', ['node_modules/', '.pnpm-store/']],
    ['buildOutput', ['dist/', 'build/', 'out/', '.next/', '.nuxt/', '.svelte-kit/', '.astro/', '.vercel/', '*.tsbuildinfo']],
    ['testCache', ['coverage/', '.cache/', '.turbo/', '.eslintcache']],
    ['logs', ['npm-debug.log*', 'yarn-debug.log*', 'yarn-error.log*', 'pnpm-debug.log*']],
  ],
  python: [
    ['compiled', ['__pycache__/', '*.py[cod]']],
    ['virtualEnvs', ['.venv/', 'venv/', 'env/']],
    ['packaging', ['build/', 'dist/', '*.egg-info/']],
    ['testCache', ['.pytest_cache/', '.mypy_cache/', '.ruff_cache/', '.coverage', 'htmlcov/']],
    ['jupyter', ['.ipynb_checkpoints/']],
  ],
};

const COMMON: [Heading, string[]][] = [
  ['env', ['.env', '.env.*', '!.env.example']],
  ['os', ['.DS_Store', 'Thumbs.db', '.idea/', '.vscode/*', '!.vscode/extensions.json', '*.swp']],
];

export function gitignoreTemplate(template: GitignoreTemplate, locale: Locale): string {
  const headings = HEADINGS[locale];
  return [...SECTIONS[template], ...COMMON].flatMap(([heading, lines]) => [`# ${headings[heading]}`, ...lines, '']).join('\n');
}
