# YAML Create

A visual YAML editor: build key/value trees with typed rows and drag-and-drop nesting, and get a live, validated YAML preview — no syntax memorization required.

**Live:** https://jctansg.github.io/yamlcreate/

## Features
- Visual key/value rows with six types: text, number, boolean, object, list, null
- Drag rows to reorder or nest them into objects and lists
- Live syntax-highlighted YAML preview with row-level validation
- Undo/redo history, autosave draft and cross-tab conflict protection
- Rename the file, download `.yaml` or copy the generated YAML
- Collapsible rows, keyboard shortcuts and an accessible row-actions menu
- Dark/light theme, installable PWA with offline support

## Languages
English, 中文, हिन्दी, Español, Français, Bahasa Indonesia, Português, Русский, العربية, 日本語, 한국어, Tiếng Việt — pick a language in the topbar.

## How it works
- Runs entirely in the browser; no backend
- YAML is generated client-side by the app itself — no external parser or uploads
- Drafts autosave to localStorage; fully local tool (no BYOK)

## Run locally
Any static server from the repo root or this folder:
```bash
python3 -m http.server 8000
# → http://localhost:8000/yamlcreate/index.html
```

## Structure
```
yamlcreate/
├── index.html … vn.html   # one page per language
├── style.css              # all styles
├── app.js                 # application logic (ES module)
├── i18n.js                # dictionaries + t()/applyStaticI18n()
├── sw.js                  # service worker (PWA offline cache)
├── manifest.webmanifest   # PWA manifest
└── icon.svg / og-image.png
```

## License
MIT
