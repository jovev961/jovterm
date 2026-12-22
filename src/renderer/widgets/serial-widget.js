'use strict';

// Serial block: a terminal on one COM port through src/main/serial.js. The block lists ports when it is
// first shown and opens a port only when the user chooses Connect, also after a workspace restore. Each
// connection has its own id; replies and data for an older connection are ignored. Output keeps arriving
// while the block is hidden and is bounded by the terminal's scrollback.
const serialBauds = [300, 1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600, 1000000, 2000000];
const serialParities = ['None', 'Odd', 'Even', 'Mark', 'Space'];
const serialStopBits = [1, 1.5, 2];
const serialFlows = [['None', 'None'], ['XOnXOff', 'XON/XOFF'], ['RequestToSend', 'RTS/CTS'], ['RequestToSendXOnXOff', 'RTS/CTS and XON/XOFF']];
const serialEnters = { cr: ['CR', '\r'], lf: ['LF', '\n'], crlf: ['CR LF', '\r\n'] };
// Large pastes go out in pieces well under main's 1 MiB limit per write.
const serialWriteChunk = 48 * 1024;

function serialConfig(config) {
  const baud = Number(config?.baud);
  const dataBits = Number(config?.dataBits);
  const stopBits = Number(config?.stopBits);
  return {
    port: typeof config?.port === 'string' && /^COM\d{1,3}$/i.test(config.port) ? config.port.toUpperCase() : '',
    baud: Number.isInteger(baud) && baud >= 50 && baud <= 4000000 ? baud : 115200,
    dataBits: [5, 6, 7, 8].includes(dataBits) ? dataBits : 8,
    parity: serialParities.includes(config?.parity) ? config.parity : 'None',
    stopBits: serialStopBits.includes(stopBits) ? stopBits : 1,
    flow: serialFlows.some(([value]) => value === config?.flow) ? config.flow : 'None',
    dtr: config?.dtr !== false,
    enter: Object.hasOwn(serialEnters, config?.enter) ? config.enter : 'cr',
    echo: config?.echo === true,
    lfNewline: config?.lfNewline !== false,
  };
}

function registerSerialWidget() {
  registerWidget('serial', {
    label: 'Serial', short: 'serial', icon: 'serial', contexts: ['local'], settings: true,
    // The port bridge is PowerShell's SerialPort, so the block exists only on Windows for now.
    available: () => platform === 'win32',
    heading: () => ['Serial', 'serial'],
    validate: serialConfig,
    // A block restored from a Windows layout explains itself and stays in the layout for Windows.
    create: options => {
      if (platform !== 'win32') throw new Error('Serial ports are available on Windows only for now. This block stays in the layout and opens on Windows.');
      return initializeSerial(options);
    },
    launch: () => addWidget(active, widgetRecord('serial', serialConfig(), executionContext('local'))),
  });
}

// 8N1 and friends: data bits, parity initial, stop bits.
const serialFraming = config => config.dataBits + config.parity[0] + config.stopBits;

function serialBytes(base64) {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index);
  return bytes;
}

function serialBase64(bytes) {
  let text = '';
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(text);
}

