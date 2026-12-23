'use strict';

const widgetRegistry = new Map();
const workspaceVersion = 2;
const workspaceWidgets = new Map();

function registerWidget(type, definition) {
  if (widgetRegistry.has(type)) throw new Error('Duplicate widget type ' + type);
  widgetRegistry.set(type, { version: 1, ...definition });
}

function executionContext(kind, reference) {
  if (kind === 'local') return { kind };
  if (['ssh', 'container'].includes(kind) && typeof reference === 'string' && reference.length <= 255 && reference) {
    return { kind, reference };
  }
  return null;
}

function widgetRecord(type, config, context, id = crypto.randomUUID()) {
  return { id, type, version: widgetRegistry.get(type).version, config, context };
}

// A tab's own background image or video: a copy in the app's background folder, or 'none' to hide the
// default one. Anything else reads as no override, so older and newer layouts open either way.
const backgroundMediaPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpe?g|gif|webp|avif|bmp|mp4|m4v|webm)$/;
function backgroundMediaId(value, allowNone = true) {
  return typeof value === 'string' && (backgroundMediaPattern.test(value) || (allowNone && value === 'none')) ? value : undefined;
}

function normalizeWorkspace(entry) {
  if (entry?.version !== undefined && ![1, workspaceVersion].includes(entry.version)) throw new Error('Unsupported workspace version.');
  if (!Array.isArray(entry?.layout) || !entry.layout.length || entry.layout.length > 64) throw new Error('Invalid workspace tabs.');
  let nodes = 0;
  const ids = new Set();
  function read(node, depth) {
    if (!node || typeof node !== 'object' || depth > 16 || ++nodes > 511) throw new Error('Invalid workspace layout.');
    if (node.first || node.second) {
      if (!['vertical', 'horizontal'].includes(node.orientation) || !Number.isFinite(node.ratio)) throw new Error('Invalid workspace split.');
      return { orientation: node.orientation, ratio: Math.max(10, Math.min(90, node.ratio)),
        first: read(node.first, depth + 1), second: read(node.second, depth + 1) };
    }
    if (!node.type && entry.version === undefined) {
      const config = widgetRegistry.get('terminal').validate(node);
      return widgetRecord('terminal', config, terminalContext(config));
    }
    if (typeof node.type !== 'string' || node.type.length > 80 || !Number.isSafeInteger(node.version) ||
        typeof node.id !== 'string' || !/^[\w-]{1,80}$/.test(node.id) || ids.has(node.id)) throw new Error('Invalid widget record.');
    ids.add(node.id);
    const definition = widgetRegistry.get(node.type);
    if (!definition || definition.version !== node.version) return node;
    const context = executionContext(node.context?.kind, node.context?.reference);
    return { ...node, config: definition.validate(node.config), context };
  }
  return entry.layout.map(tab => ({
    title: typeof tab?.title === 'string' ? tab.title.slice(0, 80) : undefined,
    root: read(tab?.root, 0), current: tab?.current, maximized: tab?.maximized,
    renamed: typeof tab?.renamed === 'boolean' ? tab.renamed : undefined,
    background: typeof tab?.background === 'string' ? tab.background : undefined,
    media: backgroundMediaId(tab?.media),
  }));
}

function mountWidget(pane, record, environment) {
  const definition = widgetRegistry.get(record.type);
  const controller = new AbortController();
  let adapter;
  let failed = false;
  let visible = false;
  let active = false;
  const instance = {
    record,
    update(show, focus, prepare) {
      if (controller.signal.aborted) return;
      if ((show || prepare) && !adapter && !failed) {
        try {
          const expected = definition?.contextFor?.(record.config);
          const context = record.context;
          if (definition?.version !== record.version || !definition.contexts.includes(context?.kind) ||
              (definition.contextFor && (expected?.kind !== context.kind || expected.reference !== context.reference))) {
            throw new Error('This widget or execution context is unavailable.');
          }
          adapter = definition.create({ ...environment, pane, record, signal: controller.signal });
          adapter.initialize?.();
        } catch (error) {
          adapter?.dispose?.();
          adapter = undefined;
          failed = true;
          const state = widgetState();
          state.show({
            symbol: 'warning', tone: 'error', title: 'This block could not open', detail: errorText(error),
            actions: [button('Close Block', () => closePane(environment.tab, pane))],
          });
          pane.append(state.element);
        }
      }
      if (active && !focus) adapter?.deactivate?.();
      if (visible !== show) {
        if (show) adapter?.resume?.();
        else adapter?.suspend?.();
      }
      if (!active && focus) adapter?.activate?.();
      visible = show;
      active = focus;
    },
    focus() {
      if (adapter?.focus) adapter.focus();
      else (pane.querySelector('.widget-state button') || pane.querySelector('.widget-state'))?.focus();
    },
    // File Viewer: open a file as one of its tabs. False when the block has no working viewer.
    openFile(file, position) { adapter?.openFile?.(file, position); return Boolean(adapter?.openFile); },
    hasSettings() { return adapter?.hasSettings?.() ?? Boolean(adapter?.settings); },
    settings() { adapter?.settings?.(); },
    serialize() {
      return adapter?.serialize ? { ...record, config: adapter.serialize() } : record;
    },
    dispose() {
      if (controller.signal.aborted) return;
      instance.update(false, false);
      controller.abort();
      workspaceWidgets.delete(pane);
      adapter?.dispose?.();
      releaseHeader(pane);
    },
  };
  workspaceWidgets.set(pane, instance);
  return instance;
}

function syncWidgets(tab, prepare = false) {
  for (const pane of tab.page.querySelectorAll('.pane')) {
    const visible = tab === active && !document.hidden && (!tab.maximized || pane === tab.maximized);
    workspaceWidgets.get(pane)?.update(visible, visible && pane === tab.current, prepare && (!tab.maximized || pane === tab.maximized));
  }
}
