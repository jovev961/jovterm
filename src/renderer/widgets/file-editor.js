'use strict';
// File Viewer's editor: Monaco, the VS Code editor, used unmodified from npm through its public API.
// It loads with the AMD loader the first time a File Viewer shows a text file, never at startup, and one
// copy serves every viewer in the window. Each viewer owns one model per open text file (its text, undo
// history and unsaved edits) until that file is closed, and one editor widget only while it is visible.

const monacoBase = '../../node_modules/monaco-editor/min/vs';
let monacoLoad = null;
// Live editor hosts, so theme, font and editor settings reach every open viewer.
const fileEditorHosts = new Set();
const fileEditorPanes = new WeakMap();

// Turns a CSS color token into the #rrggbb or #rrggbbaa form Monaco's themes accept, with an optional
// two-digit hex alpha. Anything that is not a hex color (color-mix, var) is refused.
function editorColor(value, alpha = '') {
  const text = String(value || '').trim().toLowerCase();
  let match = /^#([0-9a-f]{3,4})$/.exec(text);
  const hex = match ? match[1].split('').map(digit => digit + digit).join('')
    : (match = /^#([0-9a-f]{6}|[0-9a-f]{8})$/.exec(text)) ? match[1] : '';
  if (!hex) return undefined;
  const base = hex.slice(0, 6);
  const own = hex.slice(6);
  const mix = /^[0-9a-f]{2}$/i.test(alpha) ? alpha.toLowerCase() : '';
  if (!mix) return '#' + base + own;
  // Two alphas multiply, so a translucent token stays translucent.
  const combined = own ? Math.round(parseInt(own, 16) * parseInt(mix, 16) / 255).toString(16).padStart(2, '0') : mix;
  return '#' + base + combined;
}

// The editor theme from JovTerm's tokens: `tokens(name)` reads one CSS custom property. `dark` picks
// Monaco's base theme for anything the tokens do not cover; `transparent` lets a background image show
// through the text area as it does through terminals.
function editorTheme(tokens, dark, transparent = false) {
  const read = name => tokens(name);
  const color = (name, alpha) => editorColor(read(name), alpha);
  const selection = String(read('selection-opacity') || '').trim();
  const rules = [
    ['comment', 'ansi-bright-black'], ['keyword', 'ansi-magenta'], ['storage', 'ansi-magenta'],
    ['string', 'ansi-green'], ['string.escape', 'ansi-cyan'], ['regexp', 'ansi-red'],
    ['number', 'ansi-cyan'], ['constant', 'ansi-cyan'], ['type', 'ansi-yellow'], ['type.identifier', 'ansi-yellow'],
    ['tag', 'ansi-blue'], ['attribute.name', 'ansi-yellow'], ['attribute.value', 'ansi-green'],
    ['metatag', 'ansi-magenta'], ['annotation', 'ansi-yellow'], ['key', 'ansi-blue'], ['string.key.json', 'ansi-blue'],
    ['string.value.json', 'ansi-green'], ['variable', 'fg'], ['identifier', 'fg'], ['delimiter', 'muted'],
    ['operator', 'muted'], ['invalid', 'danger'],
  ].map(([token, name]) => ({ token, foreground: color(name)?.slice(1, 7) })).filter(rule => rule.foreground);
  rules.push({ token: 'comment', fontStyle: 'italic' });
  const colors = {
    'editor.background': transparent ? color('bg', '00') ?? '#00000000' : color('bg'),
    'editor.foreground': color('fg'),
    'editorCursor.foreground': color('accent'),
    'editor.selectionBackground': color('accent', /^[0-9a-f]{2}$/i.test(selection) ? selection : '66'),
    'editor.inactiveSelectionBackground': color('accent', '30'),
    'editor.selectionHighlightBackground': color('accent', '24'),
    'editor.wordHighlightBackground': color('accent', '1c'),
    'editor.lineHighlightBackground': color('fg', '0a'),
    'editor.lineHighlightBorder': color('fg', '00'),
    'editor.findMatchBackground': color('ansi-yellow', '66'),
    'editor.findMatchHighlightBackground': color('ansi-yellow', '33'),
    'editor.findRangeHighlightBackground': color('accent', '14'),
    'editorLineNumber.foreground': color('muted', '99'),
    'editorLineNumber.activeForeground': color('fg'),
    'editorIndentGuide.background1': color('line', '80'),
    'editorIndentGuide.activeBackground1': color('muted', 'aa'),
    'editorWhitespace.foreground': color('muted', '55'),
    'editorBracketMatch.background': color('accent', '22'),
    'editorBracketMatch.border': color('accent', '99'),
    'editorGutter.background': transparent ? color('bg', '00') ?? '#00000000' : color('bg'),
    'editorError.foreground': color('danger'),
    'editorWarning.foreground': color('ansi-yellow'),
    'editorInfo.foreground': color('ansi-blue'),
    'editorLink.activeForeground': color('accent'),
    'textLink.foreground': color('accent'),
    'textLink.activeForeground': color('accent'),
    'editorWidget.background': color('surface'),
    'editorWidget.foreground': color('fg'),
    'editorWidget.border': color('line'),
    'editorHoverWidget.background': color('surface'),
    'editorHoverWidget.border': color('line'),
    'editorSuggestWidget.background': color('surface'),
    'editorSuggestWidget.border': color('line'),
    'editorSuggestWidget.foreground': color('fg'),
    'editorSuggestWidget.selectedBackground': color('accent', '33'),
    'editorSuggestWidget.highlightForeground': color('accent'),
    'quickInput.background': color('surface'),
    'quickInput.foreground': color('fg'),
    'input.background': color('panel'),
    'input.foreground': color('fg'),
    'input.border': color('line'),
    'inputOption.activeBorder': color('accent'),
    'inputOption.activeBackground': color('accent', '33'),
    'focusBorder': color('accent'),
    'list.hoverBackground': color('fg', '14'),
    'list.activeSelectionBackground': color('accent', '33'),
    'list.activeSelectionForeground': color('fg'),
    'list.focusBackground': color('accent', '26'),
    'list.highlightForeground': color('accent'),
    'menu.background': color('surface'),
    'menu.foreground': color('fg'),
    'menu.selectionBackground': color('accent', '33'),
    'menu.selectionForeground': color('fg'),
    'menu.separatorBackground': color('line'),
    'menu.border': color('line'),
    'scrollbarSlider.background': color('terminal-scroll'),
    'scrollbarSlider.hoverBackground': color('terminal-scroll-hover'),
    'scrollbarSlider.activeBackground': color('terminal-scroll-active'),
    'scrollbar.shadow': color('bg', '00'),
    'minimap.background': transparent ? color('bg', '00') : color('bg'),
    'editorOverviewRuler.border': color('bg', '00'),
    'widget.shadow': editorColor('#000000', dark ? '66' : '22'),
  };
  for (const key of Object.keys(colors)) if (!colors[key]) delete colors[key];
  return { base: dark ? 'vs-dark' : 'vs', inherit: true, rules, colors };
}

// Why a text file opens read-only, or '' when it can be edited. Shown in the status line and when typing.
function fileReadOnlyReason(file, follow = false) {
  if (!file || typeof file.text !== 'string') return '';
  if (follow) return 'Turn off Follow end of file to edit.';
  if (file.editable) return '';
  if (file.offset || file.truncated) return 'This shows part of a large file, so it is read only.';
  if (file.encoding === 'windows-1252') return 'This file is not valid UTF-8, so it is read only.';
  if (file.readOnly === 'system') return 'Files in /proc, /sys and /dev belong to the system, so they are read only.';
  return 'This file is read only.';
}

// Languages whose features come from a language service. Monaco registers a language's service once, the
// first time a file of that language opens, and cannot take it back. So with Code intelligence off these
// files get a plain twin language with the same highlighting and no service, and no worker starts; turning
// it on moves open files to the real language. JSON's service can be switched in place instead.
const serviceLanguages = ['typescript', 'javascript', 'css', 'scss', 'less', 'html'];
const plainLanguagePrefix = 'jov-plain-';

// The Monaco language for a file name: an exact file name first, then the longest matching extension.
function languageForName(name, languages) {
  const lower = String(name || '').toLowerCase();
  let best = 'plaintext';
  let length = 0;
  for (const language of languages) {
    if (language.id.startsWith(plainLanguagePrefix)) continue;
    if (language.filenames?.some(file => String(file).toLowerCase() === lower)) return language.id;
    for (const extension of language.extensions || []) {
      const suffix = String(extension).toLowerCase();
      if (suffix.length > length && lower.endsWith(suffix)) { best = language.id; length = suffix.length; }
    }
  }
  return best;
}

// The language a model gets: the real one with Code intelligence on, else the plain twin where there is one.
function editorLanguage(id, on) {
  return !on && serviceLanguages.includes(id) ? plainLanguagePrefix + id : id;
}

// Code intelligence settings. Off: no completion or hover popups and no JSON service; on: completion,
// hover and checks within the open file.
function editorIntelligenceConfig(on) {
  const json = {
    documentFormattingEdits: on, documentRangeFormattingEdits: on, completionItems: on, hovers: on,
    documentSymbols: on, tokens: true, colors: on, foldingRanges: on, diagnostics: on, selectionRanges: on,
  };
  // A lone file has no project around it, so imports it cannot resolve are not reported:
  // 2307 cannot find module, 2792 cannot find module (with a moduleResolution hint), 7016 no declaration file.
  const ignoredCodes = [2307, 2792, 7016];
  return {
    json, ignoredCodes,
    editor: {
      quickSuggestions: on, suggestOnTriggerCharacters: on, wordBasedSuggestions: on ? 'currentDocument' : 'off',
      parameterHints: { enabled: on }, hover: { enabled: on },
    },
  };
}

function loadMonaco() {
  if (window.monaco?.editor) return Promise.resolve(window.monaco);
  monacoLoad ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = monacoBase + '/loader.js';
    script.onload = () => {
      // Nothing else in the page uses AMD after startup (xterm's UMD scripts have already run), so the
      // loader's global define and require are safe here.
      const amd = window.require;
      amd.config({ paths: { vs: monacoBase } });
      amd(['vs/editor/editor.main'], () => {
        try {
          configureMonaco(window.monaco);
          resolve(window.monaco);
        } catch (error) { reject(error); }
      }, error => reject(new Error('The editor could not be loaded: ' + (error?.message || error))));
    };
    script.onerror = () => reject(new Error('The editor could not be loaded.'));
    document.head.append(script);
  });
  monacoLoad.catch(() => { monacoLoad = null; });
  return monacoLoad;
}