function initializeSerial({ pane, record, signal }) {
  const config = record.config;
  pane.classList.add('serial-block');
  const paneId = pane.dataset.id;
  const host = uiElement('div', 'serial-widget');
  const panel = widgetPanel(pane, 'Serial settings');
  const status = widgetStatus();
  const state = widgetState();

  // Header: port and speed beside the title; Connect is the block's run control, so Ctrl+Shift+R uses it.
  const portSelect = uiSelect('Serial port', [], undefined, value => {
    config.port = value;
    layoutChanged();
    describe();
  });
  const baudSelect = uiSelect('Baud rate', [], undefined, value => setBaud(Number(value)));
  portSelect.classList.add('serial-port');
  baudSelect.classList.add('serial-baud');
  const controls = uiElement('div', 'serial-controls');
  controls.append(portSelect, baudSelect);
  pane.querySelector('.pane-title').after(controls);
  const connectButton = button('Connect', () => connect(), 'Connect to the port');
  connectButton.dataset.shortcut = 'block.run';
  connectButton.className = 'pane-restart';
  const disconnectButton = toolButton('unplug', 'Disconnect', () => disconnect());
  disconnectButton.hidden = true;
  const refreshButton = toolButton('refresh', 'Refresh ports', () => loadPorts());
  const clearButton = toolButton('clear', 'Clear output', () => { term.clear(); term.focus(); });
  paneTools(pane).append(connectButton, disconnectButton, refreshButton, clearButton, panel.button);

  // Settings: framing applies at the next Connect; typing options apply at once.
  const customBaud = uiElement('input');
  customBaud.type = 'number';
  customBaud.name = 'custom-baud';
  customBaud.min = '50';
  customBaud.max = '4000000';
  customBaud.step = '1';
  customBaud.value = String(config.baud);
  customBaud.addEventListener('change', () => {
    const value = Number(customBaud.value);
    if (Number.isInteger(value) && value >= 50 && value <= 4000000) setBaud(value);
    else customBaud.value = String(config.baud);
  });
  const framingSelect = (label, options, key, parse = value => value) => uiSetting(label, uiSelect(label, options, config[key], value => {
    config[key] = parse(value);
    layoutChanged();
    describe();
  }));
  const dtrSwitch = uiSwitch('DTR and RTS on', config.dtr, value => { config.dtr = value; layoutChanged(); }, 'Many boards reset when DTR turns on.');
  const echoSwitch = uiSwitch('Local echo', config.echo, value => { config.echo = value; layoutChanged(); }, 'Show typed text when the device does not echo it.');
  const lfSwitch = uiSwitch('New line on LF', config.lfNewline, value => {
    config.lfNewline = value;
    term.options.convertEol = value;
    layoutChanged();
  }, 'Start a new line for a bare line feed.');
  const settingsNote = uiElement('p', 'serial-note', 'Port settings apply at the next Connect.');
  panel.element.append(
    uiSetting('Baud rate', customBaud, 'Any rate from 50 to 4,000,000'),
    framingSelect('Data bits', [8, 7, 6, 5].map(bits => [bits, String(bits)]), 'dataBits', Number),
    framingSelect('Parity', serialParities.map(value => [value, value]), 'parity'),
    framingSelect('Stop bits', serialStopBits.map(bits => [bits, String(bits)]), 'stopBits', Number),
    framingSelect('Flow control', serialFlows, 'flow'),
    dtrSwitch,
    uiSetting('Enter sends', uiSelect('Enter sends', Object.entries(serialEnters).map(([value, [text]]) => [value, text]), config.enter, value => {
      config.enter = value;
      layoutChanged();
    })),
    echoSwitch, lfSwitch, settingsNote,
  );

  const body = uiElement('div', 'serial-body');
  const terminalHost = uiElement('div', 'terminal');
  body.append(terminalHost, state.element);
  host.append(panel.element, body, status.element);
  pane.append(host);

  const term = new Terminal({
    cursorBlink: false, ...terminalOptions(), convertEol: config.lfNewline,
    linkHandler: { activate: openLink },
    // Unicode widths are a proposed xterm API.
    allowProposedApi: true,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon.WebLinksAddon(openLink));
  setUnicodeWidths(term);
  term.open(terminalHost);
  widgetTerminals.set(paneId, { term, fit });
  const observer = new ResizeObserver(() => {
    if (terminalHost.clientWidth && terminalHost.clientHeight) fit.fit();
  });

  let ports = [];
  let portsLoaded = false;
  let portsRequest = 0;
  let connection;
  let phase = 'idle';
  let used = false;
  let disposed = false;
  let lastProblem = '';

  function setBaud(value) {
    config.baud = value;
    customBaud.value = String(value);
    fillBauds();
    layoutChanged();
    describe();
  }

  function fillBauds() {
    const rates = serialBauds.includes(config.baud) ? serialBauds : [...serialBauds, config.baud].sort((a, b) => a - b);
    baudSelect.replaceChildren(...rates.map(rate => new Option(String(rate), String(rate))));
    baudSelect.value = String(config.baud);
  }

  function fillPorts() {
    const options = ports.map(({ port, name }) => new Option(name && name !== port ? port + ' · ' + name.replace(/\s*\(COM\d+\)$/i, '') : port, port));
    if (config.port && !ports.some(({ port }) => port === config.port)) options.push(new Option(config.port + ' (not found)', config.port));
    if (!options.length) {
      const none = new Option(portsLoaded ? 'No ports' : 'Ports…', '');
      none.disabled = true;
      options.push(none);
    }
    portSelect.replaceChildren(...options);
    portSelect.value = config.port;
  }

  async function loadPorts() {
    const request = ++portsRequest;
    if (!used) state.show({ symbol: 'serial', tone: 'loading', title: 'Looking for serial ports' });
    refreshButton.disabled = true;
    try {
      const list = await window.jov.serialList();
      if (signal.aborted || request !== portsRequest) return;
      ports = Array.isArray(list) ? list : [];
      portsLoaded = true;
      if (!config.port && ports.length) {
        config.port = ports[0].port;
        layoutChanged();
      }
      lastProblem = '';
    } catch (error) {
      if (signal.aborted || request !== portsRequest) return;
      portsLoaded = true;
      lastProblem = 'Could not list serial ports. ' + errorText(error);
    } finally {
      if (request === portsRequest) refreshButton.disabled = false;
    }
    fillPorts();
    describe();
  }

  // One place decides what the header, the state and the status line show.
  function describe() {
    if (disposed) return;
    const busy = phase !== 'idle';
    portSelect.disabled = busy;
    baudSelect.disabled = busy;
    connectButton.hidden = busy;
    connectButton.disabled = !config.port;
    disconnectButton.hidden = !busy;
    const label = config.port + ' · ' + config.baud + ' ' + serialFraming(config);
    if (phase === 'connecting') status.set('Opening ' + label + '…', 'info');
    else if (phase === 'connected') status.set(label + ' · connected', 'info');
    // Before the first connection the state view carries the problem; the status line keeps the port.
    else if (lastProblem && used) status.set(lastProblem, 'error');
    else status.set(config.port ? label + ' · not connected' : '', 'info');
    if (used || phase === 'connected') return state.hide();
    if (!portsLoaded) return;
    if (lastProblem && !config.port) {
      return state.show({ symbol: 'warning', tone: 'error', title: 'Serial ports unavailable', detail: lastProblem, actions: [button('Try Again', () => loadPorts())] });
    }
    if (!config.port) {
      return state.show({
        symbol: 'serial', title: 'No serial ports', detail: 'Connect a device or install its USB serial driver, then refresh.',
        actions: [button('Refresh', () => loadPorts())],
      });
    }
    if (phase === 'connecting') return state.show({ symbol: 'serial', tone: 'loading', title: 'Opening ' + config.port });
    state.show({
      symbol: lastProblem ? 'warning' : 'serial', tone: lastProblem ? 'error' : 'empty',
      title: lastProblem ? 'Could not connect' : 'Not connected',
      detail: lastProblem || label + '. Nothing opens the port until you connect.',
      actions: [button('Connect', () => connect())],
    });
  }

  async function connect() {
    if (phase !== 'idle' || signal.aborted) return;
    if (!config.port) return loadPorts();
    const id = crypto.randomUUID();
    connection = id;
    phase = 'connecting';
    lastProblem = '';
    panel.close();
    describe();
    try {
      await window.jov.serialOpen(id, {
        port: config.port, baud: config.baud, dataBits: config.dataBits, parity: config.parity,
        stopBits: config.stopBits, flow: config.flow, dtr: config.dtr,
      });
    } catch (error) {
      if (connection !== id || signal.aborted) return;
      connection = undefined;
      phase = 'idle';
      lastProblem = errorText(error);
      return describe();
    }
    // Closed or disconnected while the port was opening: let it go.
    if (connection !== id || signal.aborted) {
      window.jov.serialClose(id).catch(() => {});
      return;
    }
    phase = 'connected';
    used = true;
    describe();
    if (tabs.includes(active) && active.current === pane) term.focus();
  }

  function disconnect() {
    if (!connection) return;
    window.jov.serialClose(connection).catch(() => {});
    connection = undefined;
    phase = 'idle';
    describe();
  }

  const removeData = window.jov.onSerialData((id, base64) => {
    if (id === connection) term.write(serialBytes(base64));
  });
  const removeClosed = window.jov.onSerialClosed((id, message) => {
    if (id !== connection) return;
    connection = undefined;
    phase = 'idle';
    lastProblem = config.port + ' disconnected' + (message ? '. ' + message : '.');
    describe();
  });

  const encoder = new TextEncoder();
  term.onData(value => {
    if (phase !== 'connected') {
      if (phase === 'idle' && config.port && !lastProblem) status.set('Not connected. Choose Connect to open ' + config.port + '.', 'notice');
      return;
    }
    const text = value.replace(/\r/g, serialEnters[config.enter][1]);
    if (config.echo) term.write(text.replace(/\r?\n|\r/g, '\r\n'));
    const bytes = encoder.encode(text);
    for (let start = 0; start < bytes.length; start += serialWriteChunk) {
      window.jov.serialWrite(connection, serialBase64(bytes.subarray(start, start + serialWriteChunk))).catch(report);
    }
  });
  // Mouse copy and paste follow the terminal settings.
  terminalHost.addEventListener('mouseup', event => {
    if (event.button !== 0 || !settings.copyOnSelect) return;
    setTimeout(() => {
      if (!signal.aborted && term.hasSelection()) window.jov.writeClipboard(term.getSelection()).catch(report);
    });
  });
  terminalHost.addEventListener('contextmenu', event => {
    if (!settings.rightClickPaste) return;
    event.preventDefault();
    term.focus();
    if (term.hasSelection()) {
      window.jov.writeClipboard(term.getSelection()).catch(report);
      term.clearSelection();
    } else {
      window.jov.readClipboard().then(value => { if (!signal.aborted && value) term.paste(value); }).catch(report);
    }
  });

  fillBauds();
  fillPorts();
  describe();
  fit.fit();

  return {
    resume() {
      if (disposed) return;
      observer.observe(terminalHost);
      if (!portsLoaded && !portsRequest) loadPorts();
    },
    suspend() {
      panel.close();
      observer.disconnect();
    },
    focus: () => (state.element.hidden ? term.focus() : state.focus()),
    settings: () => panel.show(),
    serialize: () => ({ ...config }),
    dispose() {
      if (disposed) return;
      disposed = true;
      portsRequest++;
      if (connection) window.jov.serialClose(connection).catch(() => {});
      connection = undefined;
      removeData();
      removeClosed();
      observer.disconnect();
      widgetTerminals.delete(paneId);
      endHints(term);
      term.dispose();
    },
  };
}
