import type { Plugin, Rollup } from 'vite';

/** What index.html holds in the source (and in dev, where nothing is bundled) in place of the file names. */
const PLACEHOLDER = '/* start files, written by the build */ {}';
const HOW_TO_FIX = 'The first script of index.html preloads these files; see build/start-files.ts.';

/** The pages the inline script of index.html can preload: their modules, by the end of the path. */
const PARTS = {
  app: ['/src/components/ui2/AppShell.tsx', '/src/pages/CirclePage.tsx'],
  landing: ['/src/pages/LandingPage.tsx'],
  invite: ['/src/pages/InvitePage.tsx'],
};
const LOCALE = /\/packages\/i18n\/locales\/([a-z-]+)\.json$/;
/** The landing's own words, a file per language (components/home/copy/load.ts). */
const WORDS = /\/src\/components\/home\/copy\/([a-z]{2})\.ts$/;

type StartFiles = Record<keyof typeof PARTS, string[]> & { locales: Record<string, string>; words: Record<string, string> };

/**
 * Tells index.html which hashed files a direct visit needs, so its first script can ask for them together with the
 * entry instead of one after another. Names only, without `/assets/`: the script appends the links itself. A static
 * `<link href="/assets/…">` would make the service worker (sw.js, assetUrlsOf) keep the file with the saved shell,
 * so every guest would store the graph, and one failed file would leave the shell unsaved.
 */
export function startFiles(): Plugin {
  return {
    name: 'start-files',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        if (!bundle) return html;
        if (html.split(PLACEHOLDER).length !== 2) throw new Error(`index.html must hold "${PLACEHOLDER}" once. ${HOW_TO_FIX}`);
        const files = collect(bundle);
        return {
          html: showLoaderFirst(html.replace(PLACEHOLDER, () => JSON.stringify(files))),
          tags: [
            {
              tag: 'link',
              attrs: { rel: 'preload', href: '/fonts/manrope-latin.woff2', as: 'font', type: 'font/woff2', crossorigin: '' },
              injectTo: 'head',
            },
            // Not a link: the browser leaves it alone, and sw.js keeps English with the saved shell. Offline it is the
            // language of a visitor whose own locale file is not on the device.
            { tag: 'meta', attrs: { name: 'offline-language', 'data-href': `/assets/${files.locales.en}` }, injectTo: 'head' },
          ],
        };
      },
    },
  };
}

/**
 * The loader of index.html has its own styles, so the app's stylesheet need not hold back the first paint: a print
 * stylesheet does not, and it becomes the page's own once loaded. The first render waits for it (src/main.tsx).
 * Browsers without `fetchpriority` fetch a print stylesheet last, so a preload asks for the file first.
 */
function showLoaderFirst(html: string): string {
  const links = html.match(/<link rel="stylesheet"[^>]*>/g) ?? [];
  if (links.length !== 1) throw new Error(`index.html must have one stylesheet, found ${links.length}. ${HOW_TO_FIX}`);
  const apply = "this.media='all'";
  return html.replace(links[0]!, (link) =>
    link.replace('rel="stylesheet"', 'rel="preload" as="style"')
    + link.replace(/>$/, ` media="print" fetchpriority="high" onload="${apply}" onerror="${apply}">`));
}

function collect(bundle: Rollup.OutputBundle): StartFiles {
  const chunks = Object.values(bundle).filter((file) => file.type === 'chunk');
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));

  /** A chunk with everything it imports statically, styles included. */
  const closure = (roots: Rollup.OutputChunk[]) => {
    const seen = new Set<string>();
    const visit = (chunk: Rollup.OutputChunk) => {
      if (seen.has(chunk.fileName)) return;
      seen.add(chunk.fileName);
      for (const css of chunk.viteMetadata?.importedCss ?? []) seen.add(css);
      for (const name of chunk.imports) {
        const next = byName.get(name);
        if (next) visit(next);
      }
    };
    roots.forEach(visit);
    return seen;
  };
  const entry = closure(chunks.filter((chunk) => chunk.isEntry));

  const bare = (name: string) => {
    if (!name.startsWith('assets/')) throw new Error(`${name} is not in assets/. ${HOW_TO_FIX}`);
    return name.slice('assets/'.length);
  };
  const part = (modules: string[]) => {
    const roots = modules.map((path) => {
      const chunk = chunks.find((item) => item.facadeModuleId?.replaceAll('\\', '/').endsWith(path));
      if (!chunk) throw new Error(`No chunk for ${path}. ${HOW_TO_FIX}`);
      return chunk;
    });
    return [...closure(roots)].filter((name) => !entry.has(name)).map(bare);
  };

  const byLanguage = (pattern: RegExp) => {
    const files: Record<string, string> = {};
    for (const chunk of chunks) {
      const code = pattern.exec(chunk.facadeModuleId?.replaceAll('\\', '/') ?? '')?.[1];
      if (code) files[code] = bare(chunk.fileName);
    }
    if (!files.en) throw new Error(`No English chunk for ${pattern}. ${HOW_TO_FIX}`);
    return files;
  };

  return {
    app: part(PARTS.app),
    landing: part(PARTS.landing),
    invite: part(PARTS.invite),
    locales: byLanguage(LOCALE),
    words: byLanguage(WORDS),
  };
}