function languageApi(monaco) {
  return {
    typescript: monaco.typescript || monaco.languages.typescript,
    json: monaco.json || monaco.languages.json,
    css: monaco.css || monaco.languages.css,
    html: monaco.html || monaco.languages.html,
  };
}

function configureMonaco(monaco) {
  const { typescript, json } = languageApi(monaco);
  if (typescript) {
    const options = {
      target: typescript.ScriptTarget.ESNext, module: typescript.ModuleKind.ESNext,
      moduleResolution: typescript.ModuleResolutionKind.NodeJs, allowJs: true, checkJs: false,
      allowNonTsExtensions: true, jsx: typescript.JsxEmit.Preserve, esModuleInterop: true, noEmit: true,
    };
    const ignored = editorIntelligenceConfig(true).ignoredCodes;
    typescript.typescriptDefaults.setCompilerOptions(options);
    typescript.javascriptDefaults.setCompilerOptions(options);
    typescript.typescriptDefaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false, diagnosticCodesToIgnore: ignored });
    // A JavaScript file gets syntax errors only: without its project, type checks would mostly be noise.
    typescript.javascriptDefaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false, diagnosticCodesToIgnore: ignored });
  }
  // No schema is ever fetched: the page may not reach the network, and a file's $schema stays a string.
  json?.jsonDefaults.setDiagnosticsOptions({ validate: true, allowComments: true, comments: 'ignore', trailingCommas: 'warning', schemas: [], enableSchemaRequest: false });
  // The plain twins reuse the real language's highlighting and brackets (Monaco's own lazy loader).
  const points = new Map(monaco.languages.getLanguages().map(point => [point.id, point]));
  for (const id of serviceLanguages) {
    const point = points.get(id);
    const plain = plainLanguagePrefix + id;
    monaco.languages.register({ id: plain, aliases: [point?.aliases?.[0] || id] });
    if (typeof point?.loader !== 'function') continue;
    let loading;
    const load = () => (loading ||= point.loader());
    monaco.languages.registerTokensProviderFactory(plain, { create: async () => (await load()).language });
    monaco.languages.onLanguageEncountered(plain, async () => {
      const definition = await load();
      if (definition?.conf) monaco.languages.setLanguageConfiguration(plain, definition.conf);
    });
  }
  applyEditorIntelligence(monaco);
  applyEditorTheme(monaco);
}

