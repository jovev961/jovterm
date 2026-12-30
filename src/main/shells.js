'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { system, encodeScript } = require('./util');

// Shell profiles per platform. The renderer keeps the same ids and labels in chrome.js (`profileCatalogs`),
// so saved profiles validate before the main process answers.
const catalogs = {
  win32: { powershell: 'PowerShell', cmd: 'Command Prompt', wsl: 'WSL' },
  posix: { shell: 'Login Shell', zsh: 'zsh', bash: 'bash', fish: 'fish', nu: 'Nushell', pwsh: 'PowerShell' },
};
const posixShells = ['zsh', 'bash', 'fish', 'nu', 'pwsh'];
// Folders searched for shells, newest installs first: Homebrew on Apple silicon and Intel, then the system.
const searchDirectories = ['/opt/homebrew/bin', '/usr/local/bin', '/bin', '/usr/bin'];
const integration = path.join(__dirname, '..', '..', 'shell-integration');

// PowerShell reports its folder with OSC 9;9 on Windows and OSC 7 elsewhere, after its own prompt is drawn.
// It also marks its commands (OSC 133): the end of the last one with its exit code (D), the start of the
// prompt (A) and, at the end of the prompt text, where input begins (B). `$?` is read first, before
// anything else runs, and $LASTEXITCODE is put back so the user's prompt does not change it. A failed
// command reports $LASTEXITCODE only when it changed (a program ran); a failed cmdlet reports 1.
function powershellPrompt(report) {
  return '$global:JovTermOriginalPrompt = $function:prompt; $global:JovTermLastCode = $global:LASTEXITCODE; ' +
    'function global:prompt { ' +
    '$jovOk = $?; $jovCode = $global:LASTEXITCODE; ' +
    '$jovExit = if ($jovOk) { 0 } elseif ($jovCode -is [int] -and $jovCode -ne 0 -and $jovCode -ne $global:JovTermLastCode) { $jovCode } else { 1 }; ' +
    '$global:JovTermLastCode = $jovCode; ' +
    '[Console]::Write([string][char]27 + "]133;D;" + $jovExit + [char]7 + [char]27 + "]133;A" + [char]7); ' +
    '$text = & $global:JovTermOriginalPrompt; ' +
    'if ($PWD.Provider.Name -eq "FileSystem") { ' + report + ' }; ' +
    '$global:LASTEXITCODE = $jovCode; ' +
    '(-join $text) + [char]27 + "]133;B" + [char]7 }';
}
// cmd's PROMPT: the end of the last command (OSC 133;D, without an exit code, which a prompt cannot show),
// the start of the prompt (A), the folder (OSC 9;9), the user's prompt, then where input begins (B).
function cmdPrompt(prompt) {
  return '$e]133;D$e\\$e]133;A$e\\$e]9;9;$P$e\\' + (prompt || '$P$G') + '$e]133;B$e\\';
}
const windowsReport = '[Console]::Write(([string][char]27 + "]9;9;" + $PWD.ProviderPath + [char]7))';
const posixReport = '[Console]::Write(([string][char]27 + "]7;file://" + [System.Net.Dns]::GetHostName() + ' +
  '(($PWD.ProviderPath -split "/" | ForEach-Object { [Uri]::EscapeDataString($_) }) -join "/") + [char]7))';

