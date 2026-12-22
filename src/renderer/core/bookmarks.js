'use strict';

// Bookmarks: named web addresses, such as a dev server on localhost:4200 or a project's dev and prod hosts. A
// bookmark stands alone or belongs to a project, like saved commands and snippets. Only http and https addresses
// are kept (browserAddress, browser-widget.js): a bare host gets https, or http on this PC and private networks.
// A bookmark opens in a Browser block when those are on, else in the default browser. Dockly lists them and may
// open one on this PC (dockly.js).
const bookmarkLimit = 2048;

function bookmarkUrl(value) {
  const url = typeof value === 'string' ? browserAddress(value) : null;
  return url && url.length <= bookmarkLimit ? url : '';
}

function bookmarkEntry(value) {
  const entry = { ...value, id: savedId(value?.id), name: plainLine(value?.name, 48), url: bookmarkUrl(value?.url), project: savedId(value?.project) };
  return entry.id && entry.name && entry.url ? entry : null;
}

// `where`: 'block' (a Browser block beside the focused block) or 'browser' (the default browser). A bookmark of
// a project opens in that project's workspace when it is open.
function openBookmark(entry, where) {
  const project = projects.find(item => item.id === entry.project);
  const live = project && spaces.find(item => item.project === project.id);
  const inBlock = (where || (settings.browserBlock ? 'block' : 'browser')) === 'block' && settings.browserBlock;
  if (inBlock) {
    if (live) enterSpace(live);
    addWidget(active, widgetRecord('browser', browserConfig({ url: entry.url }), executionContext('local')));
  } else {
    window.jov.openLink(entry.url).catch(report);
  }
}

function bookmarkRows(entries, prefix = '') {
  return entries.map(entry => [prefix + entry.name, 'link', '', () => openBookmark(entry), entry.url]);
}

let openBookmarks;
function initBookmarks() {
  openBookmarks = bindLibrary({
    prefix: 'bookmark', key: 'bookmarks', values: bookmarks, placeholder: 'New bookmark', detail: entry => entry.url,
    show(entry) {
      $('bookmark-url').value = entry?.url || '';
      fillProjects($('bookmark-project'), entry?.project ?? currentProject()?.id);
    },
    read(base) {
      const entry = bookmarkEntry({ ...base, url: $('bookmark-url').value.trim(), project: $('bookmark-project').value });
      if (!entry) invalidField($('bookmark-url'), 'Enter a web address, such as localhost:4200 or https://10.0.0.5.');
      return entry;
    },
    changed() { renderLibrarySettings(); },
  });
  $('bookmark-open').onclick = () => {
    const entry = bookmarkEntry({ id: 'preview', name: 'preview', url: $('bookmark-url').value.trim() });
    if (entry) window.jov.openLink(entry.url).catch(report);
    else invalidField($('bookmark-url'), 'Enter a web address, such as localhost:4200 or https://10.0.0.5.');
  };
}
