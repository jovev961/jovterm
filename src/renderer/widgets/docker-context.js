'use strict';

// The New Docker Context sheet, opened from the Docker block's connection menu. The Docker CLI keeps the context
// and its own copy of the certificates; JovTerm saves neither the address nor the file paths.
const dockerCertificates = [['ca', 'CA certificate'], ['cert', 'Client certificate'], ['key', 'Client key']];

// What applies to an address, said before it is used. `files` are the chosen certificates.
function dockerAddressNote(address, files = {}, system = platform) {
  const scheme = /^([a-z]+):\/\//i.exec(address.trim())?.[1].toLowerCase();
  if (scheme === 'ssh') return 'Uses your SSH keys and agent. The Docker CLI cannot ask for a password here.';
  if (scheme === 'unix' || scheme === 'npipe') return 'A Docker engine on this computer.';
  if (scheme !== 'tcp') return 'Starts with tcp://, ssh:// or ' + (system === 'win32' ? 'npipe://.' : 'unix://.');
  if (files.ca || files.cert || files.key) return 'The connection uses TLS. The Docker CLI keeps its own copy of these files.';
  return 'Without certificates the connection is not encrypted, and anyone who can reach the address controls the engine.';
}

// Resolves with the new context's name, or null when the sheet was closed. The signal closes it with its block.
function dockerContextDialog(signal) {
  if (signal?.aborted) return Promise.resolve(null);
  const dialog = uiElement('dialog', 'sheet compact');
  const id = 'docker-context-' + crypto.randomUUID();
  dialog.setAttribute('aria-labelledby', id + '-title');
  dialog.setAttribute('aria-describedby', id + '-description');
  const form = uiElement('form');
  form.noValidate = true;
  form.autocomplete = 'off';
  const head = uiElement('header', 'sheet-head');
  const heading = uiElement('div');
  heading.append(Object.assign(uiElement('h2', '', 'New Docker context'), { id: id + '-title' }),
    Object.assign(uiElement('p', '', 'Adds an engine to the Docker CLI on this computer.'), { id: id + '-description' }));
  head.append(heading, iconButton('close', 'Close', () => dialog.close()));

  const fields = uiElement('div', 'sheet-fields');
  const input = (label, name, options) => {
    const field = Object.assign(uiElement('input'), { type: 'text', name: 'docker-context-' + name, spellcheck: false, autocomplete: 'off', ...options });
    const caption = uiElement('label', 'row stacked', label);
    caption.append(field);
    fields.append(caption);
    return field;
  };
  const name = input('Name', 'name', { maxLength: 128, placeholder: 'build-box…' });
  // The note describes the field, so it stays outside its label.
  const address = Object.assign(uiElement('input', 'mono'), { type: 'text', name: 'docker-context-address', id: id + '-address', spellcheck: false, maxLength: 300, placeholder: 'tcp://build-box:2376…' });
  const note = Object.assign(uiElement('small'), { id: id + '-note' });
  address.setAttribute('aria-describedby', note.id);
  const addressRow = uiElement('div', 'row stacked');
  addressRow.append(Object.assign(uiElement('label', '', 'Address'), { htmlFor: address.id }), address, note);
  fields.append(addressRow);
  const files = {};
  const pickers = dockerCertificates.map(([kind, label]) => {
    const row = uiElement('div', 'row stacked');
    const caption = uiElement('label', '', label);
    const field = Object.assign(uiElement('input', 'mono'), { type: 'text', name: 'docker-context-' + kind, readOnly: true, placeholder: 'None' });
    caption.htmlFor = field.id = id + '-' + kind;
    const line = uiElement('div', 'field-row');
    const clear = iconButton('close', 'Remove ' + label, () => { set(''); browse.focus(); });
    const browse = button('Browse…', async () => {
      browse.disabled = true;
      try {
        const file = await window.jov.dockerContextFile(kind);
        if (file && dialog.open) set(file);
      } catch (error) {
        report(dockerProblem(error).text);
      }
      browse.disabled = false;
      if (dialog.open) browse.focus();
    }, 'Choose the ' + label);
    const set = file => {
      files[kind] = file;
      // The name tells the files apart; the whole path is in the tooltip.
      field.value = file.split(/[\\/]/).at(-1);
      field.title = file;
      clear.hidden = !file;
      report('');
      sync();
    };
    clear.hidden = true;
    line.append(field, clear, browse);
    row.append(caption, line);
    fields.append(row);
    return row;
  });
  const description = input('Description (optional)', 'description', { maxLength: 200 });

  const status = uiElement('output', 'form-status');
  status.setAttribute('role', 'status');
  const submit = uiElement('button', 'primary', 'Create');
  submit.type = 'submit';
  const close = button('Close', () => dialog.close());
  close.className = 'quiet';
  const foot = uiElement('footer', 'sheet-foot');
  foot.append(status, close, submit);
  form.append(head, fields, foot);
  dialog.append(form);
  document.body.append(dialog);

  const report = (text, field) => {
    status.textContent = text;
    if (text) status.dataset.error = '';
    else delete status.dataset.error;
    for (const node of [name, address]) node.toggleAttribute('aria-invalid', false);
    if (field) {
      field.setAttribute('aria-invalid', 'true');
      field.focus();
    }
  };
  const sync = () => {
    const tls = /^tcp:\/\//i.test(address.value.trim());
    for (const row of pickers) row.hidden = !tls;
    note.textContent = dockerAddressNote(address.value, tls ? files : {});
  };
  sync();
  for (const field of [name, address]) field.oninput = () => { report(''); sync(); };

  return new Promise(resolve => {
    let created = null;
    const abort = () => dialog.close();
    signal?.addEventListener('abort', abort, { once: true });
    dialog.onclose = () => {
      signal?.removeEventListener('abort', abort);
      dialog.remove();
      resolve(created);
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (submit.disabled) return;
      if (!name.value.trim()) return report('Enter a name.', name);
      if (!address.value.trim()) return report('Enter an address.', address);
      const tls = /^tcp:\/\//i.test(address.value.trim());
      submit.disabled = true;
      report('');
      status.textContent = 'Creating…';
      try {
        const value = await window.jov.dockerContextCreate({ name: name.value.trim(), description: description.value.trim(), address: address.value.trim(), ...(tls ? files : {}) });
        if (!dialog.open) return;
        created = value;
        dialog.close();
      } catch (error) {
        // Main names the field at fault where it knows it.
        const [, at, text] = /^(?:(NAME|ADDRESS): )?([\s\S]*)$/.exec(dockerProblem(error).text);
        submit.disabled = false;
        report(text, at === 'NAME' ? name : at === 'ADDRESS' ? address : undefined);
        if (!at) submit.focus();
      }
    };
    dialog.showModal();
    name.focus();
  });
}
