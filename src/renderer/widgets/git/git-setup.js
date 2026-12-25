'use strict';

// Repository setup for the Git block: Manage Remotes and Clone. Both sit in the block's form slot under
// the header and are built from gitForm (git-branches.js). The service checks every value again.

// The last folder a clone went into this session; the picker granted it.
let gitCloneParent = '';

// The folder `git clone` would create for a URL; matches cloneName in src/main/git.js.
function gitCloneName(url) {
  const last = String(url).replace(/[\\/]+$/, '').split(/[\\/:]/).pop() || '';
  const name = last.replace(/\.git$/i, '').replace(/[\x00-\x1f<>:"/\\|?*]/g, '').replace(/[. ]+$/, '');
  return name && name !== '.' && name !== '..' ? name : 'repository';
}

// What the forms say about a URL before the service decides.
function gitRemoteUrlProblem(value) {
  if (!value) return '';
  if (/^[a-z][a-z0-9+.-]*::/i.test(value)) return 'Remote helper URLs such as ext:: are not supported.';
  if (value.startsWith('-') || /[\x00-\x1f\x7f]/.test(value) || value.length > 2048) return 'Enter a repository URL or a local path.';
  return '';
}

function gitFolderNameProblem(value) {
  if (!value) return 'Enter a folder name.';
  if (/[\x00-\x1f<>:"/\\|?*]/.test(value) || /^\.\.?$/.test(value) || /[. ]$/.test(value)) return 'Folder names cannot contain < > : " / \\ | ? * or end with a dot or space.';
  return '';
}

function gitTextField(label, name, value = '', placeholder = '') {
  const input = uiElement('input', 'mono');
  input.name = name;
  input.value = value;
  input.placeholder = placeholder;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.setAttribute('aria-label', label);
  const field = uiElement('label', 'git-branches-field');
  field.append(uiElement('span', '', label), input);
  return { field, input };
}

// Manage Remotes: the remotes with their URLs, Add, Edit (rename and URL) and Remove. URLs that hold
// credentials are shown masked and are never put back in a field; leaving the URL empty keeps it.
// host: {id, api, root(), run(action), attempt(action), status(text, tone), close(focus)}.
function gitRemotesPanel(host) {
  const { api } = host;
  const element = uiElement('div', 'git-remotes');
  let remotes = [];
  let ticket = 0;

  async function load(focusName) {
    const request = ++ticket;
    element.replaceChildren(uiElement('p', 'git-branches-note', 'Reading remotes…'));
    try {
      remotes = await api.gitRemotes(host.root());
    } catch (error) {
      if (request !== ticket) return;
      element.replaceChildren(uiElement('p', 'git-branches-note error', errorText(error)), uiActions(Object.assign(button('Close', () => host.close(true)), { className: 'quiet' })));
      return;
    }
    if (request === ticket) showList(focusName);
  }

  function showList(focusName) {
    const heading = uiElement('div', 'git-branches-title');
    heading.append(uiElement('strong', '', 'Remotes'), uiElement('small', '', 'Where Fetch, Update and Push go. Removing a remote changes nothing on the server.'));
    const list = uiElement('ul', 'git-remote-list');
    list.setAttribute('aria-label', 'Remotes');
    for (const remote of remotes) {
      const item = uiElement('li', 'git-remote');
      const text = uiElement('div', 'git-remote-text');
      text.append(uiElement('strong', 'git-remote-name', remote.name));
      const url = uiElement('span', 'git-remote-url mono', remote.url);
      url.title = remote.credentials ? remote.url + ' (credentials hidden)' : remote.url;
      text.append(url);
      if (remote.push) text.append(uiElement('small', 'git-remote-url mono', 'push ' + remote.push));
      const edit = iconButton('edit', 'Edit ' + remote.name, () => showForm(remote));
      edit.dataset.remote = remote.name;
      item.append(text, edit, iconButton('close', 'Remove ' + remote.name + '…', () => remove(remote.name)));
      list.append(item);
    }
    const add = Object.assign(button('Add Remote…', () => showForm()), { className: 'primary' });
    const nodes = [heading];
    if (remotes.length) nodes.push(list);
    else nodes.push(uiElement('p', 'git-branches-note', 'No remotes yet. Add one to fetch from and push to.'));
    element.replaceChildren(...nodes, uiActions(add, Object.assign(button('Close', () => host.close(true)), { className: 'quiet' })));
    (focusName && element.querySelector('[data-remote="' + CSS.escape(focusName) + '"]') || add).focus();
  }

  function showForm(remote) {
    const names = new Set(remotes.map(item => item.name));
    const hidden = remote?.credentials;
    const url = gitTextField('URL', 'remote-url', hidden ? '' : remote?.url || '', hidden ? 'Leave empty to keep the current URL' : 'https://github.com/owner/project.git');
    if (hidden) url.field.append(uiElement('small', '', 'The current URL holds credentials, so it is not shown. Type a new one to replace it.'));
    const form = gitForm({
      id: host.id + '-remote', title: remote ? 'Edit Remote' : 'Add Remote', detail: remote ? remote.name : 'A name for the remote, then its URL or a local path.',
      label: 'Name', value: remote?.name || (remotes.length ? '' : 'origin'), placeholder: 'origin', submit: remote ? 'Save' : 'Add', extra: [url.field],
      check: value => {
        if (!value) return '';
        if (!gitBranchNameValid(value) || value.length > 100) return 'Remote names cannot contain spaces, ~ ^ : ? * [ \\ or "..", start with "-" or end with "/" or ".".';
        if (value !== remote?.name && names.has(value)) return 'A remote named ' + value + ' already exists.';
        return '';
      },
      action: async name => {
        const value = url.input.value.trim();
        const problem = gitRemoteUrlProblem(value) || (!value && !hidden ? 'Enter the remote URL or a local path.' : '');
        if (problem) throw new Error(problem);
        const request = remote
          ? { name: remote.name, ...(name !== remote.name ? { rename: name } : {}), ...(value && value !== remote.url ? { url: value } : {}) }
          : { name, url: value };
        if (remote && !request.rename && !request.url) return true;
        const done = await host.attempt(() => (remote ? api.gitRemoteEdit(host.root(), request) : api.gitRemoteAdd(host.root(), request)));
        if (!done) return false;
        host.status(remote ? 'Saved the remote ' + done.name + '.' : 'Added the remote ' + done.name + '.');
        await load(done.name);
        return false;
      },
      onCancel: () => showList(remote?.name), onDone: () => showList(remote?.name),
    });
    url.input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); form.element.requestSubmit(); } });
    element.replaceChildren(form.element);
    form.focus();
  }

  async function remove(name) {
    const done = await host.run(() => api.gitRemoteRemove(host.root(), name));
    if (!done) return;
    host.status('Removed the remote ' + name + '.');
    await load();
  }

  return { element, load, cancel: () => { ticket++; } };
}

