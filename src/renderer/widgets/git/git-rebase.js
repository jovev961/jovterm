'use strict';

// The Git block's interactive rebase editor. It opens from the Log in place of the history and lists the
// commits to replay, oldest first: each can be picked, reworded, squashed or fixed up into the commit
// above it, or dropped, and the rows can be reordered. Messages are written here; the plan goes to
// `git:rebase`, which runs it without opening an editor. Nothing is saved in the layout.

const gitRebaseRow = 24;
const gitRebaseActions = [['pick', 'Pick'], ['reword', 'Reword'], ['squash', 'Squash'], ['fixup', 'Fixup'], ['drop', 'Drop']];
const gitRebaseKeys = { KeyP: 'pick', KeyR: 'reword', KeyS: 'squash', KeyF: 'fixup', KeyD: 'drop' };

// Kept steps grouped from a pick or reword through the squashes and fixups that join it, as main does.
function gitRebaseGroups(steps) {
  const groups = [];
  for (const step of steps) {
    if (step.action === 'drop') continue;
    if ((step.action === 'squash' || step.action === 'fixup') && groups.length) {
      const group = groups.at(-1);
      group.members.push(step);
      if (step.action === 'squash') group.needsMessage = true;
    } else groups.push({ head: step, members: [], needsMessage: step.action === 'reword' });
  }
  return groups;
}

// The message a group gets unless the user wrote one: a reword keeps its own, a squash joins its own
// with each squashed commit's (fixups are left out, as Git does).
function gitRebaseDefaultMessage(group) {
  return [group.head, ...group.members.filter(step => step.action === 'squash')].map(step => step.commit.message).join('\n\n');
}

// Why the plan cannot start, or ''.
function gitRebaseProblem(steps) {
  const kept = steps.filter(step => step.action !== 'drop');
  if (!kept.length) return 'Keep at least one commit.';
  if (kept[0].action === 'squash' || kept[0].action === 'fixup') return 'The first kept commit cannot be squashed or fixed up: there is nothing above it to join.';
  for (const group of gitRebaseGroups(steps)) {
    if (group.needsMessage && !gitRebaseMessage(group).trim()) return 'Enter a message for ' + group.head.commit.short + '.';
  }
  return '';
}

function gitRebaseMessage(group) {
  return group.head.message ?? gitRebaseDefaultMessage(group);
}