function applyEditorIntelligence(monaco = window.monaco) {
  if (!monaco?.editor) return;
  const on = Boolean(settings.editorIntelligence);
  const { typescript, json, css, html } = languageApi(monaco);
  json?.jsonDefaults.setModeConfiguration(editorIntelligenceConfig(on).json);
  for (const host of fileEditorHosts) host.configure({});
  if (on) return;
  // Clear the checks already shown, and stop language workers: a settings change makes each stop its worker,
  // and no file of theirs remains to start it again.
  for (const marker of monaco.editor.getModelMarkers({})) {
    const model = monaco.editor.getModel(marker.resource);
    if (model) monaco.editor.setModelMarkers(model, marker.owner, []);
  }
  // Models Monaco made for itself (TypeScript's lib.*.d.ts for hovers and definitions) would start the
  // workers again; they are made anew when needed.
  for (const model of monaco.editor.getModels()) {
    if (model.uri.scheme !== 'jov' && serviceLanguages.includes(model.getLanguageId()) && !model.isAttachedToEditor()) model.dispose();
  }
  for (const defaults of [typescript?.typescriptDefaults, typescript?.javascriptDefaults]) defaults?.setDiagnosticsOptions(defaults.getDiagnosticsOptions());
  for (const defaults of [css?.cssDefaults, css?.scssDefaults, css?.lessDefaults, html?.htmlDefaults]) defaults?.setOptions?.(defaults.options);
}

