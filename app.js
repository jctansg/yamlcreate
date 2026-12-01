/*
 * YAML Create — application logic
 *
 * ES module. Imports { t, applyStaticI18n } from ./i18n.js and translates the
 * static markup on boot. All user-facing strings go through t().
 *
 * Storage: localStorage key 'yamlcreate' (autosaved draft).
 * Deps: none — YAML generation, validation and rendering are self-contained;
 * no uploads, no backend.
 */
import { t, applyStaticI18n } from './i18n.js';

applyStaticI18n();

    'use strict';
    (() => {
      // YAML Create app: a visual YAML editor. Rows form a tree of objects and
      // lists; every edit flows through mutate() → validate() →
      // generateYAML() so the preview, undo stack and saved draft stay in sync.
      /**
       * Query the first element matching a CSS selector.
       * @param {string} selector - CSS selector
       * @returns {Element|null} first match or null
       */
      const $ = selector => document.querySelector(selector);
      /**
       * Query all elements matching a CSS selector.
       * @param {string} selector - CSS selector
       * @returns {Element[]} matching elements
       */
      const $$ = selector => [...document.querySelectorAll(selector)];
      const STORAGE_KEY = 'yamlcreate';
      const MAX_ROWS = 1000;
      const MAX_DEPTH = 24;
      const TYPES = { text: t('type.text'), number: t('type.number'), boolean: t('type.boolean'), object: t('type.object'), list: t('type.list'), null: t('type.null') };
      const TYPE_LABELS = { text: `Aa  ${t('type.text')}`, number: `#  ${t('type.number')}`, boolean: `◐  ${t('type.boolean')}`, object: `{}  ${t('type.object')}`, list: `[]  ${t('type.list')}`, null: `∅  ${t('type.null')}` };
      // Conservative number shape shared by validation and generation — matches
      // the YAML 1.2 core schema int/float subset so values round-trip as numbers.
      const numberPattern = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
      /**
       * Deep-clone a JSON-safe value (row nodes, draft state).
       * @param {*} value - cloneable value
       * @returns {*} deep copy
       */
      const clone = value => JSON.parse(JSON.stringify(value));
      /**
       * HTML-escape a value for safe interpolation into markup.
       * @param {*} value - value to escape
       * @returns {string} escaped string
       */
      const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
      /**
       * Inline SVG sprite reference for a named icon.
       * @param {string} name - icon id suffix (e.g. 'plus')
       * @returns {string} svg markup
       */
      const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
      let sequence = 0;
      /**
       * Generate a unique row id (timestamp + counter).
       * @returns {string} row id
       */
      const makeId = () => `r${Date.now().toString(36)}${(++sequence).toString(36)}`;
      /**
       * Create a row node with a fresh id.
       * @param {string} [key=''] - object key (ignored in lists)
       * @param {string} [type='text'] - one of TYPES keys
       * @param {string} [value=''] - scalar value
       * @param {Array} [children=[]] - child rows for containers
       * @returns {object} row node
       */
      const makeRow = (key = '', type = 'text', value = '', children = []) => ({ id: makeId(), key, type, value, children, collapsed: false });
      /**
       * Whether a row is a container (object or list).
       * @param {object} node - row node
       * @returns {boolean}
       */
      const isContainer = node => node.type === 'object' || node.type === 'list';
      /**
       * Build the starter example document shown on first run.
       * @returns {object} valid persisted state
       */
      const sample = () => ({
        version: 1, name: 'config.yaml', rootType: 'object', indent: 2,
        rows: [
          makeRow('project', 'object', '', [
            makeRow('name', 'text', 'My next big idea'),
            makeRow('version', 'text', '1.0.0'),
            makeRow('published', 'boolean', 'false')
          ]),
          makeRow('server', 'object', '', [makeRow('host', 'text', 'localhost'), makeRow('port', 'number', '3000')]),
          makeRow('tags', 'list', '', [makeRow('', 'text', 'website'), makeRow('', 'text', 'side-project')])
        ]
      });
      let state = sample();
      let selectedId = null;
      let undoStack = [], redoStack = [], lastGroup = '', lastEdit = 0;
      let errors = new Map(), yaml = '', menuId = null, menuTrigger = null, drag = null, dragFrame = 0;
      let toastTimer, confirmCallback = null, lastStored = null, storageLocked = false, saved = false, dirty = false;
      const dialogFocus = new WeakMap();

      // ---------- persistence ----------
      /**
       * Verify a loaded draft: unique ids, sane depth and row counts.
       * @param {*} candidate - parsed localStorage JSON
       * @returns {boolean} true if usable as state
       */
      function validState(candidate) {
        if (!candidate || candidate.version !== 1 || typeof candidate.name !== 'string' || candidate.name.length > 100 ||
          !['object', 'list'].includes(candidate.rootType) || ![2, 4].includes(candidate.indent) || !Array.isArray(candidate.rows)) return false;
        const ids = new Set();
        let count = 0;
        /**
         * Recursively check depth/row limits and node fields.
         * @param {Array} nodes - sibling rows
         * @param {number} depth - current nesting depth
         * @returns {boolean}
         */
        function visit(nodes, depth) {
          return depth <= MAX_DEPTH && nodes.every(node => {
            if (!node || ++count > MAX_ROWS || typeof node.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(node.id) ||
              ids.has(node.id) || typeof node.key !== 'string' || typeof node.value !== 'string' ||
              !Object.hasOwn(TYPES, node.type) || !Array.isArray(node.children) || typeof node.collapsed !== 'boolean') return false;
            ids.add(node.id);
            return (!node.children.length || isContainer(node)) && (node.type !== 'boolean' || ['true', 'false'].includes(node.value)) &&
              (!node.children.length || visit(node.children, depth + 1));
          });
        }
        return visit(candidate.rows, 0);
      }

      /**
       * Show the persistent storage warning banner.
       * @param {string} message - localized warning text
       */
      function storageNotice(message) {
        $('#storage-notice').textContent = message;
        $('#storage-notice').hidden = false;
      }
      try {
        lastStored = localStorage.getItem(STORAGE_KEY);
        if (lastStored !== null) {
          const candidate = JSON.parse(lastStored);
          if (!validState(candidate)) throw new Error('Unreadable draft');
          state = candidate;
          saved = true;
        }
      } catch {
        storageLocked = true;
        storageNotice(lastStored !== null
          ? t('err.draftUnreadable')
          : t('err.storage'));
      }
      /**
       * Persist state to localStorage, refusing to overwrite drafts
       * changed in other tabs (compare-and-set via lastStored).
       * Side effects: writes localStorage, updates saved/dirty flags and the notice banner.
       */
      function save() {
        dirty = true;
        saved = false;
        if (!storageLocked) {
          try {
            if (localStorage.getItem(STORAGE_KEY) !== lastStored) {
              storageLocked = true;
              storageNotice(t('err.storageConflict'));
            } else {
              const serialized = JSON.stringify(state);
              localStorage.setItem(STORAGE_KEY, serialized);
              lastStored = serialized;
              saved = true;
              $('#storage-notice').hidden = true;
            }
          } catch {
            storageNotice(t('err.saveFail'));
          }
        }
        updateSaved();
      }
      /**
       * Refresh the save indicator for the current state.
       */
      function updateSaved() {
        $('#save-label').textContent = saved ? t('save.saved') : dirty || storageLocked ? t('save.tab') : t('save.example');
        $('#save-state').classList.toggle('unsaved', !saved && (dirty || storageLocked));
      }

      /**
       * Flatten the tree into {node, parent, index, depth, siblings} entries
       * for rendering and lookup.
       * @param {Array} [nodes=state.rows] - sibling rows to walk
       * @param {object|null} [parent=null] - parent row node
       * @param {number} [depth=0] - starting depth
       * @param {Array} [result=[]] - accumulator
       * @returns {Array} flattened entries in document order
       */
      function allRows(nodes = state.rows, parent = null, depth = 0, result = []) {
        nodes.forEach((node, index) => {
          result.push({ node, parent, siblings: nodes, index, depth });
          allRows(node.children, node, depth + 1, result);
        });
        return result;
      }
      /**
       * Look up a row's flattened info by id.
       * @param {string} id - row id
       * @returns {object|undefined} flattened entry
       */
      function find(id) { return allRows().find(item => item.node.id === id); }
      /**
       * Total rows in a subtree (the node plus all descendants).
       * @param {object} node - row node
       * @returns {number} row count
       */
      function countRows(node) { return 1 + node.children.reduce((sum, child) => sum + countRows(child), 0); }
      /**
       * Deepest nesting level inside a subtree.
       * @param {object} node - row node
       * @returns {number} extra levels below the node
       */
      function subtreeDepth(node) { return node.children.length ? 1 + Math.max(...node.children.map(subtreeDepth)) : 0; }
      /**
       * True when id is the node itself or one of its descendants.
       * @param {object} node - row node
       * @param {string} id - candidate row id
       * @returns {boolean}
       */
      function contains(node, id) { return node.id === id || node.children.some(child => contains(child, id)); }
      /**
       * The container kind (object or list) a row lives in.
       * @param {object} info - flattened entry from allRows()
       * @returns {string} 'object' | 'list'
       */
      function parentType(info) { return info.parent ? info.parent.type : state.rootType; }
      /**
       * Human-readable name for a row: its key, or "Item N" inside lists.
       * @param {object} node - row node
       * @returns {string} display name
       */
      function rowName(node) {
        const info = find(node.id);
        return info && parentType(info) === 'list' ? t('name.item', { n: info.index + 1 }) : node.key || t('name.untitled');
      }
      /**
       * Suffix a duplicate object key until it is unique among its siblings.
       * @param {string} key - desired key
       * @param {Array} siblings - sibling row nodes
       * @param {string|null} [ignoreId=null] - row id excluded from the used set
       * @returns {string} unique key
       */
      function uniqueKey(key, siblings, ignoreId = null) {
        const base = key.trim() ? key : 'new_key';
        const used = new Set(siblings.filter(node => node.id !== ignoreId).map(node => node.key));
        if (!used.has(base)) return base;
        let suffix = 2;
        while (used.has(`${base}_${suffix}`)) suffix++;
        return `${base}_${suffix}`;
      }
      /**
       * Rename duplicate keys throughout a subtree after structural edits.
       * @param {Array} nodes - sibling rows to normalize
       */
      function normalizeKeys(nodes) {
        const previous = [];
        nodes.forEach(node => { node.key = uniqueKey(node.key, previous); previous.push(node); });
      }
      /**
       * Serialize state for change detection.
       * @returns {string} JSON snapshot
       */
      function snapshot() { return JSON.stringify(state); }
      /**
       * Apply a state change: record undo, re-render and restore focus.
       * @param {Function} action - mutates state in place
       * @param {object} [opts]
       * @param {string} [opts.group=''] - undo grouping key (typing bursts)
       * @param {boolean} [opts.render=true] - false skips renderAll() (preview only)
       * @param {object} [opts.focus=null] - {id, field} to refocus after render
       * @returns {boolean} false when the action changed nothing
       */
      function mutate(action, { group = '', render = true, focus = null } = {}) {
        const before = snapshot();
        action();
        if (before === snapshot()) return false;
        const now = Date.now();
        if (!group || group !== lastGroup || now - lastEdit > 900) {
          undoStack.push(before);
          if (undoStack.length > 100) undoStack.shift();
        }
        lastGroup = group;
        lastEdit = now;
        redoStack = [];
        save();
        if (render) renderAll(); else updateOutput();
        if (focus) focusRow(focus.id, focus.field);
        return true;
      }
      /**
       * Step through the undo/redo stacks.
       * @param {'undo'|'redo'} direction - which stack to pop
       */
      function history(direction) {
        closeMenu(false);
        cancelDrag();
        const from = direction === 'undo' ? undoStack : redoStack;
        const to = direction === 'undo' ? redoStack : undoStack;
        if (!from.length) return;
        const focus = captureFocus();
        to.push(snapshot());
        state = JSON.parse(from.pop());
        lastGroup = '';
        save();
        renderAll();
        restoreFocus(focus);
        announce(direction === 'undo' ? t('hist.undo') : t('hist.redo'));
      }

      // ---------- validation & YAML generation ----------
      /**
       * Serialize a scalar as plain or quoted YAML text.
       * @param {string} text - raw value
       * @returns {string} YAML scalar (plain or double-quoted)
       */
      function quoteText(text) {
        // Conservative plain scalars keep YAML 1.1 and 1.2 readers from changing text types.
        if (/^[a-zA-Z_][a-zA-Z0-9_./ -]*$/.test(text) && text === text.trim() &&
          !/^(?:true|false|null|yes|no|on|off|y|n)$/i.test(text)) return text;
        return JSON.stringify(text).replace(/[\u007f-\u009f\u2028\u2029\ufffe\uffff]/g,
          char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
      }
      /**
       * Check every row — required keys, unique sibling keys, valid numbers.
       * Returns Map(id → issues); each issue is {msg, field} so inputs can be
       * flagged without matching localized text.
       * @returns {Map<string, Array>} row id → issue list
       */
      function validate() {
        const found = new Map();
        /**
         * Walk one level of siblings collecting validation issues.
         * @param {Array} nodes - sibling rows
         * @param {string} type - container kind they live in
         */
        function visit(nodes, type) {
          const seen = new Map();
          nodes.forEach(node => {
            const issues = [];
            if (type === 'object') {
              if (!node.key.trim()) issues.push({ msg: t('err.keyRequired'), field: 'key' });
              if (seen.has(node.key)) {
                const first = seen.get(node.key);
                if (!found.has(first)) found.set(first, []);
                const dup = t('err.keyDup');
                if (!found.get(first).some(i => i.msg === dup)) found.get(first).push({ msg: dup, field: 'key' });
                issues.push({ msg: dup, field: 'key' });
              } else seen.set(node.key, node.id);
            }
            if (node.type === 'number' && !numberPattern.test(node.value.trim())) issues.push({ msg: t('err.number'), field: 'value' });
            if (issues.length) found.set(node.id, [...(found.get(node.id) || []), ...issues]);
            if (isContainer(node)) visit(node.children, node.type);
          });
        }
        visit(state.rows, state.rootType);
        return found;
      }
      /**
       * Build the YAML text plus per-line markup for the highlighted preview.
       * @returns {{text: string, lines: Array}} raw YAML and per-line render data
       */
      function generateYAML() {
        const lines = [];
        /**
         * Push one output line (raw + HTML-marked) tagged with its source row id.
         * @param {number} indent - spaces of indentation
         * @param {string} prefix - "key:" or "-"
         * @param {string} value - serialized scalar
         * @param {string} type - css class suffix for the value span
         * @param {string|null} id - source row id
         */
        function line(indent, prefix, value, type, id) {
          const text = ' '.repeat(indent);
          lines.push({ id, raw: text + prefix + value, markup: `${text}${prefix}<span class="yaml-${type}">${escape(value)}</span>` });
        }
        /**
         * Recursively emit YAML lines for a sibling list.
         * @param {Array} nodes - sibling rows
         * @param {string} kind - container kind (object|list)
         * @param {number} depth - nesting depth
         */
        function visit(nodes, kind, depth) {
          nodes.forEach(node => {
            const indent = depth * state.indent;
            const prefix = kind === 'object' ? quoteText(node.key) + ':' : '-';
            const prefixHTML = kind === 'object'
              ? `<span class="yaml-key">${escape(quoteText(node.key))}</span><span class="yaml-punctuation">:</span>`
              : '<span class="yaml-punctuation">-</span>';
            let value = '';
            if (isContainer(node)) value = node.children.length ? '' : node.type === 'object' ? '{}' : '[]';
            else if (node.type === 'null') value = 'null';
            else if (node.type === 'text') value = quoteText(node.value);
            else if (node.type === 'boolean') value = node.value;
            else value = numberPattern.test(node.value.trim()) ? node.value.trim() : quoteText(node.value);
            line(indent, prefix + (value ? ' ' : ''), value, isContainer(node) ? 'punctuation' : node.type, node.id);
            lines[lines.length - 1].markup = ' '.repeat(indent) + prefixHTML + (value ? ' ' : '') + `<span class="yaml-${isContainer(node) ? 'punctuation' : node.type}">${escape(value)}</span>`;
            if (isContainer(node) && node.children.length) visit(node.children, node.type, depth + 1);
          });
        }
        if (state.rows.length) visit(state.rows, state.rootType, 0);
        else lines.push({ id: null, raw: state.rootType === 'object' ? '{}' : '[]', markup: `<span class="yaml-punctuation">${state.rootType === 'object' ? '{}' : '[]'}</span>` });
        return { text: lines.map(item => item.raw).join('\n') + '\n', lines };
      }
      /**
       * Derive a safe .yaml filename from state.name.
       * @returns {string} sanitized filename with .yaml/.yml extension
       */
      function fileName() {
        const name = state.name.trim().replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '-').replace(/[. ]+$/, '');
        const extension = name.match(/\.ya?ml$/i)?.[0] || '.yaml';
        const stem = /\.ya?ml$/i.test(name) ? name.slice(0, -extension.length) : name;
        let base = '';
        // Stay within the input's limit and common filesystem byte limits without splitting Unicode.
        for (const char of stem) {
          const candidate = base + char + extension;
          if (candidate.length > 100 || new TextEncoder().encode(candidate).length > 240) break;
          base += char;
        }
        return (base.replace(/[. ]+$/, '') || 'config') + extension;
      }
      // ---------- rendering ----------
      /**
       * Render one tree row: key/value inputs, type picker, disclosure and actions.
       * @param {object} node - row node
       * @param {number} index - position among siblings
       * @param {string} kind - container kind the row lives in
       * @param {number} depth - nesting depth
       * @returns {string} row HTML
       */
      function renderRow(node, index, kind, depth) {
        const container = isContainer(node);
        const visualDepth = Math.min(depth, 6);
        const name = kind === 'list' ? t('name.item', { n: index + 1 }) : node.key || t('name.untitled');
        const disclosure = container
          ? `<button class="icon-button disclosure" data-action="collapse" aria-expanded="${!node.collapsed}" aria-label="${escape((node.collapsed ? t('aria.collapse') : t('aria.expand')) + ' ' + name)}">${icon('chevron')}</button>`
          : '<span class="root-spacer" aria-hidden="true"></span>';
        const guides = Array.from({ length: visualDepth }, (_, level) => `<span class="tree-guide" style="--level:${level}" aria-hidden="true"></span>`).join('');
        const connector = depth ? '<span class="branch-connector" aria-hidden="true"></span>' : '';
        const key = kind === 'list'
          ? `<span class="item-label" title="${t('list.noKeys')}">${t('list.item', { n: index + 1 })}</span>`
          : `<input class="key-input" data-field="key" value="${escape(node.key)}" placeholder="key_name" aria-label="${escape(t('aria.keyFor', { name }))}" autocomplete="off" spellcheck="false" aria-describedby="error-${node.id}">`;
        let value;
        if (container) {
          value = `<span class="collection-value">${t(node.type === 'object' ? (node.children.length === 1 ? 'count.keyOne' : 'count.keyMany') : (node.children.length === 1 ? 'count.itemOne' : 'count.itemMany'), { n: node.children.length })}</span><button class="add-child" data-action="child" title="${t('menu.child')}" aria-label="${escape(t('aria.addChild', { name }))}">${icon('plus')}<span>${t('row.addShort')}</span></button>`;
        } else if (node.type === 'boolean') {
          value = `<select class="bool-select" data-field="value" aria-label="${escape(t('aria.valueFor', { name }))}"><option value="true"${node.value === 'true' ? ' selected' : ''}>true</option><option value="false"${node.value === 'false' ? ' selected' : ''}>false</option></select>`;
        } else if (node.type === 'null') {
          value = '<span class="null-value">null</span>';
        } else if (node.type === 'number') {
          value = `<input class="value-input number-value" data-field="value" value="${escape(node.value)}" placeholder="0" inputmode="decimal" aria-label="${escape(t('aria.valueFor', { name }))}" aria-describedby="error-${node.id}" autocomplete="off" spellcheck="false">`;
        } else {
          value = `<textarea class="value-input" data-field="value" rows="1" placeholder="${t('ph.value')}" aria-label="${escape(t('aria.valueFor', { name }))}" spellcheck="false"></textarea>`;
        }
        return `<div class="tree-row${container ? ' is-group' : ''}${selectedId === node.id ? ' selected' : ''}" role="listitem" data-id="${node.id}" data-depth="${depth}" style="--depth:${visualDepth}" aria-label="${escape(t('aria.row', { name, type: TYPES[node.type], level: depth + 1 }))}">
          <button class="icon-button grab" data-action="grab" title="${t('grab.title')}" aria-label="${escape(t('aria.move', { name }))}" aria-describedby="handle-instructions">${icon('grip')}</button>
          <div class="key-cell">${guides}${connector}${disclosure}${key}</div>
          <select class="type-select" data-field="type" data-type="${node.type}" aria-label="${escape(t('aria.typeFor', { name }))}">${Object.entries(TYPES).map(([type, label]) => `<option value="${type}"${type === node.type ? ' selected' : ''}>${TYPE_LABELS[type]}</option>`).join('')}</select>
          <div class="value-cell">${value}</div>
          <button class="icon-button more-button" data-action="menu" title="${t('aria.rowActions')}" aria-label="${escape(t('aria.actions', { name }))}" aria-haspopup="menu" aria-expanded="false">${icon('more')}</button>
          <div class="row-error" id="error-${node.id}" hidden></div>
        </div>`;
      }
      /**
       * Render the whole row tree into #rows.
       */
      function renderRows() {
        let html = '';
        /**
         * Append row HTML for siblings, recursing into expanded containers.
         * @param {Array} nodes - sibling rows
         * @param {string} kind - container kind
         * @param {number} depth - nesting depth
         */
        function visit(nodes, kind, depth) {
          nodes.forEach((node, index) => {
            html += renderRow(node, index, kind, depth);
            if (!node.collapsed) visit(node.children, node.type, depth + 1);
          });
        }
        visit(state.rows, state.rootType, 0);
        $('#rows').innerHTML = html || `<div class="empty-state"><span class="empty-icon">${icon('branch')}</span><h3>${t('empty.h')}</h3><p>${t('empty.p')}</p></div>`;
        const nodes = new Map(allRows().map(info => [info.node.id, info.node]));
        $$('#rows .tree-row').forEach(element => {
          const node = nodes.get(element.dataset.id);
          element.querySelectorAll('[data-field]').forEach(field => { field.value = node[field.dataset.field]; });
          const textarea = element.querySelector('textarea');
          if (textarea) sizeTextarea(textarea);
        });
      }
      /**
       * Re-render everything after structural changes: name, indent,
       * root type, rows, output.
       */
      function renderAll() {
        closeMenu(false);
        $('#filename').value = state.name;
        $('#indent-select').value = state.indent;
        $('#root-select').value = state.rootType;
        if (selectedId && !find(selectedId)) selectedId = null;
        renderRows();
        updateOutput();
        updateSaved();
      }
      /**
       * Re-validate, regenerate the YAML preview, and sync stats,
       * status and row errors.
       */
      function updateOutput() {
        errors = validate();
        const entries = allRows();
        const byId = new Map(entries.map(info => [info.node.id, info]));
        const generated = generateYAML();
        yaml = generated.text;
        // Each generated line carries its source row id so the preview can
        // highlight the active row and flag lines with validation errors.
        $('#yaml-lines').innerHTML = generated.lines.map((line, index) =>
          `<span class="code-line${line.id === selectedId ? ' active-line' : ''}${errors.has(line.id) ? ' invalid-line' : ''}"${line.id ? ` data-line-id="${line.id}"` : ''}><span class="line-number" aria-hidden="true">${index + 1}</span>${line.markup}</span>`
        ).join('');
        $('#preview-filename').textContent = fileName();
        $('#preview-filename').title = fileName();
        $('#structure-title').setAttribute('aria-label', fileName());
        $('#file-stats').textContent = t(generated.lines.length === 1 ? 'stats.linesOne' : 'stats.linesMany', { n: generated.lines.length });
        $('#yaml-status-text').textContent = errors.size ? t(errors.size === 1 ? 'status.needOne' : 'status.needMany', { n: errors.size }) : t('status.valid');
        $('#yaml-status').classList.toggle('has-errors', errors.size > 0);
        $('#validation-bar').hidden = !errors.size;
        $('#validation-summary').textContent = t(errors.size === 1 ? 'valid.needFixOne' : 'valid.needFixMany', { n: errors.size });
        $('#export-button').disabled = errors.size > 0;
        $('#copy-button').disabled = errors.size > 0;
        $('#export-button').title = errors.size ? t('export.fixTitle') : t('export.title');
        $('#undo-button').disabled = !undoStack.length;
        $('#redo-button').disabled = !redoStack.length;
        $$('#rows .tree-row').forEach(element => {
          const info = byId.get(element.dataset.id);
          const name = parentType(info) === 'list' ? t('name.item', { n: info.index + 1 }) : info.node.key || t('name.untitled');
          element.setAttribute('aria-label', t('aria.row', { name, type: TYPES[info.node.type], level: info.depth + 1 }));
          element.querySelector('[data-field="key"]')?.setAttribute('aria-label', t('aria.keyFor', { name }));
          element.querySelector('[data-field="value"]')?.setAttribute('aria-label', t('aria.valueFor', { name }));
          element.querySelector('[data-field="type"]').setAttribute('aria-label', t('aria.typeFor', { name }));
          element.querySelector('.grab').setAttribute('aria-label', t('aria.move', { name }));
          element.querySelector('.more-button').setAttribute('aria-label', t('aria.actions', { name }));
          element.querySelector('.add-child')?.setAttribute('aria-label', t('aria.addChild', { name }));
          element.querySelector('.disclosure')?.setAttribute('aria-label', (info.node.collapsed ? t('aria.collapse') : t('aria.expand')) + ' ' + name);
          const issues = errors.get(element.dataset.id) || [];
          element.classList.toggle('invalid', !!issues.length);
          const message = element.querySelector('.row-error');
          message.hidden = !issues.length;
          message.textContent = issues.map(issue => issue.msg).join(' ');
          element.querySelectorAll('.key-input, .number-value').forEach(input => {
            input.setAttribute('aria-invalid', String(issues.some(issue => issue.field === input.dataset.field)));
          });
        });
        updateSelection();
      }
      /**
       * Auto-grow a value textarea up to a maximum height.
       * @param {HTMLTextAreaElement} textarea - textarea to size
       */
      function sizeTextarea(textarea) {
        textarea.style.height = 'auto';
        textarea.style.height = Math.min(120, Math.max(26, textarea.scrollHeight + 2)) + 'px';
      }
      /**
       * Highlight the selected row/line and enable or disable the move buttons.
       */
      function updateSelection() {
        const info = selectedId && find(selectedId);
        $$('#rows .tree-row').forEach(element => element.classList.toggle('selected', element.dataset.id === selectedId));
        $$('.code-line').forEach(element => element.classList.toggle('active-line', element.dataset.lineId === selectedId));
        $('#selection-caption').textContent = info ? t('sel.editing', { name: rowName(info.node) }) : t('sel.caption');
        $$('[data-move]').forEach(button => {
          button.disabled = !info || (button.dataset.move === 'up' || button.dataset.move === 'indent') && info.index === 0 ||
            button.dataset.move === 'down' && info.index === info.siblings.length - 1 || button.dataset.move === 'outdent' && !info.parent;
        });
      }
      /**
       * Set the selected row id and refresh the selection UI.
       * @param {string|null} id - row id to select
       */
      function select(id) {
        if (selectedId === id) return;
        selectedId = id;
        updateSelection();
      }
      /**
       * Focus a field in a row and scroll it into view.
       * @param {string} id - row id
       * @param {string} [field='key'] - data-field to focus (falls back to grab handle)
       */
      function focusRow(id, field = 'key') {
        const element = $(`#rows [data-id="${id}"]`);
        if (!element) return;
        const target = element.querySelector(`[data-field="${field}"]`) || element.querySelector('.grab');
        target.focus({ preventScroll: true });
        element.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
        select(id);
      }
      /**
       * Remember which field has focus so it can be restored after a re-render.
       * @param {Element} [active=document.activeElement] - focused element
       * @returns {object} {id, field} or {element} focus descriptor
       */
      function captureFocus(active = document.activeElement) {
        const row = active?.closest('.tree-row');
        return row ? { id: row.dataset.id, field: active.dataset.field || 'grab' } : { element: active };
      }
      /**
       * Return focus to the previously active field, falling back sensibly.
       * @param {object} focus - descriptor from captureFocus()
       */
      function restoreFocus(focus) {
        if (focus?.id && find(focus.id)) focusRow(focus.id, focus.field);
        else if (focus?.element?.isConnected) focus.element.focus({ preventScroll: true });
        else if (selectedId && find(selectedId)) focusRow(selectedId, 'grab');
        else $('#add-button').focus({ preventScroll: true });
      }
      // ---------- feedback (announce & toast) ----------
      /**
       * Update the screen-reader live region.
       * @param {string} message - announcement text
       */
      function announce(message) {
        $('#announcer').textContent = '';
        requestAnimationFrame(() => { $('#announcer').textContent = message; });
      }
      /**
       * Show a transient toast, optionally with an Undo action.
       * @param {string} message - toast text
       * @param {boolean} [undo=false] - show an Undo button (longer timeout)
       */
      function toast(message, undo = false) {
        clearTimeout(toastTimer);
        $('#toast-text').textContent = message;
        $('#toast-undo').hidden = !undo;
        $('#toast').classList.add('show');
        announce(message);
        toastTimer = setTimeout(() => $('#toast').classList.remove('show'), undo ? 6500 : 4000);
      }

      // ---------- row operations ----------
      /**
       * Guard against exceeding MAX_ROWS; toasts and returns false when full.
       * @param {number} [extra=1] - rows about to be added
       * @returns {boolean} true when the addition fits
       */
      function capacity(extra = 1) {
        if (allRows().length + extra <= MAX_ROWS) return true;
        toast(t('toast.maxRows', { max: MAX_ROWS }));
        return false;
      }
      /**
       * Rows converted to containers may need one extra slot for their kept value.
       * @param {object} node - row node
       * @returns {number} 1 when a "value" child will be kept, else 0
       */
      function extraForContainer(node) { return !isContainer(node) && (node.type !== 'text' || node.value !== '') ? 1 : 0; }
      /**
       * Turn a scalar row into an object or list, preserving its value as a
       * child named "value" when it would otherwise be lost.
       * @param {object} node - row node (mutated)
       * @param {string} [type='object'] - target container type
       * @returns {boolean} true when a child was added to preserve the value
       */
      function ensureContainer(node, type = 'object') {
        if (isContainer(node)) return false;
        const kept = extraForContainer(node) > 0;
        if (kept) node.children.push(makeRow('value', node.type, node.value));
        node.type = type;
        node.value = '';
        node.collapsed = false;
        return kept;
      }
      /**
       * Insert a new empty row at the root or inside a container.
       * @param {string|null} [parentId=null] - container row id (null = root)
       * @param {string|null} [afterId=null] - insert after this sibling id
       */
      function addRow(parentId = null, afterId = null) {
        const parentInfo = parentId && find(parentId);
        if (parentInfo && parentInfo.depth >= MAX_DEPTH) return toast(t('toast.maxDepth', { n: MAX_DEPTH + 1 }));
        if (!capacity(1 + (parentInfo ? extraForContainer(parentInfo.node) : 0))) return;
        const newRow = makeRow();
        let kept = false;
        mutate(() => {
          const parent = parentInfo?.node;
          if (parent) { kept = ensureContainer(parent); parent.collapsed = false; }
          const siblings = parent ? parent.children : state.rows;
          const index = afterId ? siblings.findIndex(node => node.id === afterId) + 1 : siblings.length;
          siblings.splice(index, 0, newRow);
          selectedId = newRow.id;
        }, { focus: { id: newRow.id } });
        if (kept) toast(t('toast.parentKept'));
        else announce(t('announce.rowAdded'));
      }
      /**
       * Convert a row to another type, restructuring children and value as needed.
       * @param {string} id - row id
       * @param {string} type - target type (TYPES key)
       */
      function changeType(id, type) {
        const info = find(id);
        if (!info || info.node.type === type) return;
        const node = info.node;
        /**
         * Perform the type change inside mutate(), after capacity checks.
         * Re-renders and toasts when the change is refused or keeps a value.
         */
        const apply = () => {
          if (['object', 'list'].includes(type) && !isContainer(node) && extraForContainer(node) &&
            (info.depth >= MAX_DEPTH || !capacity(1))) {
            renderAll();
            if (info.depth >= MAX_DEPTH) toast(t('toast.maxDepth', { n: MAX_DEPTH + 1 }));
            return;
          }
          let kept = false;
          mutate(() => {
            if (type === 'object' || type === 'list') {
              kept = ensureContainer(node, type);
              node.type = type;
              if (type === 'object') normalizeKeys(node.children);
            } else {
              const previousType = node.type;
              node.children = [];
              node.collapsed = false;
              node.type = type;
              if (type === 'boolean') node.value = node.value === 'false' ? 'false' : 'true';
              else if (type === 'null') node.value = '';
              else if (isContainer({ type: previousType }) || previousType === 'null') node.value = type === 'number' ? '0' : '';
            }
          }, { focus: { id, field: 'type' } });
          if (kept) toast(t('toast.valueKept'));
        };
        if (isContainer(node) && node.children.length && !['object', 'list'].includes(type)) {
          const selectElement = $(`[data-id="${id}"] [data-field="type"]`);
          if (selectElement) selectElement.value = node.type;
          ask(t('confirm.changeTypeTitle', { type: TYPES[type].toLowerCase() }), t('confirm.changeTypeDesc', { n: countRows(node) - 1, name: rowName(node) }), t('btn.changeType'), apply, selectElement);
        } else apply();
      }
      /**
       * Deep-copy a row with fresh ids next to itself.
       * @param {string} id - row id to duplicate
       */
      function duplicateRow(id) {
        const info = find(id);
        if (!info || !capacity(countRows(info.node))) return;
        const duplicated = clone(info.node);
        /**
         * Assign fresh ids throughout a copied subtree.
         * @param {object} node - copied row node (mutated)
         */
        function refreshIds(node) { node.id = makeId(); node.children.forEach(refreshIds); }
        refreshIds(duplicated);
        mutate(() => {
          if (parentType(info) === 'object') duplicated.key = uniqueKey(duplicated.key, info.siblings);
          info.siblings.splice(info.index + 1, 0, duplicated);
          selectedId = duplicated.id;
        }, { focus: { id: duplicated.id } });
        toast(t('toast.duplicated'), true);
      }
      /**
       * Remove a row and its whole subtree.
       * @param {string} id - row id
       */
      function deleteRow(id) {
        const info = find(id);
        if (!info) return;
        const name = rowName(info.node);
        const count = countRows(info.node);
        const next = info.siblings[info.index + 1] || info.siblings[info.index - 1] || info.parent;
        mutate(() => { info.siblings.splice(info.index, 1); selectedId = next?.id || null; });
        if (selectedId) focusRow(selectedId, 'grab'); else $('#add-root').focus();
        toast(count > 1 ? t(count === 2 ? 'toast.removedKidsOne' : 'toast.removedKidsMany', { name, n: count - 1 }) : t('toast.removed', { name }), true);
      }

      /**
       * Check whether row id can be dropped on target in the given zone:
       * 'inside' nests under target, 'before'/'after' are siblings,
       * 'root-end' appends at top level.
       * @param {string} id - dragged row id
       * @param {string|null} targetId - drop target row id (null for root-end)
       * @param {string} zone - drop zone
       * @returns {boolean}
       */
      function canMove(id, targetId, zone) {
        const source = find(id);
        if (!source) return false;
        if (zone === 'root-end') return subtreeDepth(source.node) <= MAX_DEPTH;
        const target = find(targetId);
        if (!target || contains(source.node, targetId)) return false;
        const newDepth = target.depth + (zone === 'inside' ? 1 : 0);
        if (newDepth + subtreeDepth(source.node) > MAX_DEPTH) return false;
        return zone !== 'inside' || allRows().length + extraForContainer(target.node) <= MAX_ROWS;
      }
      /**
       * Move a row to a new parent or position (before, after or inside).
       * @param {string} id - row id to move
       * @param {string|null} targetId - target row id (null for root-end)
       * @param {string} zone - drop zone from canMove()
       * @returns {boolean} false when the move was rejected
       */
      function moveRow(id, targetId, zone) {
        if (!canMove(id, targetId, zone)) return false;
        const source = find(id);
        const name = rowName(source.node);
        let kept = false, renamed = false;
        const changed = mutate(() => {
          source.siblings.splice(source.index, 1);
          let siblings, type, index;
          if (zone === 'root-end') {
            siblings = state.rows; type = state.rootType; index = siblings.length;
          } else {
            const target = find(targetId);
            if (zone === 'inside') {
              kept = ensureContainer(target.node);
              target.node.collapsed = false;
              siblings = target.node.children; type = target.node.type; index = siblings.length;
            } else {
              siblings = target.siblings; type = parentType(target); index = target.index + (zone === 'after' ? 1 : 0);
            }
          }
          if (type === 'object') {
            const key = uniqueKey(source.node.key, siblings);
            renamed = key !== source.node.key;
            source.node.key = key;
          }
          siblings.splice(index, 0, source.node);
          selectedId = id;
        }, { focus: { id, field: 'grab' } });
        if (changed) {
          const detail = kept ? t('toast.movedKept') : renamed ? t('toast.movedRenamed') : '';
          toast(`${t('toast.moved', { name })}${detail}`, true);
        }
        return changed;
      }
      /**
       * Move the selected row up, down, indent or outdent via the toolbar.
       * @param {string} direction - 'up' | 'down' | 'indent' | 'outdent'
       * @param {string} [id=selectedId] - row id to move
       */
      function moveSelected(direction, id = selectedId) {
        const info = id && find(id);
        if (!info) return;
        if (direction === 'up' && info.index > 0) moveRow(id, info.siblings[info.index - 1].id, 'before');
        else if (direction === 'down' && info.index < info.siblings.length - 1) moveRow(id, info.siblings[info.index + 1].id, 'after');
        else if (direction === 'indent' && info.index > 0) {
          if (!moveRow(id, info.siblings[info.index - 1].id, 'inside')) announce(t('announce.cantNest'));
        } else if (direction === 'outdent' && info.parent) moveRow(id, info.parent.id, 'after');
      }

      /**
       * Open the per-row actions menu.
       * @param {string} id - row id
       * @param {Element} trigger - button that opened the menu
       */
      function openMenu(id, trigger) {
        closeMenu(false);
        const info = find(id);
        if (!info) return;
        menuId = id;
        menuTrigger = trigger;
        select(id);
        trigger.setAttribute('aria-expanded', 'true');
        /**
         * Build one menu item button.
         * @param {string} action - menu action id
         * @param {string} label - item label
         * @param {string} glyph - icon name
         * @param {boolean} [disabled=false]
         * @param {boolean} [danger=false] - style as destructive
         * @returns {string} button HTML
         */
        const item = (action, label, glyph, disabled = false, danger = false) =>
          `<button role="menuitem" data-menu-action="${action}"${disabled ? ' disabled' : ''}${danger ? ' class="danger"' : ''}>${icon(glyph)}${label}</button>`;
        $('#row-menu').innerHTML =
          item('child', t('menu.child'), 'branch') +
          item('sibling', t('menu.sibling'), 'plus') +
          item('duplicate', t('menu.duplicate'), 'copy') +
          '<div class="menu-separator" role="separator"></div>' +
          item('up', t('menu.up'), 'up', info.index === 0) +
          item('down', t('menu.down'), 'down', info.index === info.siblings.length - 1) +
          item('indent', t('menu.indent'), 'indent', info.index === 0) +
          item('outdent', t('menu.outdent'), 'outdent', !info.parent) +
          '<div class="menu-separator" role="separator"></div>' +
          item('delete', t('menu.delete'), 'trash', false, true);
        const menu = $('#row-menu');
        menu.hidden = false;
        const rect = trigger.getBoundingClientRect();
        menu.style.left = Math.max(10, Math.min(innerWidth - menu.offsetWidth - 10, rect.right - menu.offsetWidth)) + 'px';
        menu.style.top = Math.max(10, Math.min(innerHeight - menu.offsetHeight - 10, rect.bottom + 5)) + 'px';
        menu.querySelector('button:not(:disabled)').focus();
      }
      /**
       * Close the row actions menu.
       * @param {boolean} [restore=true] - return focus to the trigger
       */
      function closeMenu(restore = true) {
        if (!menuId) return;
        $('#row-menu').hidden = true;
        menuTrigger?.setAttribute('aria-expanded', 'false');
        if (restore && menuTrigger?.isConnected) menuTrigger.focus();
        menuId = null;
        menuTrigger = null;
      }
      // ---------- dialogs ----------
      /**
       * Open a <dialog> and remember focus for restore.
       * @param {HTMLDialogElement} dialog - dialog element
       * @param {Element} [opener=document.activeElement] - element to restore focus to
       */
      function showDialog(dialog, opener = document.activeElement) {
        dialogFocus.set(dialog, captureFocus(opener));
        dialog.showModal();
      }
      /**
       * Show a confirmation dialog that runs the callback only when confirmed.
       * @param {string} title - dialog title
       * @param {string} description - dialog body
       * @param {string} label - confirm button label
       * @param {Function} callback - runs on confirm
       * @param {Element} [opener=document.activeElement] - focus restore target
       */
      function ask(title, description, label, callback, opener = document.activeElement) {
        $('#confirm-title').textContent = title;
        $('#confirm-description').textContent = description;
        $('#confirm-action').textContent = label;
        confirmCallback = callback;
        showDialog($('#confirm-dialog'), opener);
      }
      /**
       * Reset to a fresh sample document after confirmation.
       */
      function newFile() {
        ask(t('confirm.newTitle'), t('confirm.newDesc'), t('btn.newFile'), () => {
          mutate(() => { state = { version: 1, name: 'untitled.yaml', rootType: 'object', indent: 2, rows: [] }; selectedId = null; });
          $('#add-root').focus();
          toast(t('toast.newFile'), true);
        }, $('#new-button'));
      }
      /**
       * Copy the generated YAML to the clipboard.
       * Falls back to a manual-copy dialog when the Clipboard API is unavailable.
       */
      async function copyYAML() {
        if (errors.size) return reviewErrors();
        const text = yaml;
        try {
          if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
          await navigator.clipboard.writeText(text);
          toast(t('toast.copied'));
        } catch {
          $('#copy-area').value = text;
          showDialog($('#copy-dialog'), $('#copy-button'));
          $('#copy-area').focus();
          $('#copy-area').select();
        }
      }
      /**
       * Trigger a .yaml file download.
       * Side effect: creates and revokes an object URL; toasts on success.
       */
      function exportYAML() {
        if (errors.size) return reviewErrors();
        const url = URL.createObjectURL(new Blob([yaml], { type: 'application/yaml;charset=utf-8' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName();
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        toast(t('toast.exported', { name: fileName() }));
      }
      /**
       * Expand ancestors, re-render and focus the first invalid row.
       */
      function reviewErrors() {
        const id = errors.keys().next().value;
        const info = find(id);
        if (!info) return;
        let parent = info.parent;
        while (parent) { parent.collapsed = false; parent = find(parent.id)?.parent; }
        renderAll();
        const input = $(`[data-id="${id}"] [aria-invalid="true"]`);
        if (input) { input.focus(); input.scrollIntoView({ block: 'center', behavior: 'instant' }); }
        announce(errors.get(id).map(issue => issue.msg).join(' '));
      }

      // Dragging is a preview until release. Pointer cancel, Escape and outside drops never mutate the tree.
      /**
       * Clear all drag-over highlight styles and the drop indicator.
       */
      function clearDrop() {
        $$('.drop-inside').forEach(element => element.classList.remove('drop-inside'));
        $('#drop-indicator').hidden = true;
        $('#add-root').classList.remove('drop-root');
      }
      /**
       * Position the drag ghost and highlight the row/zone currently under the pointer.
       */
      function updateDragTarget() {
        if (!drag?.active) return;
        clearDrop();
        drag.target = null;
        const ghost = $('#drag-ghost');
        ghost.style.left = Math.max(8, Math.min(innerWidth - ghost.offsetWidth - 8, drag.x + 18)) + 'px';
        ghost.style.top = Math.max(8, Math.min(innerHeight - ghost.offsetHeight - 8, drag.y + 18)) + 'px';
        const hit = document.elementFromPoint(drag.x, drag.y);
        const scroll = $('#rows-scroll'), bounds = scroll.getBoundingClientRect();
        if (!hit || drag.x < bounds.left || drag.x > bounds.right || drag.y < bounds.top || drag.y > bounds.bottom) {
          ghost.querySelector('span').textContent = t('drag.dropHint');
          return;
        }
        const row = hit.closest('.tree-row');
        if (row) {
          const targetId = row.dataset.id;
          const rect = row.getBoundingClientRect();
          const fraction = (drag.y - rect.top) / rect.height;
          const zone = fraction < .25 ? 'before' : fraction > .75 ? 'after' : 'inside';
          if (canMove(drag.id, targetId, zone)) {
            drag.target = { id: targetId, zone };
            const target = find(targetId);
            const targetName = rowName(target.node);
            if (zone === 'inside') {
              row.classList.add('drop-inside');
              ghost.querySelector('span').textContent = extraForContainer(target.node) ? t('drag.nestKeeps', { name: targetName }) : t('drag.nest', { name: targetName });
            } else {
              let anchor = row;
              if (zone === 'after') {
                let next = row.nextElementSibling;
                while (next && Number(next.dataset.depth) > target.depth) { anchor = next; next = next.nextElementSibling; }
              }
              const anchorRect = anchor.getBoundingClientRect();
              const indicator = $('#drop-indicator');
              const left = rect.left + 30 + Math.min(target.depth, 6) * 13;
              indicator.style.left = left + 'px';
              indicator.style.width = Math.max(40, rect.right - left - 12) + 'px';
              indicator.style.top = Math.max(bounds.top, Math.min(bounds.bottom - 2, zone === 'before' ? rect.top : anchorRect.bottom)) + 'px';
              indicator.hidden = false;
              ghost.querySelector('span').textContent = t(zone === 'before' ? 'drag.moveBefore' : 'drag.moveAfter', { name: targetName });
            }
          } else ghost.querySelector('span').textContent = t('drag.invalidTarget');
        } else if (hit.closest('#add-root') || hit === scroll || hit === $('#rows')) {
          drag.target = { id: null, zone: 'root-end' };
          $('#add-root').classList.add('drop-root');
          ghost.querySelector('span').textContent = t('drag.toRoot');
        }
      }
      /**
       * Animation-frame hook that keeps the drag ghost glued to the pointer.
       * Also auto-scrolls the rows panel near its edges.
       */
      function dragTick(time) {
        if (!drag?.active) return;
        const dt = Math.min(32, time - (drag.time || time));
        drag.time = time;
        const panel = $('#rows-scroll');
        const rect = panel.getBoundingClientRect();
        if (drag.x >= rect.left && drag.x <= rect.right) {
          const edge = 48;
          if (drag.y > rect.top - 20 && drag.y < rect.top + edge) panel.scrollTop -= (rect.top + edge - drag.y) * dt * .018;
          else if (drag.y < rect.bottom + 20 && drag.y > rect.bottom - edge) panel.scrollTop += (drag.y - rect.bottom + edge) * dt * .018;
          if (drag.y < 36) window.scrollBy(0, -dt * .45);
          else if (drag.y > innerHeight - 36) window.scrollBy(0, dt * .45);
        }
        updateDragTarget();
        dragFrame = requestAnimationFrame(dragTick);
      }
      /**
       * Start a drag session from a row's grab handle.
       * @param {PointerEvent} event - pointerdown event
       * @param {Element} handle - .grab element
       */
      function beginDrag(event, handle) {
        if (event.button !== 0 || drag) return;
        closeMenu(false);
        const id = handle.closest('.tree-row').dataset.id;
        select(id);
        handle.focus({ preventScroll: true });
        drag = { id, handle, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, active: false, target: null };
        handle.setPointerCapture(event.pointerId);
        event.preventDefault();
      }
      /**
       * Track pointer position during a drag and update the drop target.
       * Begins the drag once the pointer moves past a 5px threshold.
       */
      function pointerMove(event) {
        if (!drag || event.pointerId !== drag.pointerId) return;
        drag.x = event.clientX; drag.y = event.clientY;
        if (!drag.active && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) > 5) {
          drag.active = true;
          document.body.classList.add('is-dragging');
          const source = find(drag.id).node;
          $$('#rows .tree-row').forEach(element => { if (contains(source, element.dataset.id)) element.classList.add('drag-source'); });
          $('#drag-ghost strong').textContent = rowName(source);
          $('#drag-ghost span').textContent = t(countRows(source) === 1 ? 'drag.rowsOne' : 'drag.rowsMany', { n: countRows(source) });
          $('#drag-ghost').hidden = false;
          dragFrame = requestAnimationFrame(dragTick);
          announce(t('announce.dragging'));
        }
        if (drag.active) { event.preventDefault(); updateDragTarget(); }
      }
      /**
       * Abort a drag without mutating the tree.
       */
      function cancelDrag() {
        if (!drag) return;
        const previous = drag;
        drag = null;
        cancelAnimationFrame(dragFrame);
        if (previous.handle.hasPointerCapture(previous.pointerId)) previous.handle.releasePointerCapture(previous.pointerId);
        document.body.classList.remove('is-dragging');
        $$('.drag-source').forEach(element => element.classList.remove('drag-source'));
        clearDrop();
        $('#drag-ghost').hidden = true;
      }
      /**
       * Finish a drag: commit the move if a valid target was hovered.
       * @param {PointerEvent} event - pointerup event
       */
      function pointerUp(event) {
        if (!drag || event.pointerId !== drag.pointerId) return;
        if (drag.active) { drag.x = event.clientX; drag.y = event.clientY; updateDragTarget(); }
        const { id, target, active } = drag;
        cancelDrag();
        if (active && target) moveRow(id, target.id, target.zone);
        else if (active) announce(t('announce.moveCanceled'));
      }

      // ---------- row events ----------
      $('#rows').addEventListener('input', event => {
        const field = event.target.dataset.field;
        if (!['key', 'value'].includes(field) || event.target.tagName === 'SELECT') return;
        const info = find(event.target.closest('.tree-row').dataset.id);
        if (!info) return;
        const value = event.target.value;
        mutate(() => { info.node[field] = value; }, { group: `${info.node.id}:${field}`, render: false });
        if (event.target.tagName === 'TEXTAREA') sizeTextarea(event.target);
      });
      $('#rows').addEventListener('change', event => {
        const field = event.target.dataset.field;
        const row = event.target.closest('.tree-row');
        if (!row) return;
        if (field === 'type') changeType(row.dataset.id, event.target.value);
        else if (field === 'value' && event.target.tagName === 'SELECT') {
          const value = event.target.value;
          mutate(() => { find(row.dataset.id).node.value = value; }, { render: false });
        }
      });
      $('#rows').addEventListener('focusin', event => {
        const row = event.target.closest('.tree-row');
        if (row) select(row.dataset.id);
      });
      $('#rows').addEventListener('focusout', () => { lastGroup = ''; });
      $('#rows').addEventListener('click', event => {
        const row = event.target.closest('.tree-row');
        if (!row) return;
        select(row.dataset.id);
        const button = event.target.closest('[data-action]');
        if (!button) return;
        const action = button.dataset.action;
        if (action === 'menu') openMenu(row.dataset.id, button);
        else if (action === 'child') addRow(row.dataset.id);
        else if (action === 'collapse') {
          const node = find(row.dataset.id).node;
          node.collapsed = !node.collapsed;
          save();
          renderRows();
          updateOutput();
          $(`[data-id="${node.id}"] .disclosure`)?.focus({ preventScroll: true });
        }
      });
      $('#rows').addEventListener('pointerdown', event => {
        const handle = event.target.closest('.grab');
        if (handle) beginDrag(event, handle);
      });
      $('#rows').addEventListener('keydown', event => {
        if (event.isComposing) return;
        const row = event.target.closest('.tree-row');
        if (!row) return;
        if (event.target.matches('.grab')) {
          const direction = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'outdent', ArrowRight: 'indent' }[event.key];
          if (direction) { event.preventDefault(); moveSelected(direction, row.dataset.id); }
          else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); deleteRow(row.dataset.id); }
          else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openMenu(row.dataset.id, event.target); }
        } else if (event.key === 'Enter' && event.target.dataset.field === 'key') {
          event.preventDefault();
          const value = row.querySelector('[data-field="value"]');
          if (value) value.focus(); else row.querySelector('[data-field="type"]').focus();
        }
      });
      $('#row-menu').addEventListener('click', event => {
        const action = event.target.closest('[data-menu-action]')?.dataset.menuAction;
        if (!action || !menuId) return;
        const id = menuId;
        closeMenu();
        if (action === 'child') addRow(id);
        else if (action === 'sibling') { const info = find(id); addRow(info.parent?.id || null, id); }
        else if (action === 'duplicate') duplicateRow(id);
        else if (action === 'delete') deleteRow(id);
        else moveSelected(action, id);
      });
      $('#row-menu').addEventListener('keydown', event => {
        const buttons = [...$('#row-menu').querySelectorAll('button:not(:disabled)')];
        const index = buttons.indexOf(document.activeElement);
        if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
          event.preventDefault();
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next].focus();
        } else if (event.key === 'Tab') closeMenu();
      });
      document.addEventListener('pointerdown', event => {
        if (menuId && !event.target.closest('#row-menu') && !event.target.closest('[data-action="menu"]')) closeMenu(false);
      });
      document.addEventListener('pointermove', pointerMove, { passive: false });
      document.addEventListener('pointerup', pointerUp);
      document.addEventListener('pointercancel', cancelDrag);
      document.addEventListener('lostpointercapture', event => { if (drag?.pointerId === event.pointerId) cancelDrag(); });
      window.addEventListener('blur', cancelDrag);
      window.addEventListener('resize', () => { closeMenu(false); $$('#rows textarea').forEach(sizeTextarea); });

      $$('[data-move]').forEach(button => button.addEventListener('click', () => moveSelected(button.dataset.move)));
      $('#add-button').addEventListener('click', () => addRow());
      $('#add-root').addEventListener('click', () => addRow());
      $('#undo-button').addEventListener('click', () => history('undo'));
      $('#redo-button').addEventListener('click', () => history('redo'));
      $('#toast-undo').addEventListener('click', () => { history('undo'); $('#toast').classList.remove('show'); });
      $('#help-button').addEventListener('click', () => showDialog($('#help-dialog'), $('#help-button')));
      $('#new-button').addEventListener('click', newFile);
      $('#copy-button').addEventListener('click', copyYAML);
      $('#export-button').addEventListener('click', exportYAML);
      $('#review-errors').addEventListener('click', reviewErrors);
      $('#filename').addEventListener('input', event => {
        const name = event.target.value;
        mutate(() => { state.name = name; }, { group: 'filename', render: false });
      });
      $('#filename').addEventListener('blur', () => {
        lastGroup = '';
        const name = fileName();
        if (name !== state.name) mutate(() => { state.name = name; }, { render: false });
        $('#filename').value = state.name;
      });
      $('#indent-select').addEventListener('change', event => {
        const indent = Number(event.target.value);
        mutate(() => { state.indent = indent; }, { render: false });
      });
      $('#root-select').addEventListener('change', event => {
        const type = event.target.value;
        mutate(() => { state.rootType = type; if (type === 'object') normalizeKeys(state.rows); });
        announce(t('announce.rootChanged', { type: t('type.' + type) }));
      });
      // ---------- header controls & dialogs ----------
      $('#confirm-action').addEventListener('click', () => {
        const action = confirmCallback;
        confirmCallback = null;
        $('#confirm-dialog').close('confirmed');
        action?.();
      });
      $$('dialog').forEach(dialog => {
        dialog.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => dialog.close()));
        dialog.addEventListener('click', event => {
          if (event.target !== dialog) return;
          const rect = dialog.getBoundingClientRect();
          if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
        });
        dialog.addEventListener('close', () => {
          if (dialog === $('#confirm-dialog')) confirmCallback = null;
          if (dialog.returnValue !== 'confirmed') restoreFocus(dialogFocus.get(dialog));
          dialog.returnValue = '';
        });
      });
      // ---------- keyboard shortcuts ----------
      document.addEventListener('keydown', event => {
        if (event.isComposing) return;
        if (event.key === 'Escape') {
          if (drag) { event.preventDefault(); cancelDrag(); announce(t('announce.moveCanceled')); }
          else if (menuId) { event.preventDefault(); closeMenu(); }
          return;
        }
        if ($('dialog[open]')) return;
        if ((event.metaKey || event.ctrlKey) && !event.altKey) {
          if (event.key.toLowerCase() === 'z') { event.preventDefault(); history(event.shiftKey ? 'redo' : 'undo'); }
          else if (event.key.toLowerCase() === 'y') { event.preventDefault(); history('redo'); }
          else if (event.key.toLowerCase() === 's') { event.preventDefault(); exportYAML(); }
        }
      });
      // ---------- autosave & lifecycle ----------
      window.addEventListener('beforeunload', event => {
        if (dirty && !saved) { event.preventDefault(); event.returnValue = ''; }
      });
      window.addEventListener('storage', event => {
        if ((event.key === STORAGE_KEY || event.key === null) && event.newValue !== lastStored) {
          storageLocked = true; saved = false;
          storageNotice(t('err.storageConflict'));
          updateSaved();
        }
      });
      $('#shortcut-modifier').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
      // ---------- startup ----------
      const handleHelp = document.createElement('span');
      handleHelp.id = 'handle-instructions';
      handleHelp.className = 'sr-only';
      handleHelp.textContent = t('help.handles');
      document.body.append(handleHelp);
      renderAll();

      /* ---------- Language selector ---------- */
      // Custom dropdown: the button face swaps to a short code on small screens
      // via CSS, while the menu always lists full names. Each language is a
      // separate HTML file, so picking one navigates to it.
      const langSelect = document.getElementById('langSelect');
      if (langSelect) {
        const langBtn = langSelect.querySelector('.lang-btn');
        const langMenu = langSelect.querySelector('.lang-menu');
        const langItems = [...langMenu.querySelectorAll('li')];
        const langFull = langBtn.querySelector('.lang-full');
        const langCode = langBtn.querySelector('.lang-code');
        const curFile = location.pathname.split('/').pop() || 'index.html';
        /**
         * Mark the current page's language item and sync the button label.
         */
        const markLang = () => {
          langItems.forEach(li => {
            const on = li.dataset.value === curFile;
            li.setAttribute('aria-selected', on ? 'true' : 'false');
            if (on) { langFull.textContent = li.dataset.full; langCode.textContent = li.dataset.code; }
          });
        };
        /**
         * Close the language menu and reset the button state.
         */
        const closeLang = () => { langMenu.hidden = true; langBtn.setAttribute('aria-expanded', 'false'); };
        markLang();
        langBtn.addEventListener('click', e => {
          e.stopPropagation();
          const open = langMenu.hidden;
          langMenu.hidden = !open;
          langBtn.setAttribute('aria-expanded', String(open));
        });
        langItems.forEach(li => li.addEventListener('click', () => { location.href = li.dataset.value; }));
        document.addEventListener('click', e => { if (!langSelect.contains(e.target)) closeLang(); });
        document.addEventListener('keydown', e => { if (e.key === 'Escape') closeLang(); });
      }

      /* ---------- Share ---------- */
      // navigator.share where available (mobile share sheet); otherwise copy
      // the URL and confirm with a toast.
      const shareBtn = document.getElementById('shareBtn');
      if (shareBtn) shareBtn.addEventListener('click', async () => {
        const data = { title: document.title, url: location.href };
        try {
          if (navigator.share) { await navigator.share(data); }
          else {
            await navigator.clipboard.writeText(location.href);
            toast(t('nav.copied'));
          }
        } catch (e) {}
      });
      // ---------- Footer share + contact dialog ----------
      const footShare = document.getElementById('footShare');
      if (footShare && shareBtn) footShare.addEventListener('click', () => shareBtn.click());

      const contactSheet = document.getElementById('contactSheet');
      const contactBtns = document.querySelectorAll('[data-contact-open]');
      const contactForm = document.getElementById('contactForm');
      const contactStatus = document.getElementById('contactStatus');
      const cfSend = document.getElementById('cfSend');

      /**
       * Hide the contact sheet.
       */
      function closeContact(){ if (contactSheet) contactSheet.hidden = true; }
      contactBtns.forEach(btn => btn.addEventListener('click', () => {
        if (!contactSheet) return;
        contactStatus.hidden = true; contactStatus.textContent = '';
        contactStatus.className = 'cStatus';
        contactSheet.hidden = false;
        const n = document.getElementById('cfName'); if (n) n.focus();
      }));
      document.querySelectorAll('[data-close-contact]').forEach(el => el.addEventListener('click', closeContact));
      document.addEventListener('keydown', e => { if (e.key === 'Escape' && contactSheet && !contactSheet.hidden) closeContact(); });

      if (contactForm) contactForm.addEventListener('submit', async ev => {
        ev.preventDefault();
        if (cfSend.disabled) return;
        /**
         * Show a success/error status line in the contact sheet.
         * @param {string} msg - status text
         * @param {boolean} ok - success styling
         */
        const status = (msg, ok) => {
          contactStatus.hidden = false;
          contactStatus.textContent = msg;
          contactStatus.className = 'cStatus ' + (ok ? 'ok' : 'err');
        };
        const name = document.getElementById('cfName').value.trim();
        const email = document.getElementById('cfEmail').value.trim();
        const message = document.getElementById('cfMessage').value.trim();
        if (!name) { status(t('contact.errName'), false); return; }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { status(t('contact.errEmail'), false); return; }
        if (message.length < 10) { status(t('contact.errMessage'), false); return; }
        cfSend.disabled = true;
        const sendLabel = cfSend.querySelector('span');
        const oldLabel = sendLabel ? sendLabel.textContent : '';
        if (sendLabel) sendLabel.textContent = t('contact.sending');
        try {
          const body = new URLSearchParams({
            name, email, message,
            // Honeypot: bots fill the hidden "website" field; humans never see it.
            website: document.querySelector('#contactForm [name="website"]').value || ''
          });
          const res = await fetch('https://jctansg.alwaysdata.net/contact/', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok && data.ok) {
            contactForm.reset();
            status(t('contact.success'), true);
            setTimeout(closeContact, 2200);
          } else {
            status(t('contact.error'), false);
          }
        } catch (e) {
          status(t('contact.error'), false);
        } finally {
          cfSend.disabled = false;
          if (sendLabel) sendLabel.textContent = oldLabel;
        }
      });

    })();