// Clone: a URL, the folder to clone into (a native picker) and the new folder's name, filled from the
// URL until typed in. `clone(url, parent, name)` starts the clone; the form then closes.
function gitCloneForm({ id, api, clone, onCancel, onDone }) {
  let named = false;
  const parentText = uiElement('span', 'git-clone-parent mono', gitCloneParent || 'No folder chosen');
  parentText.title = gitCloneParent;
  const browse = button('Choose…', async () => {
    try {
      const chosen = await api.gitCloneFolder();
      if (!chosen) return;
      gitCloneParent = chosen.path;
      parentText.textContent = parentText.title = chosen.path;
      form.validate();
    } catch (error) {
      parentText.textContent = errorText(error);
    }
  });
  const parentField = uiElement('div', 'git-branches-field git-clone-folder');
  const parentRow = uiElement('div', 'git-clone-row');
  parentRow.append(parentText, browse);
  parentField.append(uiElement('span', '', 'Clone into'), parentRow);
  const folder = gitTextField('Folder name', 'clone-name', '', 'project');
  folder.input.addEventListener('input', () => { named = Boolean(folder.input.value); form.validate(); });
  const form = gitForm({
    id, title: 'Clone Repository', detail: 'Copies a repository into a new folder and opens it. Hooks and submodules are not run.',
    label: 'Repository URL', placeholder: 'https://github.com/owner/project.git', submit: 'Clone', extra: [parentField, folder.field],
    check: value => gitRemoteUrlProblem(value),
    hint: value => {
      if (!named) folder.input.value = value ? gitCloneName(value) : '';
      if (!value) return '';
      return gitCloneParent ? 'Clones into ' + gitCloneParent.replace(/[\\/]$/, '') + pathSeparator + (folder.input.value.trim() || '…') + '.' : 'Choose the folder to clone into.';
    },
    action: async url => {
      if (!gitCloneParent) throw new Error('Choose the folder to clone into.');
      const name = folder.input.value.trim();
      const problem = gitFolderNameProblem(name);
      if (problem) throw new Error(problem);
      return clone(url, gitCloneParent, name);
    },
    onCancel, onDone,
  });
  folder.input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); form.element.requestSubmit(); } });
  return form;
}

if (typeof module !== 'undefined') module.exports = { gitCloneName, gitRemoteUrlProblem, gitFolderNameProblem };
