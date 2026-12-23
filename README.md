# YAML Create

A visual YAML editor: build key/value trees with typed rows and drag-and-drop nesting, and get a live, validated YAML preview — no syntax memorization required.

**Live:** https://jctansg.github.io/yamlcreate/

## Requirements
- Node.js `>=22.23.4`
- npm

## Commands
Run these from the project root:

```sh
npm install
npm run dev       # local dev server at localhost:4321/yamlcreate/
npm run build     # production build into dist/
npm run preview   # preview dist/ locally
npm run astro ... # run Astro CLI commands
```

The deployable site is the `dist/` directory. It is deployed at `https://jctansg.github.io/yamlcreate/`, so `astro.config.mjs` sets `site` and `base`.

## Features
- Visual key/value rows with six types: text, number, boolean, object, list, null
- Drag rows to reorder or nest them into objects and lists
- Live syntax-highlighted YAML preview with row-level validation
- Undo/redo history, autosave draft and cross-tab conflict protection
- Rename the file, download `.yaml` or copy the generated YAML
- Collapsible rows, keyboard shortcuts and an accessible row-actions menu
- Dark/light theme, installable PWA with offline support

## Languages
English lives at `/`; the other eleven languages get their own routes (`/zh/`, `/hi/`, `/es/`, `/fr/`, `/id/`, `/pt/`, `/ru/`, `/ar/`, `/ja/`, `/ko/`, `/vi/`). `vn` is the internal code; it maps to the ISO `vi` prefix. Pick a language in the topbar to switch. Arabic renders right-to-left. The list of languages is English, 中文, हिन्दी, Español, Français, Bahasa Indonesia, Português, Русский, العربية, 日本語, 한국어, Tiếng Việt.

## How it works
- Runs entirely in the browser; no backend
- YAML is generated client-side by the app itself — no external parser or uploads
- Drafts autosave to localStorage; fully local tool (no BYOK)

## Project structure
```text
src/
├── pageComponents/   Page body (YamlCreate.astro)
├── layouts/          Base HTML document and head metadata
├── lib/              i18n dictionaries, locale helpers, SEO, sitemap
├── pages/            Routes (/, /[locale]/), 404 and sitemap.xml endpoint
├── scripts/          Application logic (app.js)
├── styles/           Global CSS
├── data/             Per-language head copy and JSON-LD metadata (seo.js)
└── content.js        Site identity and canonical URL
public/
├── icon.svg
├── og-image.png
├── manifest.webmanifest
└── sw.js             Service worker (PWA offline cache)
```

All twelve routes share one page component, one stylesheet and the same application code; changing tool logic or a translation is a single-file edit that takes effect on every language.

## Updating content
- Site identity and canonical URL: `SITE` in `src/content.js`
- Languages and URL prefixes: `src/lib/locales.js`
- Translations: `STR` in `src/lib/i18n.js`
- Per-language head copy and JSON-LD metadata: `SEO` and `JSONLD` in `src/data/seo.js`
- Page copy and markup: `src/pageComponents/YamlCreate.astro`
- Application logic: `src/scripts/app.js`
- Styles: `src/styles/global.css`
- Static files (icons, manifest, service worker): `public/`

## Deployment
1. Run `npm run build`.
2. Upload the contents of `dist/` to the static host.
3. Confirm `SITE.url` in `src/content.js` and `base` in `astro.config.mjs` match the final public URL.

## License
MIT