const windowsProfiles = {
  powershell: [path.join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoLogo', '-NoExit', '-Command', powershellPrompt(windowsReport)]],
  cmd: [path.join(system, 'System32/cmd.exe'), []],
  wsl: [path.join(system, 'System32/wsl.exe'), []],
};

function catalog(platform = process.platform) {
  return platform === 'win32' ? catalogs.win32 : catalogs.posix;
}

function defaultProfile(platform = process.platform) {
  return platform === 'win32' ? 'powershell' : 'shell';
}

function executable(file, access = fs.accessSync) {
  try {
    access(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// The shell a profile runs, for shells named by their file: zsh, bash, fish, nu or pwsh.
function family(exe) {
  const name = path.posix.basename(String(exe || '')).replace(/-\d[\d.]*$/, '');
  return posixShells.includes(name) ? name : 'sh';
}

// Finds the installed shells once. `system` overrides the file system, environment and user for tests.
function detectPosix({ env = process.env, access = fs.accessSync, readFile = fs.readFileSync, user = safeUser() } = {}) {
  let listed = [];
  try {
    listed = readFile('/etc/shells', 'utf8').split('\n').map(line => line.trim()).filter(line => line.startsWith('/'));
  } catch {}
  const login = [env.SHELL, user?.shell, '/bin/zsh', '/bin/bash', '/bin/sh']
    .find(file => typeof file === 'string' && path.posix.isAbsolute(file) && executable(file, access));
  const found = { shell: { exe: login, label: catalogs.posix.shell + ' (' + path.posix.basename(login) + ')' } };
  for (const name of posixShells) {
    // The login shell's own copy comes first, so "zsh" and the login shell are the same program.
    const candidates = [
      ...(family(login) === name ? [login] : []),
      ...searchDirectories.map(directory => path.posix.join(directory, name)),
      ...listed.filter(file => path.posix.basename(file) === name),
    ];
    const exe = candidates.find(file => executable(file, access));
    if (exe) found[name] = { exe, label: catalogs.posix[name] };
  }
  return found;
}

function safeUser() {
  try { return os.userInfo(); } catch { return undefined; }
}

let detected;
// Installed profiles as { id: { exe, label } }. Windows profiles ship with the system.
function detect(platform = process.platform) {
  if (platform === 'win32') {
    return Object.fromEntries(Object.entries(windowsProfiles).map(([id, [exe]]) => [id, { exe, label: catalogs.win32[id] }]));
  }
  detected ??= detectPosix();
  return detected;
}

// How an interactive POSIX shell starts, with the hooks that report its folder (OSC 7) at each prompt.
// The user's own startup files still run; nothing in their home folder changes.
function posixLaunch(exe, env = process.env, directory = integration) {
  switch (family(exe)) {
    case 'zsh': {
      // zsh reads startup files from ZDOTDIR. The JovTerm copy restores the user's ZDOTDIR first.
      const extra = { ZDOTDIR: path.posix.join(directory, 'zsh') };
      if (env.ZDOTDIR !== undefined) extra.JOVTERM_ZDOTDIR = env.ZDOTDIR;
      return { args: ['-l'], env: extra };
    }
    case 'bash':
      // A login bash ignores --rcfile, so the JovTerm file reads the login files itself.
      return { args: ['--rcfile', path.posix.join(directory, 'bash', 'jovterm.bash'), '-i'], env: {} };
    case 'fish':
      return {
        // The folder (OSC 7) and command marks (OSC 133): A at each prompt, C before a command runs,
        // D with its exit status after it ends.
        args: ['-l', '--init-command', 'function __jovterm_osc7 --on-event fish_prompt; ' +
          'printf "\\e]7;file://%s%s\\a" (prompt_hostname) (string escape --style=url -- $PWD | string replace -a %2F /); ' +
          'printf "\\e]133;A\\a"; end; ' +
          'function __jovterm_preexec --on-event fish_preexec; printf "\\e]133;C\\a"; end; ' +
          'function __jovterm_postexec --on-event fish_postexec; printf "\\e]133;D;%s\\a" $status; end'],
        env: {},
      };
    case 'pwsh':
      return { args: ['-NoLogo', '-NoExit', '-Command', powershellPrompt(posixReport)], env: {} };
    default:
      // Nushell reports its folder by default. Other shells start as login shells without reports.
      return { args: ['-l'], env: {} };
  }
}

// A project's versions and variables (toolchains.js) for one shell. The shell starts with them, and sets them again
// after its startup files, which may choose another version. They travel as data in JOVTERM_PROJECT, one NAME=value
// a line with PATH holding only the folders that go first, so no value is ever read as code.
const projectReaders = {
  pwsh: 'if ($env:JOVTERM_PROJECT) { foreach ($jovLine in $env:JOVTERM_PROJECT -split "`n") { $jovName, $jovValue = $jovLine -split "=", 2; ' +
    'if ($jovName -eq "PATH") { $jovJoin = [IO.Path]::PathSeparator; if (-not ($env:PATH + $jovJoin).StartsWith($jovValue + $jovJoin)) { $env:PATH = $jovValue + $jovJoin + $env:PATH } } ' +
    'elseif ($jovName) { [Environment]::SetEnvironmentVariable($jovName, $jovValue) } }; Remove-Item Env:JOVTERM_PROJECT; Remove-Variable jovLine, jovName, jovValue, jovJoin -ErrorAction SilentlyContinue }; ',
  fish: 'if set -q JOVTERM_PROJECT; for line in (string split \\n -- $JOVTERM_PROJECT); set -l pair (string split -m 1 = -- $line); ' +
    'if test "$pair[1]" = PATH; set -gx PATH (string split : -- $pair[2]) $PATH; else if test -n "$pair[1]"; set -gx $pair[1] "$pair[2]"; end; end; set -e JOVTERM_PROJECT; end; ',
  nu: 'let jov = ($env.JOVTERM_PROJECT | lines | parse --regex \'^(?<name>[^=]+)=(?<value>.*)$\'); ' +
    'load-env ($jov | where name != "PATH" | reduce --fold {} {|it, all| $all | upsert $it.name $it.value }); ' +
    '$env.PATH = (($jov | where name == "PATH" | get value | each {|it| $it | split row (char esep) } | flatten) ++ $env.PATH | uniq); hide-env JOVTERM_PROJECT; ',
};

// cmd has no startup file of its own, but its AutoRun command can change the environment. Its values go through
// variables too, because text on its command line would be read again. A value with a quote, or a line longer than cmd
// takes, is left as the shell already has it.
function cmdProject({ variables, folders }, env) {
  const extra = {};
  let line = '';
  let length = 0;
  const set = (name, value, tail = '') => {
    const key = 'JOVTERM_P' + (Object.keys(extra).length + 1);
    if (value.includes('"') || (length += name.length + value.length + tail.length + 40) > 6000) return;
    extra[key] = value;
    line += `set "${name}=%${key}%${tail && '%PATH%'}"&set "${key}="&`;
  };
  const search = env[Object.keys(env).find(name => name.toLowerCase() === 'path')] || '';
  if (folders.length && !search.includes('"')) set('PATH', folders.join(';') + ';', search || ' ');
  for (const { name, value } of variables) if (value) set(name, value);
  return { env: extra, line };
}

function withProject(exe, args, extra, project, { command = false, platform = process.platform, env = process.env, directory = integration } = {}) {
  const lines = [...(project.folders.length ? ['PATH=' + project.folders.join(platform === 'win32' ? ';' : ':')] : []), ...project.variables.map(({ name, value }) => name + '=' + value)];
  if (!lines.length) return [exe, args, extra];
  const data = { ...extra, JOVTERM_PROJECT: lines.join('\n') };
  if (platform === 'win32') {
    if (/[\\/]cmd\.exe$/i.test(exe)) {
      const { env: values, line } = cmdProject(project, env);
      if (!line) return [exe, args, extra];
      // /s strips the first and last quote and keeps everything between them as it is.
      return [exe, command ? args.replace('/s /c "', () => '/s /c "' + line) : '/s /k "' + line.slice(0, -1) + '"', { ...extra, ...values }];
    }
    return [exe, projectScript(args, projectReaders.pwsh), data];
  }
  const kind = family(exe);
  if (kind === 'pwsh') return [exe, projectScript(args, projectReaders.pwsh), data];
  if (kind === 'fish') return [exe, args.map((word, index) => ['-c', '--init-command'].includes(args[index - 1]) ? projectReaders.fish + word : word), data];
  if (kind === 'nu') return [exe, command ? args.map((word, index) => args[index - 1] === '-c' ? projectReaders.nu + word : word) : [...args, '-e', projectReaders.nu], data];
  if (command) {
    // The path is fixed and goes in as a quoted word; a new line lets the shell read its aliases before the command.
    const file = "'" + path.posix.join(directory, 'project.sh').replaceAll("'", "'\\''") + "'";
    return [exe, args.map((word, index) => args[index - 1] === '-c' ? '. ' + file + '\n' + word : word), data];
  }
  if (kind !== 'sh') return [exe, args, data];
  // dash, ash and ksh read the file named by ENV when they start interactively.
  return [exe, args, { ...data, JOVTERM_INTEGRATION: directory, ...(env.ENV ? { JOVTERM_ENV: env.ENV } : {}), ENV: path.posix.join(directory, 'sh', 'env.sh') }];
}

// PowerShell takes its script as text after -Command, or encoded for a saved command.
function projectScript(args, reader) {
  return args.map((word, index) => args[index - 1] === '-Command' ? reader + word
    : args[index - 1] === '-EncodedCommand' ? encodeScript(reader + Buffer.from(word, 'base64').toString('utf16le')) : word);
}

// Resolves a profile id to [executable, args, extra environment]. Throws for a shell that is not installed.
function resolve(profile, platform = process.platform) {
  if (platform === 'win32') {
    if (!Object.hasOwn(windowsProfiles, profile)) throw new Error('Unknown shell profile.');
    return [...windowsProfiles[profile], {}];
  }
  if (!Object.hasOwn(catalogs.posix, profile)) throw new Error('Unknown shell profile.');
  const entry = detect(platform)[profile];
  if (!entry) throw new Error(catalogs.posix[profile] + ' is not installed.');
  const { args, env } = posixLaunch(entry.exe);
  return [entry.exe, args, env];
}

module.exports = { catalog, catalogs, cmdPrompt, defaultProfile, detect, detectPosix, family, posixLaunch, resolve, withProject, windowsProfiles, integration };
