'use strict';

// Push Commits: before a push, a sheet shows where each branch goes and the commits the remote does not
// have, with the files the selected commit changes. `targets` lists {root, branch?, repository}: one
// repository's current branch (or `branch`), or several repositories, where those with nothing to push
// are left out. Resolves to the roots to push when the user chooses Push, otherwise false.
const gitPushDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function gitPushDialog({ api, targets, repository }) {
  const dialog = uiElement('dialog', 'sheet git-push');
  const id = 'git-push-' + crypto.randomUUID();
  dialog.setAttribute('aria-labelledby', id + '-title');
  const form = uiElement('form');
  form.noValidate = true;
  const head = uiElement('header', 'sheet-head');
  const heading = uiElement('div');
  heading.append(Object.assign(uiElement('h2', '', 'Push Commits'), { id: id + '-title' }), uiElement('p', '', repository));
  head.append(heading, iconButton('close', 'Cancel', () => dialog.close()));

  const target = uiElement('div', 'git-push-target');
  const commitList = uiElement('div', 'git-push-commits');
  commitList.tabIndex = 0;
  commitList.setAttribute('role', 'listbox');
  commitList.setAttribute('aria-label', 'Commits to push');
  const filesHead = uiElement('div', 'git-log-files-head');
  const fileList = uiElement('div', 'git-log-files git-push-files');
  fileList.setAttribute('role', 'list');
  fileList.setAttribute('aria-label', 'Files changed by the selected commit');
  const left = uiElement('div', 'git-push-left');
  left.append(target, commitList);
  const right = uiElement('div', 'git-push-right');
  right.append(filesHead, fileList);
  const body = uiElement('div', 'git-push-body');
  body.append(left, right);
  const state = widgetState();

  const status = uiElement('output', 'form-status');
  status.setAttribute('role', 'status');
  const cancel = Object.assign(button('Cancel', () => dialog.close()), { className: 'quiet' });
  const submit = uiElement('button', 'primary', 'Push');
  submit.type = 'submit';
  submit.disabled = true;
  const foot = uiElement('footer', 'sheet-foot');
  foot.append(status, cancel, submit);
  form.append(head, body, state.element, foot);
  dialog.append(form);
  document.body.append(dialog);

  // Commits of every shown repository in list order, each with its repository's root.
  let commits = [];
  let pushable = [];
  let selected = -1;
  let ticket = 0;
  let closed = false;

  function choose(index, reveal) {
    if (index < 0 || index >= commits.length) return;
    selected = index;
    let current;
    for (const node of commitList.querySelectorAll('.git-push-commit')) {
      const on = Number(node.dataset.index) === selected;
      node.classList.toggle('selected', on);
      node.setAttribute('aria-selected', String(on));
      if (on) current = node;
    }
    if (current) {
      commitList.setAttribute('aria-activedescendant', current.id);
      if (reveal) current.scrollIntoView({ block: 'nearest' });
    }
    loadFiles(commits[selected]);
  }

  async function loadFiles(commit) {
    const mine = ++ticket;
    filesHead.replaceChildren(uiElement('span', '', 'Reading ' + commit.short + '…'));
    fileList.replaceChildren();
    try {
      const detail = await api.gitCommitDetails(commit.root, { hash: commit.hash });
      if (mine !== ticket || closed) return;
      const count = detail.files.length;
      filesHead.replaceChildren(uiElement('span', '', (count === 1 ? '1 file' : count + ' files') + ' in ' + commit.short + (detail.truncated ? ' · list shortened' : '')));
      const nodes = detail.files.slice(0, 2000).map(file => {
        const node = uiElement('div', 'git-log-file');
        const kind = gitFileStates[file.status] || 'modified';
        node.dataset.state = kind;
        node.setAttribute('role', 'listitem');
        const slash = file.path.lastIndexOf('/');
        const name = file.path.slice(slash + 1);
        node.append(fileIcon({ name }), uiElement('span', 'git-name', name), uiElement('span', 'git-folder', file.orig ? 'from ' + file.orig : slash < 0 ? '' : file.path.slice(0, slash)));
        node.title = file.path + ' · ' + gitStateNames[kind];
        return node;
      });
      fileList.replaceChildren(...(nodes.length ? nodes : [uiElement('p', 'git-log-empty', 'This commit changes no files.')]));
    } catch (error) {
      if (mine !== ticket || closed) return;
      filesHead.replaceChildren(uiElement('span', '', 'Could not read ' + commit.short + ': ' + errorText(error)));
    }
  }

  function targetRow(preview, repositoryName) {
    const row = uiElement('div', 'git-push-target');
    const arrow = uiElement('span', 'git-push-arrow', '→');
    arrow.setAttribute('aria-hidden', 'true');
    if (repositoryName) row.append(uiElement('span', 'git-push-repo', repositoryName));
    row.append(icon('branch'), uiElement('span', 'git-push-branch', preview.branch), arrow, uiElement('span', 'git-push-remote', preview.target));
    if (preview.created) row.append(uiElement('span', 'git-push-new', 'New'));
    row.setAttribute('aria-label', (repositoryName ? repositoryName + ': ' : '') + 'Push ' + preview.branch + ' to ' + preview.target + (preview.created ? ', a new remote branch' : ''));
    return row;
  }

  function commitRow(commit, index) {
    const row = uiElement('div', 'git-push-commit');
    row.id = id + '-commit-' + index;
    row.dataset.index = index;
    row.setAttribute('role', 'option');
    row.append(uiElement('span', 'git-push-subject', commit.subject || '(no message)'),
      uiElement('span', 'git-push-meta', commit.short + ' · ' + commit.author + ' · ' + gitPushDate.format(commit.date)));
    row.title = commit.subject;
    row.onclick = () => { commitList.focus(); choose(index); };
    return row;
  }

  // `previews` pairs each target with its preview. With several, only those with something to push stay.
  function render(previews) {
    const many = previews.length > 1;
    const shown = many ? previews.filter(item => item.preview.commits.length || item.preview.created) : previews;
    pushable = shown.filter(item => item.preview.commits.length || item.preview.created).map(item => item.target.root);
    commits = shown.flatMap(item => item.preview.commits.map(commit => ({ ...commit, root: item.target.root })));
    const nodes = [];
    let index = 0;
    for (const { target: item, preview } of shown) {
      if (many) {
        // A heading row in the list: an option that cannot be chosen.
        const heading = targetRow(preview, item.repository);
        heading.classList.add('git-push-heading');
        heading.setAttribute('role', 'option');
        heading.setAttribute('aria-disabled', 'true');
        nodes.push(heading);
      }
      for (const commit of preview.commits) nodes.push(commitRow(commits[index], index++));
    }
    target.hidden = many;
    if (!many && shown.length) {
      const row = targetRow(shown[0].preview);
      target.setAttribute('aria-label', row.getAttribute('aria-label'));
      target.replaceChildren(...row.childNodes);
    }
    commitList.replaceChildren(...nodes);
    if (!commits.length) {
      const preview = shown[0]?.preview;
      commitList.append(uiElement('p', 'git-log-empty', !preview ? 'Nothing to push in any repository.'
        : preview.created ? 'No new commits. Pushing creates ' + preview.target + ' at ' + preview.branch + '.' : 'Everything on ' + preview.branch + ' is already on ' + preview.target + '.'));
      filesHead.replaceChildren();
    }
    const more = shown.some(item => item.preview.more);
    const count = commits.length === 1 ? '1 commit' : (more ? 'Over ' : '') + commits.length + ' commits';
    status.textContent = !commits.length ? '' : many ? count + ' in ' + (shown.length === 1 ? shown[0].target.repository : shown.length + ' repositories') : count + ' to ' + shown[0].preview.target;
    submit.disabled = !pushable.length;
    body.hidden = false;
    state.hide();
    if (commits.length) choose(0);
    (submit.disabled ? cancel : submit).focus();
  }

  commitList.onkeydown = event => {
    const moves = { ArrowDown: selected + 1, ArrowUp: selected - 1, Home: 0, End: commits.length - 1 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    choose(Math.max(0, Math.min(commits.length - 1, moves[event.key])), true);
  };

  return new Promise(resolve => {
    let push = false;
    form.onsubmit = event => {
      event.preventDefault();
      if (submit.disabled) return;
      push = true;
      dialog.close();
    };
    dialog.onclose = () => {
      closed = true;
      dialog.remove();
      resolve(push ? pushable : false);
    };
    body.hidden = true;
    state.show({ symbol: 'refresh', tone: 'loading', title: 'Reading what will be pushed…' });
    dialog.showModal();
    cancel.focus();
    Promise.all(targets.map(item => api.gitPushPreview(item.root, item.branch).then(preview => ({ target: item, preview }), error => {
      if (targets.length === 1) throw error;
      return { target: item, preview: { branch: '', target: '', commits: [], created: false } };
    }))).then(previews => { if (!closed) render(previews); }, error => {
      if (closed) return;
      state.show({ symbol: 'warning', tone: 'error', title: 'Cannot push', detail: errorText(error) });
      cancel.focus();
    });
  });
}