function applyEditorTheme(monaco = window.monaco) {
  if (!monaco?.editor) return;
  const styles = getComputedStyle(document.documentElement);
  const dark = settings.theme !== 'light';
  const transparent = document.documentElement.hasAttribute('data-backdrop');
  monaco.editor.defineTheme('jov', editorTheme(name => styles.getPropertyValue('--' + name), dark, transparent));
  monaco.editor.setTheme('jov');
}

// Called from applySettings: theme, accent, font and editor settings reach open editors.
function refreshFileEditors() {
  if (!window.monaco?.editor) return;
  applyEditorTheme();
  applyEditorIntelligence();
}

function editorFontOptions() {
  const terminal = terminalOptions();
  return {
    fontFamily: terminal.fontFamily, fontSize: terminal.fontSize,
    fontLigatures: /Cascadia Code|Fira Code|JetBrains Mono/i.test(settings.fontFamily),
  };
}

// One host per File Viewer, with a document for each of its open text files. `use(id)` picks the document the
// other calls act on. Needs Monaco loaded (`loadMonaco`). `onChange` runs after each edit, `onView` after
// scrolling or layout changes.
function createFileEditorHost({ pane, onChange, onView }) {
  const monaco = window.monaco;
  const documents = new Map();
  let current = null;
  let editor = null;
  let container = null;
  let disposed = false;
  let options = { readOnly: false, readOnlyMessage: '', wrap: false, lineNumbers: true };
  const listeners = [];
  let sequence = 0;

  function editorOptions() {
    const config = editorIntelligenceConfig(Boolean(settings.editorIntelligence));
    return {
      ...editorFontOptions(),
      ...config.editor,
      readOnly: options.readOnly,
      readOnlyMessage: { value: options.readOnlyMessage || 'This file is read only.' },
      wordWrap: options.wrap ? 'on' : 'off',
      lineNumbers: options.lineNumbers ? 'on' : 'off',
      minimap: { enabled: Boolean(settings.editorMinimap) },
    };
  }

  function modelLanguage(name) {
    return editorLanguage(languageForName(name, monaco.languages.getLanguages()), Boolean(settings.editorIntelligence));
  }

  function release(entry) {
    entry.listener?.dispose();
    entry.model?.dispose();
    entry.model = entry.listener = null;
  }

  const host = {
    get model() { return current?.model ?? null; },
    get mounted() { return Boolean(editor); },
    // The Monaco editor while mounted, for verification harnesses.
    get editor() { return editor; },
    // Shows another document, with its own scroll position, cursor and undo history. A new id has no text
    // until `setDocument`.
    use(id) {
      if (disposed || current?.id === id) return;
      if (editor && current?.model) current.view = editor.saveViewState();
      current = documents.get(id);
      if (!current) documents.set(id, current = { id, model: null, view: null, savedVersion: 0, listener: null });
      if (!editor || !current.model) return;
      editor.setModel(current.model);
      if (current.view) editor.restoreViewState(current.view);
    },
    // Closes a document: its text, undo history and unsaved edits go.
    drop(id) {
      const entry = documents.get(id);
      if (!entry) return;
      documents.delete(id);
      if (current === entry) {
        editor?.setModel(null);
        current = null;
      }
      release(entry);
    },
    // Replaces the document and its undo history. A different name makes a new model so the language
    // follows the extension. `keepView` keeps the scroll position and cursor (a reload of the same file).
    setDocument(text, name, keepView = false) {
      if (disposed || !current) return;
      const { model } = current;
      const same = model && model.uri.path.endsWith('/' + name);
      const keep = keepView && same && editor ? editor.saveViewState() : null;
      if (same) {
        if (model.getValue(monaco.editor.EndOfLinePreference.LF) !== text) model.setValue(text);
        if (!keepView) current.view = null;
      } else {
        const uri = monaco.Uri.from({ scheme: 'jov', authority: pane.dataset.id.toLowerCase(), path: '/' + (++sequence) + '/' + name });
        const next = monaco.editor.createModel(text, modelLanguage(name), uri);
        next.setEOL(monaco.editor.EndOfLineSequence.LF);
        editor?.setModel(next);
        release(current);
        current.model = next;
        current.listener = next.onDidChangeContent(() => onChange?.());
        current.view = null;
      }
      if (keep) editor.restoreViewState(keep);
      current.savedVersion = current.model.getAlternativeVersionId();
    },
    mount(element) {
      if (disposed || !current?.model) return;
      if (editor && container === element) return;
      host.unmount();
      container = element;
      editor = monaco.editor.create(element, {
        model: current.model, theme: 'jov', automaticLayout: false, fixedOverflowWidgets: true, scrollBeyondLastLine: false,
        renderLineHighlight: 'line', smoothScrolling: false, links: false, contextmenu: true,
        mouseWheelZoom: false, padding: { top: 4, bottom: 4 }, tabSize: 4, detectIndentation: true,
        stickyScroll: { enabled: false }, ariaLabel: 'File contents', ...editorOptions(),
      });
      listeners.push(editor.onDidScrollChange(() => onView?.()), editor.onDidLayoutChange(() => onView?.()),
        editor.onDidChangeHiddenAreas(() => onView?.()));
      if (current.view) editor.restoreViewState(current.view);
    },
    // Keeps the models, their undo history and unsaved edits; drops the widget.
    unmount() {
      if (!editor) return;
      if (current?.model) current.view = editor.saveViewState();
      for (const listener of listeners.splice(0)) listener.dispose();
      editor.dispose();
      editor = null;
      container = null;
    },
    // Applies viewer options, and the editor settings and language that follow Code intelligence.
    configure(next) {
      options = { ...options, ...next };
      for (const { model } of documents.values()) {
        if (!model) continue;
        const language = modelLanguage(model.uri.path.slice(model.uri.path.lastIndexOf('/') + 1));
        if (model.getLanguageId() !== language) monaco.editor.setModelLanguage(model, language);
      }
      editor?.updateOptions(editorOptions());
    },
    value() { return host.model ? host.model.getValue(monaco.editor.EndOfLinePreference.LF) : ''; },
    length() { return host.model ? host.model.getValueLength() : 0; },
    version() { return host.model ? host.model.getAlternativeVersionId() : 0; },
    // Both take a document's id, for a save that ends after another file was selected.
    isDirty(id = current?.id) {
      const entry = documents.get(id);
      return Boolean(entry?.model) && entry.model.getAlternativeVersionId() !== entry.savedVersion;
    },
    markSaved(version = host.version(), id = current?.id) {
      const entry = documents.get(id);
      if (entry) entry.savedVersion = version;
    },
    // Replaces all text as one undoable edit (Format).
    replaceText(text) {
      const { model } = host;
      if (!model) return;
      model.pushStackElement();
      model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
      model.pushStackElement();
    },
    // Selects a line and scrolls it into the middle, as a file path from a terminal asks. False when the
    // line is past the end; the caller reports the line count.
    reveal(line) {
      const { model } = host;
      if (!model || line > model.getLineCount()) return false;
      if (editor) {
        editor.setSelection(new monaco.Selection(line, 1, line, model.getLineMaxColumn(line)));
        editor.revealLineInCenterIfOutsideViewport(line);
        editor.focus();
      }
      return true;
    },
    lineCount() { return host.model ? host.model.getLineCount() : 0; },
    revealEnd() {
      if (!editor || !host.model) return;
      editor.revealLine(host.model.getLineCount());
    },
    find(replace = false) {
      if (!editor) return;
      editor.focus();
      editor.getAction(replace ? 'editor.action.startFindReplaceAction' : 'actions.find')?.run();
    },
    selectionText() { return editor && host.model ? host.model.getValueInRange(editor.getSelection()) : ''; },
    focus() { editor?.focus(); },
    hasFocus() { return Boolean(editor?.hasTextFocus() || editor?.hasWidgetFocus()); },
    layout() { if (editor && container?.offsetWidth) editor.layout(); },
    lineHeight() { return editor ? editor.getOption(monaco.editor.EditorOption.lineHeight) : 20; },
    // Visible lines with their top offset in the editor, for the Annotate column. Folded lines are skipped.
    visibleLines() {
      if (!editor) return [];
      const scroll = editor.getScrollTop();
      const rows = [];
      for (const range of editor.getVisibleRanges()) {
        for (let line = range.startLineNumber; line <= range.endLineNumber; line++) {
          rows.push({ line, top: editor.getTopForLineNumber(line) - scroll });
        }
      }
      return rows;
    },
    dispose() {
      if (disposed) return;
      host.unmount();
      disposed = true;
      for (const entry of documents.values()) release(entry);
      documents.clear();
      current = null;
      fileEditorHosts.delete(host);
    },
  };
  fileEditorHosts.add(host);
  fileEditorPanes.set(pane, host);
  return host;
}

// The editor host of a File Viewer pane, for verification harnesses.
function fileEditorFor(pane) {
  const host = fileEditorPanes.get(pane);
  return host && fileEditorHosts.has(host) ? host : undefined;
}

if (typeof module !== 'undefined') module.exports = { editorColor, editorTheme, fileReadOnlyReason, editorIntelligenceConfig, languageForName, editorLanguage };
