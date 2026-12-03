'use strict';

const widgetRegistry = new Map();
const workspaceVersion = 1;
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

function normalizeWorkspace(entry) {
  if (entry?.version !== undefined && entry.version !== workspaceVersion) throw new Error('Unsupported workspace version.');
  if (!Array.isArray(entry?.layout) || !entry.layout.length || entry.layout.length > 64) throw new Error('Invalid workspace tabs.');
  let nodes = 0;
  const ids = new Set();
  function read(node, depth) {
    if (!node || typeof node !== 'object' || depth > 16 || ++nodes > 511) throw new Error('Invalid workspace layout.');
    if (node.first || node.second) {
      if (!['vertical', 'horizontal'].includes(node.orientation) || !Number.isFinite(node.ratio)) throw new Error('Invalid workspace split.');
      return { orientation: node.orientation, ratio: Math.max(15, Math.min(85, node.ratio)),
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
          const message = document.createElement('div');
          message.className = 'widget-content';
          message.textContent = error.message;
          message.setAttribute('role', 'status');
          message.tabIndex = 0;
          pane.append(message);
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
      else pane.querySelector('.widget-content')?.focus();
    },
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

// A service instance exists only while consumers hold leases. Scope is explicit.
function leaseService(start) {
  const resources = new Map();
  return key => {
    let entry = resources.get(key);
    if (!entry) {
      entry = { resource: start(key), count: 0 };
      resources.set(key, entry);
    }
    entry.count++;
    let released = false;
    return {
      value: entry.resource.value,
      release() {
        if (released) return;
        released = true;
        if (--entry.count) return;
        resources.delete(key);
        entry.resource.dispose?.();
      },
    };
  };
}
