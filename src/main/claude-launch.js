'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Claude blocks: Claude Code (`claude`) in a visible terminal, started from JovTerm or from Dockly on this computer.
// The words are built here from checked values only and passed as an argument array, so nothing in a name or a
// first message reaches a shell. Each block owns a session id: a new block starts that conversation with
// --session-id, and a block that runs again (Run after it exited, or after a restored workspace) resumes it.
const models = /^[A-Za-z0-9][A-Za-z0-9._\-[\]]{0,59}$/;
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
// Never bypassPermissions: a block started here keeps Claude Code's own prompts or its plan and edit modes.
const modes = ['manual', 'acceptEdits', 'plan', 'auto'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const promptLimit = 2000;
const nameLimit = 40;

function claudeName(value) {
  return String(value ?? '').replace(/[^\w .-]/g, '').replace(/\s+/g, ' ').trim().slice(0, nameLimit);
}

function claudePrompt(value) {
  return String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim().slice(0, promptLimit);
}

// The checked launch: what a Claude block keeps in its layout (no first message) and what the words are built from.
function claudeSpec(value) {
  const spec = { sessionId: typeof value?.sessionId === 'string' ? value.sessionId.toLowerCase() : '' };
  if (!uuid.test(spec.sessionId)) throw new Error('A Claude block needs a valid session id.');
  if (value?.model) {
    if (typeof value.model !== 'string' || !models.test(value.model)) throw new Error('Choose a valid Claude model.');
    spec.model = value.model;
  }
  if (value?.effort) {
    if (!efforts.includes(value.effort)) throw new Error('Choose a valid effort level.');
    spec.effort = value.effort;
  }
  if (value?.mode) {
    if (!modes.includes(value.mode)) throw new Error('Choose a valid permission mode.');
    spec.mode = value.mode;
  }
  const name = claudeName(value?.name);
  if (name) spec.name = name;
  const prompt = claudePrompt(value?.prompt);
  if (prompt) spec.prompt = prompt;
  spec.resume = value?.resume === true;
  return spec;
}

function claudeArgs(spec) {
  const args = spec.resume ? ['--resume', spec.sessionId] : ['--session-id', spec.sessionId];
  if (spec.model) args.push('--model', spec.model);
  if (spec.effort) args.push('--effort', spec.effort);
  if (spec.mode) args.push('--permission-mode', spec.mode);
  if (spec.name && !spec.resume) args.push('--name', spec.name);
  // A message that starts with a dash would read as an option.
  if (spec.prompt && !spec.resume) args.push(spec.prompt.startsWith('-') ? ' ' + spec.prompt : spec.prompt);
  return args;
}

// `exe` is what `which('claude')` found. A real program starts directly. On Windows an npm install leaves a .cmd
// shim, which only cmd.exe can run; its words are quoted for cmd, and text cmd would still read (quotes, %, !,
// ^, &, |, <, >) is refused rather than escaped.
function claudeLaunch(exe, value, platform = process.platform, system = process.env.SystemRoot || 'C:\\Windows') {
  if (typeof exe !== 'string' || !exe) throw new Error('Claude Code was not found on PATH. Install it, then try again.');
  const args = claudeArgs(claudeSpec(value));
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(exe)) return [exe, args];
  const words = [exe, ...args];
  if (words.some(word => /["%!^&|<>]/.test(word))) {
    throw new Error('Claude Code is installed as a command script here, which cannot take quotes, %, !, ^, &, |, < or > in a name or message.');
  }
  return [path.win32.join(system, 'System32', 'cmd.exe'), '/d /s /c "' + words.map(word => '"' + word + '"').join(' ') + '"'];
}

function claudeHome(env = process.env) {
  return env.CLAUDE_CONFIG_DIR && path.isAbsolute(env.CLAUDE_CONFIG_DIR) ? env.CLAUDE_CONFIG_DIR : path.join(os.homedir(), '.claude');
}

// Whether Claude Code has written this conversation yet: a block that never got a message starts it afresh.
async function claudeTranscriptExists(sessionId, home = claudeHome()) {
  if (!uuid.test(String(sessionId))) return false;
  const projects = path.join(home, 'projects');
  let folders;
  try { folders = await fs.promises.readdir(projects, { withFileTypes: true }); } catch { return false; }
  for (const folder of folders) {
    if (!folder.isDirectory()) continue;
    try {
      await fs.promises.access(path.join(projects, folder.name, sessionId + '.jsonl'));
      return true;
    } catch {}
  }
  return false;
}

module.exports = { claudeSpec, claudeArgs, claudeLaunch, claudeTranscriptExists, claudeHome, claudeName, claudePrompt, models, efforts, modes };