function gitRebaseEditor(host) {
  const { pane, api } = host;
  const element = uiElement('div', 'git-rebase');
  element.hidden = true;

  const tools = uiElement('div', 'git-stash-tools git-rebase-tools');
  const title = uiElement('span', 'git-rebase-title');
  const stashSwitch = uiSwitch('Stash local changes', false, () => syncTools());
  stashSwitch.classList.add('git-stash-index');
  stashSwitch.title = 'Set local changes aside while rebasing and put them back afterwards (Git\'s --autostash).';
  const reloadButton = button('Reload', () => load(request), 'Read the commits again');
  const cancelButton = Object.assign(button('Cancel', () => cancel(), 'Close without rebasing (Escape)'), { className: 'quiet' });
  const startButton = button('Start Rebasing', () => start(), 'Run the plan (Ctrl+Enter)');
  startButton.className = 'primary';
  tools.append(title, uiElement('span', 'git-stash-gap'), stashSwitch, reloadButton, cancelButton, startButton);

  const notice = uiElement('div', 'git-rebase-notice');
  notice.hidden = true;

  const body = uiElement('div', 'git-log-main git-rebase-main');
  const listColumn = uiElement('div', 'git-log-list');
  const viewport = uiElement('div', 'file-scroll git-log-scroll git-rebase-scroll');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'listbox');
  viewport.setAttribute('aria-label', 'Commits to rebase, oldest first');
  viewport.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown P R S F D Delete');
  const canvas = uiElement('div', 'file-canvas');
  viewport.append(canvas);
  const listState = widgetState();
  listColumn.append(viewport, listState.element);

  const divider = uiElement('div', 'git-split');
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-hidden', 'true');

  const details = uiElement('div', 'git-log-details git-rebase-details');
  const messageHead = uiElement('div', 'git-log-files-head git-rebase-message-head');
  const messageLabel = uiElement('span', 'git-rebase-message-label');
  const resetMessage = button('Reset Message', () => {
    const group = currentGroup();
    if (!group) return;
    group.head.message = undefined;
    paintMessage();
    syncDirty();
  }, 'Go back to the message Git would use');
  messageHead.append(messageLabel, resetMessage);
  const message = uiElement('textarea', 'git-rebase-message mono');
  message.spellcheck = true;
  message.maxLength = 20000;
  message.setAttribute('aria-label', 'Commit message');
  details.append(messageHead, message);
  body.append(listColumn, divider, details);
  element.append(tools, notice, body);

  const observer = new ResizeObserver(() => arrange());
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let plan;
  let steps = [];
  let initial = '';
  let request;
  let selected = -1;
  let ticket = 0;
  let open = false;
  let visible = false;
  let disposed = false;
  let stacked = false;
  let changedHead = false;

  const current = () => steps[selected];
  const signature = () => JSON.stringify(steps.map(step => [step.commit.hash, step.action, step.message ?? null]));
  const dirty = () => open && Boolean(plan) && signature() !== initial;

  function currentGroup() {
    const step = current();
    if (!step) return null;
    return gitRebaseGroups(steps).find(group => group.head === step || group.members.includes(step)) || null;
  }

  // Reads the commits for a plan starting at `from` (included), after `base`, or after the upstream.
  async function load(next) {
    request = next;
    const mine = ++ticket;
    plan = undefined;
    steps = [];
    changedHead = false;
    draw();
    listState.show({ symbol: 'refresh', tone: 'loading', title: 'Reading commits…' });
    syncTools();
    try {
      const result = await api.gitRebasePlan(host.root(), request);
      if (mine !== ticket || disposed || !open) return;
      plan = result;
      steps = plan.commits.map(commit => ({ commit, action: 'pick', message: undefined }));
      initial = signature();
      selected = steps.length ? 0 : -1;
      listState.hide();
      draw();
      paintMessage();
      if (visible && !element.hidden) viewport.focus();
    } catch (error) {
      if (mine !== ticket || disposed || !open) return;
      listState.show({ symbol: 'warning', tone: 'error', title: 'Cannot rebase', detail: errorText(error).replace(/^NOTREPO: /, ''), actions: [button('Back to Log', () => close())] });
    }
    syncTools();
    syncDirty();
  }

  function syncTools() {
    const busy = host.busy();
    const problem = plan ? gitRebaseProblem(steps) : '';
    const count = steps.length;
    title.textContent = plan ? 'Rebase ' + count + (count === 1 ? ' commit' : ' commits') + ' of ' + plan.branch + (plan.root ? ' from the first commit' : ' onto ' + plan.base.slice(0, 7)) : 'Interactive rebase';
    title.title = title.textContent;
    stashSwitch.hidden = !plan?.dirty;
    const blocked = !plan || busy || changedHead || Boolean(problem) || (plan.dirty && !stashSwitch.input.checked) || signature() === initial;
    startButton.disabled = blocked;
    startButton.title = changedHead ? 'The branch changed; Reload the plan.' : problem || (plan?.dirty && !stashSwitch.input.checked ? 'You have local changes: commit them, or turn on Stash local changes.' : signature() === initial ? 'Change the plan to start.' : 'Run the plan (Ctrl+Enter)');
    reloadButton.disabled = busy;
    const pushed = steps.filter(step => step.commit.pushed && step.action !== 'pick').length || (plan && steps.some(step => step.commit.pushed) && signature() !== initial);
    const messages = [];
    if (changedHead) messages.push('The branch changed since the plan was read. Reload it.');
    else if (problem && signature() !== initial) messages.push(problem);
    if (pushed) messages.push('Some of these commits are already on the remote; rebasing rewrites them, and pushing then needs a force push.');
    notice.textContent = messages.join(' ');
    notice.dataset.tone = changedHead || (problem && signature() !== initial) ? 'error' : 'warning';
    notice.hidden = !messages.length;
  }

  function syncDirty() {
    host.dirtyChanged();
  }

  function arrange() {
    const next = element.clientWidth > 0 && element.clientWidth < 640;
    if (next === stacked) return;
    stacked = next;
    body.classList.toggle('stacked', stacked);
  }

  function formatDate(time) {
    return dateFormat.format(new Date(time));
  }

  // At most 200 rows, so every row is drawn.
  function draw() {
    canvas.style.height = steps.length * gitRebaseRow + 'px';
    const groups = gitRebaseGroups(steps);
    const joined = new Set(groups.flatMap(group => group.members));
    const fragment = document.createDocumentFragment();
    steps.forEach((step, index) => {
      const { commit } = step;
      const node = uiElement('div', 'file-row git-log-row git-rebase-row');
      node.style.top = index * gitRebaseRow + 'px';
      node.dataset.index = index;
      node.dataset.action = step.action;
      if (joined.has(step)) node.dataset.joined = '';
      node.id = pane.dataset.id + '-rebase-' + index;
      node.setAttribute('role', 'option');
      node.setAttribute('aria-label', gitRebaseActions.find(([value]) => value === step.action)[1] + ' ' + commit.short + ', ' + commit.subject + ', ' + commit.author + ', ' + fullDate.format(commit.date) + (commit.pushed ? ', already pushed' : ''));
      const grip = uiElement('span', 'git-rebase-grip');
      grip.title = 'Drag to move (Alt+Up / Alt+Down)';
      grip.setAttribute('aria-hidden', 'true');
      grip.addEventListener('pointerdown', event => drag(event, index));
      const action = uiSelect('Action for ' + commit.short, gitRebaseActions, step.action, value => setAction(index, value));
      action.className = 'git-rebase-action';
      action.tabIndex = -1;
      action.title = 'P pick · R reword · S squash · F fixup · D drop';
      const subject = uiElement('span', 'git-log-subject');
      const text = uiElement('span', 'git-log-text', step.message != null && !joined.has(step) && step.message.trim() ? step.message.split('\n')[0] : commit.subject);
      subject.append(text);
      if (commit.pushed) {
        const chip = uiElement('span', 'git-ref', 'pushed');
        chip.dataset.kind = 'remote';
        chip.title = 'Already on the upstream branch';
        subject.append(chip);
      }
      subject.title = commit.message;
      const when = uiElement('span', 'git-log-date', formatDate(commit.date));
      when.title = fullDate.format(commit.date);
      node.append(grip, action, uiElement('span', 'git-log-hash mono', commit.short), subject, uiElement('span', 'git-log-author', commit.author), when);
      node.onclick = event => { if (event.target !== action) viewport.focus(); choose(index); };
      node.oncontextmenu = event => {
        event.preventDefault();
        event.stopPropagation();
        viewport.focus();
        choose(index);
        actions(event.clientX, event.clientY);
      };
      fragment.append(node);
    });
    canvas.replaceChildren(fragment);
    paintSelection();
  }

  function paintSelection() {
    for (const node of canvas.children) {
      const on = Number(node.dataset.index) === selected;
      node.classList.toggle('selected', on);
      node.setAttribute('aria-selected', String(on));
    }
    if (selected >= 0) viewport.setAttribute('aria-activedescendant', pane.dataset.id + '-rebase-' + selected);
    else viewport.removeAttribute('aria-activedescendant');
  }

  function choose(index, reveal) {
    if (!steps.length) return;
    const next = Math.max(0, Math.min(steps.length - 1, index));
    if (next !== selected) { selected = next; paintSelection(); paintMessage(); }
    if (reveal) {
      const top = selected * gitRebaseRow;
      if (top < viewport.scrollTop) viewport.scrollTop = top;
      else if (top + gitRebaseRow > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = top + gitRebaseRow - viewport.clientHeight;
    }
  }

  // The message pane edits a group's message when Git would ask for one (reword, squash); otherwise
  // it shows the commit's message read-only.
  function paintMessage() {
    const step = current();
    const group = currentGroup();
    const editing = Boolean(group?.needsMessage);
    if (!step) {
      messageLabel.textContent = '';
      message.value = '';
      message.readOnly = true;
      resetMessage.hidden = true;
      return;
    }
    const head = group?.head;
    if (step.action === 'drop') messageLabel.textContent = step.commit.short + ' is dropped';
    else if (editing) messageLabel.textContent = (group.members.some(member => member.action === 'squash') ? 'Message for the squashed commit ' : 'New message for ') + head.commit.short;
    else if (head && head !== step) messageLabel.textContent = step.commit.short + ' joins ' + head.commit.short + '; its message is left out';
    else messageLabel.textContent = 'Message of ' + step.commit.short;
    message.readOnly = !editing;
    message.value = editing ? gitRebaseMessage(group) : step.commit.message;
    message.classList.toggle('read-only', !editing);
    resetMessage.hidden = !editing || head.message === undefined;
  }

  message.addEventListener('input', () => {
    const group = currentGroup();
    if (!group?.needsMessage) return;
    group.head.message = message.value;
    resetMessage.hidden = false;
    const row = canvas.querySelector('[data-index="' + steps.indexOf(group.head) + '"] .git-log-text');
    if (row) row.textContent = message.value.split('\n')[0] || group.head.commit.subject;
    syncTools();
    syncDirty();
  });
  message.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); viewport.focus(); }
  });

  function setAction(index, action) {
    const step = steps[index];
    if (!step || step.action === action) return;
    step.action = action;
    changed();
  }

  function move(index, by) {
    const target = index + by;
    if (!steps[index] || target < 0 || target >= steps.length) return;
    const [step] = steps.splice(index, 1);
    steps.splice(target, 0, step);
    selected = target;
    changed();
    choose(target, true);
  }

  function changed() {
    draw();
    paintMessage();
    syncTools();
    syncDirty();
  }

  // Dragging a row's grip moves it live; the pointer's row is where it lands. The list canvas holds
  // the capture, since rows are redrawn as the step moves.
  function drag(event, index) {
    if (event.button !== 0 || host.busy()) return;
    event.preventDefault();
    canvas.setPointerCapture(event.pointerId);
    viewport.focus();
    choose(index);
    let at = index;
    element.classList.add('dragging');
    const moveTo = moved => {
      const box = canvas.getBoundingClientRect();
      const target = Math.max(0, Math.min(steps.length - 1, Math.floor((moved.clientY - box.top) / gitRebaseRow)));
      if (target === at) return;
      const [step] = steps.splice(at, 1);
      steps.splice(target, 0, step);
      at = selected = target;
      draw();
    };
    const finish = () => {
      canvas.removeEventListener('pointermove', moveTo);
      canvas.removeEventListener('pointerup', finish);
      canvas.removeEventListener('lostpointercapture', finish);
      element.classList.remove('dragging');
      paintMessage();
      syncTools();
      syncDirty();
    };
    canvas.addEventListener('pointermove', moveTo);
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('lostpointercapture', finish);
  }

  function actions(x, y) {
    const step = current();
    if (!step) return;
    const index = selected;
    const rows = gitRebaseActions.map(([value, label]) => {
      const row = actionRow(value === 'drop' ? 'close' : value === 'reword' ? 'edit' : value === 'pick' ? 'branch' : 'merge', label, () => setAction(index, value), label[0]);
      row.setAttribute('aria-pressed', String(step.action === value));
      return row;
    });
    const up = actionRow('up', 'Move Up', () => move(index, -1), 'Alt+Up');
    const down = actionRow('down', 'Move Down', () => move(index, 1), 'Alt+Down');
    up.disabled = index === 0;
    down.disabled = index === steps.length - 1;
    showMenu($('widget-menu'), [...rows, up, down], x, y);
  }

  async function start() {
    if (startButton.disabled) return;
    const sent = steps.map(step => {
      const group = gitRebaseGroups(steps).find(entry => entry.head === step);
      return { hash: step.commit.hash, action: step.action, message: group?.needsMessage ? gitRebaseMessage(group) : undefined };
    });
    const kept = sent.filter(step => step.action !== 'drop').length;
    const dropped = sent.length - kept;
    const result = await host.run(() => api.gitRebase(host.root(), { ...request, head: plan.head, steps: sent, autostash: Boolean(plan.dirty && stashSwitch.input.checked), hooks: host.hooks() }));
    if (!result || disposed) return;
    const branch = plan?.branch || 'the branch';
    close();
    if (result.result === 'rebased') {
      host.status('Rebased ' + branch + ': ' + kept + (kept === 1 ? ' commit' : ' commits') + ' replayed' + (dropped ? ', ' + dropped + ' dropped' : '') + '.');
    } else if (result.result === 'conflicts') {
      host.showCommit();
      host.status('The rebase stopped on conflicts. Resolve them, then Continue; Abort returns the branch to where it was.', 'error');
    } else {
      host.showCommit();
      host.status('The rebase stopped before it finished (a hook or command failed). See the Git Console, then Continue or Abort.', 'error');
    }
  }

  async function cancel() {
    if (dirty() && !await window.jov.confirm('git-rebase-discard', plan.branch).catch(() => false)) return;
    close();
  }

  function close() {
    if (!open) return;
    open = false;
    ticket++;
    plan = undefined;
    steps = [];
    initial = '';
    canvas.replaceChildren();
    observer.disconnect();
    element.hidden = true;
    syncDirty();
    host.closed();
  }

  // Keyboard: arrows move, Alt+Up/Down reorder, P R S F D choose the action, Delete drops,
  // Ctrl+Enter starts and Escape cancels.
  viewport.addEventListener('keydown', event => {
    const key = event.key;
    const index = selected;
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
    if (event.altKey && !event.ctrlKey && (key === 'ArrowUp' || key === 'ArrowDown')) move(index, key === 'ArrowUp' ? -1 : 1);
    else if (key === 'ArrowDown' && plain) choose(index + 1, true);
    else if (key === 'ArrowUp' && plain) choose(index - 1, true);
    else if (key === 'Home' && plain) choose(0, true);
    else if (key === 'End' && plain) choose(steps.length - 1, true);
    else if (plain && gitRebaseKeys[event.code]) setAction(index, gitRebaseKeys[event.code]);
    else if (plain && key === 'Delete') setAction(index, 'drop');
    else if (plain && key === 'Enter' && !message.readOnly) message.focus();
    else if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) {
      const box = (canvas.querySelector('.selected') || viewport).getBoundingClientRect();
      actions(box.left + 24, Math.min(box.bottom, innerHeight));
    } else return;
    event.preventDefault();
  });
  element.addEventListener('keydown', event => {
    if (event.key === 'Enter' && primaryKey(event) && !event.altKey && !event.shiftKey) start();
    else if (event.key === 'Escape' && event.target !== message) cancel();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });

  return {
    element,
    get open() { return open; },
    get dirty() { return dirty(); },
    // Opens the editor for a range; a plan already open is replaced only if it was not edited.
    async begin(next) {
      if (open && dirty() && !await window.jov.confirm('git-rebase-discard', plan.branch).catch(() => false)) return false;
      open = true;
      if (visible && !element.hidden) observer.observe(element);
      load(next);
      return true;
    },
    // After each status read: a plan whose HEAD moved can no longer start.
    sync(snapshot) {
      if (!open || !plan) { syncTools(); return; }
      changedHead = Boolean(snapshot?.oid) && snapshot.oid !== plan.head;
      syncTools();
    },
    show() {
      if (!open || !element.hidden) return;
      element.hidden = false;
      if (visible) { observer.observe(element); arrange(); }
    },
    hide() {
      if (element.hidden) return;
      element.hidden = true;
      observer.disconnect();
    },
    resume() {
      visible = true;
      if (open && !element.hidden) { observer.observe(element); arrange(); }
    },
    suspend() {
      visible = false;
      observer.disconnect();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      ticket++;
      observer.disconnect();
      open = false;
    },
    focus() { (plan ? viewport : listState.element).focus(); },
    syncTools,
  };
}
