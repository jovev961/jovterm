'use strict';
const path = require('node:path');
const { errorText, isId, localChildPath } = require('./util');
const { readContent, previewLimit, imageLimit } = require('./file-content');
const { createLocalCopies, newBudget, checkCancel } = require('./local-copies');
const { extractTar } = require('./tar-stream');
const registerContainerEdits = require('./container-edit');

// Browses and reads files inside a running container: one `docker exec … sh -c <helper>` per call. Copies to this PC
// go through `docker cp`; changes in the container are container-edit.js.
// `exec` is the Docker block's CLI runner, so the engine can be this PC's, a context's or an SSH host's.
const listLimit = 10000;
const copyLimit = 8;
// What readContent asks for first, to tell encodings and binary files apart.
const headLimit = 8192;
// readContent starts a UTF-16 tail on an even offset, one byte earlier when the size is odd.
const tailLimit = previewLimit + 1;
const S_IFMT = 0o170000;
const S_IFDIR = 0o040000;
const S_IFREG = 0o100000;
const S_IFLNK = 0o120000;
const containerPattern = /^[a-z0-9][a-z0-9_.-]{0,127}$/i;
const controlPattern = /[\x00-\x1f\x7f]/;
// The kernel's files: many show size 0, and writing one changes the system.
const systemPath = /^\/(?:proc|sys|dev)\//;

// The script that runs in the container, for dash, bash and busybox ash with GNU or busybox tools. It is a
// constant; arguments follow it. One line, since on an SSH host the command cannot carry line breaks.
// The first word of the reply is a state (missing, denied, notdir, special, notool) or starts a result:
//   list DIR MAX             dir PATH / parent MODE MTIME / then one `MODE SIZE MTIME ./NAME` per line
//   read FILE WHOLE HEAD TAIL  file SIZE MTIME MODE / then the bytes: everything up to WHOLE, or both ends
//   inspect PATH             file or folder
// Modes are hexadecimal (`stat -c %f`), times are seconds. The listing's first record is the folder itself,
// which proves that find and stat work here. stat ends a record with a line break and cannot escape one in a
// name, so find leaves such names out: they could otherwise forge a record.
const helper = [
  'LC_ALL=C; export LC_ALL; op=$1; shift;',
  'need() { for t do command -v "$t" >/dev/null 2>&1 || { printf "notool %s\\n" "$t"; exit 0; }; done; };',
  'gone() { case $(stat -L -- "$1" 2>&1 >/dev/null) in *"Permission denied") echo denied ;; *) echo missing ;; esac; exit 0; };',
  'case $op in',
  'list) need find stat head;',
  'dir=$1; if [ -z "$dir" ]; then dir=$(pwd -P); fi;',
  'if [ ! -e "$dir" ]; then gone "$dir"; fi;',
  'if [ ! -d "$dir" ]; then echo notdir; exit 0; fi;',
  // Listing `.` after cd also works for a folder reached through a link, and no name can start with a dash.
  'cd -- "$dir" >/dev/null 2>&1 || { echo denied; exit 0; };',
  'if [ ! -r . ]; then echo denied; exit 0; fi;',
  'up=${dir%/*}; info=; if [ "$dir" != / ]; then info=$(stat -L -c "%f %Y" -- "${up:-/}" 2>/dev/null); fi;',
  'printf "dir %s\\nparent %s\\n" "$dir" "$info";',
  'nl=$(printf "\\n_"); nl=${nl%_};',
  'find . -maxdepth 1 ! -name "*$nl*" -exec stat -c "%f %s %Y %n" {} + 2>/dev/null | head -n "$2" ;;',
  'read) need stat head tail;',
  'if [ ! -e "$1" ]; then gone "$1"; fi;',
  // Reading a device or a FIFO could block or never end.
  'if [ ! -f "$1" ]; then echo special; exit 0; fi;',
  'if [ ! -r "$1" ]; then echo denied; exit 0; fi;',
  'info=$(stat -L -c "%s %Y %f" -- "$1" 2>/dev/null);',
  'if [ -z "$info" ]; then echo notool stat; exit 0; fi;',
  'size=${info%% *}; printf "file %s\\n" "$info";',
  // Kernel files in /proc report size 0, and some block when read; they show as empty.
  'if [ "$size" -gt 0 ]; then',
  'if [ "$size" -le "$2" ]; then head -c "$2" -- "$1";',
  'else head -c "$3" -- "$1"; if [ "$4" -gt 0 ]; then tail -c "$4" -- "$1"; fi; fi; fi ;;',
  'inspect) if [ -d "$1" ]; then echo folder; elif [ -f "$1" ]; then echo file;',
  'elif [ -e "$1" ]; then echo special; else gone "$1"; fi ;;',
  '*) exit 2 ;;',
  'esac',
].join(' ');

const trimPath = value => value.replace(/\/+$/, '') || '/';

// An absolute, normalized POSIX path: no `.` or `..` segments, no control characters.
function isContainerPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 4096 || controlPattern.test(value)) return false;
  const trimmed = trimPath(value);
  return path.posix.normalize(trimmed) === trimmed;
}

function checkPath(value) {
  if (!isContainerPath(value)) throw new Error('Choose an absolute path in the container.');
  return trimPath(value);
}

function checkContainer(value) {
  if (typeof value !== 'string' || !containerPattern.test(value)) throw new Error('Choose a valid container.');
  return value;
}

function compareEntries(a, b) {
  return Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
}

// Turns a helper state into an error, or returns nothing when `line` is not one. `what` is File or Folder.
function stateError(line, target, what) {
  if (line === 'missing') {
    return new Error(target ? 'No ' + what + ' named ' + target + ' was found in the container.' : 'The container’s working folder no longer exists.');
  }
  if (line === 'denied') return new Error('The container’s user has no permission to read ' + (target || 'the working folder') + '.');
  if (line === 'notdir') return new Error(target + ' is not a folder.');
  if (line === 'special') return new Error('Choose a regular file.');
  const tool = /^notool ([a-z]+)$/.exec(line)?.[1];
  if (tool) return new Error('The container has no usable “' + tool + '” command, which JovTerm needs to show its files.');
}

const unexpected = () => new Error('The container returned an unexpected reply.');

// Reads the reply of `list`. `requested` is null for the container's working folder, which the reply names.
function parseList(text, requested = null, limit = listLimit) {
  const lines = String(text).split('\n');
  const failure = stateError(lines[0], requested, 'folder');
  if (failure) throw failure;
  const directory = lines[0].startsWith('dir ') ? lines[0].slice(4) : '';
  const above = /^parent (?:([0-9a-f]{1,8}) (-?\d{1,15}))?$/.exec(lines[1] ?? '');
  if (!isContainerPath(directory) || !above) throw unexpected();
  const records = lines.slice(2).filter(Boolean);
  if (!/^[0-9a-f]{1,8} \d+ -?\d+ \.$/.test(records.shift() ?? '')) {
    throw new Error('The container’s “find” and “stat” commands cannot list files the way JovTerm needs.');
  }
  const entries = [];
  for (const record of records.slice(0, limit)) {
    const match = /^([0-9a-f]{1,8}) (\d{1,20}) (-?\d{1,15}) \.\/([^/]+)$/.exec(record);
    // A name with a control character could not be opened: paths with one are refused.
    if (!match || controlPattern.test(match[4])) continue;
    const mode = Number.parseInt(match[1], 16);
    const format = mode & S_IFMT;
    if (format !== S_IFDIR && format !== S_IFREG && format !== S_IFLNK) continue;
    const name = match[4];
    entries.push({
      name, directory: format === S_IFDIR, link: format === S_IFLNK,
      size: format === S_IFDIR ? null : Number(match[2]), mtime: Number(match[3]) * 1000, mode, hidden: name.startsWith('.'),
    });
  }
  const target = trimPath(directory);
  return {
    directory: target, root: '/', parent: target === '/' ? null : path.posix.dirname(target),
    parentMtime: above[2] ? Number(above[2]) * 1000 : null, parentMode: above[1] ? Number.parseInt(above[1], 16) : null,
    entries: entries.sort(compareEntries), truncated: records.length > limit,
  };
}

// Reads the reply of `read`: the file's data and `read(buffer, position)` over the bytes that arrived. `front`
// is how many of them come from the start of a file above `whole`; the rest are its end.
function parseRead(reply, target, { whole = imageLimit, front = previewLimit, back = 0 } = {}) {
  const end = reply.indexOf(10);
  const line = reply.subarray(0, end < 0 ? reply.length : end).toString('utf8');
  const failure = stateError(line, target, 'file');
  if (failure) throw failure;
  const match = /^file (\d{1,16}) (-?\d{1,15}) ([0-9a-f]{1,8})$/.exec(line);
  if (!match || end < 0) throw unexpected();
  const size = Number(match[1]);
  const body = reply.subarray(end + 1);
  const chunks = size <= whole ? [{ position: 0, data: body }]
    : [{ position: 0, data: body.subarray(0, front) }, { position: size - back, data: body.subarray(front) }];
  return {
    size, mtime: Number(match[2]) * 1000, mode: Number.parseInt(match[3], 16),
    // The file may have shrunk since its size was read, so a read can come back short.
    async read(buffer, position) {
      const chunk = chunks.find(item => position >= item.position && position < item.position + item.data.length);
      return chunk ? chunk.data.copy(buffer, 0, position - chunk.position) : 0;
    },
  };
}

// Maps a failed `docker exec` to a message, with a code for what the block shows as a state. Errors that
// already carry a code (NODAEMON, NODOCKER, NOCONTEXT…) pass through.
function containerFileError(error, container) {
  if (/^(?:NO[A-Z]+|STOPPED): /.test(error?.message || '')) return error;
  const name = /^[0-9a-f]{64}$/i.test(container) ? container.slice(0, 12) : container;
  // Some Docker versions print a runtime failure on standard output.
  const output = error?.stderr ? '' : String(error?.stdout || '').slice(0, 2000);
  const text = /OCI runtime/i.test(output) ? errorText({ stderr: output }) : errorText(error, 'The container could not complete the request.');
  if (error?.killed) return new Error('The container did not answer in time.');
  // Node's message for a command that failed without a word repeats the whole script.
  if (/^Command failed: /.test(text)) return new Error('The container could not complete the request.');
  if (/no such container/i.test(text)) return new Error('NOCONTAINER: The container ' + name + ' no longer exists.');
  if (/container \S+ is not running/i.test(text)) return new Error('STOPPED: The container ' + name + ' is not running. Start it to browse its files.');
  if (/container \S+ is paused/i.test(text)) return new Error('STOPPED: The container ' + name + ' is paused. Unpause it to browse its files.');
  if (/container \S+ is restarting/i.test(text)) return new Error('STOPPED: The container ' + name + ' is restarting. Try again when it is running.');
  // runc: exec: "sh": executable file not found in $PATH, or stat sh: no such file; crun: executable file `sh` not found.
  if (/exec: "(?:\/bin\/)?sh":|executable file [`'"]?(?:\/bin\/)?sh[`'"]? not found|exec (?:\/usr)?\/bin\/sh: /i.test(text)) {
    return new Error('NOSHELL: The image of ' + name + ' has no shell, so its files cannot be listed.');
  }
  return new Error(text);
}

module.exports = function registerContainerFiles({ handle, exec, open, grants, confirm }) {
  const { placeLocal, localTarget } = createLocalCopies({ grants, confirm });
  // Running copies by the id the block chose for them.
  const copies = new Map();

  // A text to save goes to the script's standard input, which docker exec passes on with -i.
  async function runScript(target, container, script, args, options) {
    try {
      return (await exec(target, ['exec', ...(options?.input ? ['-i'] : []), container, 'sh', '-c', script, 'jovterm', ...args], { timeout: 20000, fallback: 'The container could not complete the request.', ...options })).stdout;
    } catch (error) {
      throw containerFileError(error, container);
    }
  }
  const run = (target, container, args, options) => runScript(target, container, helper, args, options);
  registerContainerEdits({ handle, run: runScript, confirm, checkContainer, checkPath });

  handle('container:list', async (target, container, directory) => {
    checkContainer(container);
    const requested = directory == null || directory === '' ? null : checkPath(directory);
    // One record more than the limit shows that there are more, and one is the folder itself.
    const stdout = await run(target, container, ['list', requested ?? '', String(listLimit + 2)], { maxBuffer: 8 * 1024 * 1024 });
    return parseList(stdout, requested);
  });

  handle('container:read', async (target, container, filename, tail) => {
    checkContainer(container);
    const file = checkPath(filename);
    const limits = tail === true ? { whole: imageLimit, front: headLimit, back: tailLimit } : { whole: imageLimit, front: previewLimit, back: 0 };
    const stdout = await run(target, container, ['read', file, String(limits.whole), String(limits.front), String(limits.back)], {
      timeout: 60000, maxBuffer: imageLimit + 4096, encoding: 'buffer',
    });
    const { size, mtime, mode, read } = parseRead(stdout, file, limits);
    const base = { name: path.posix.basename(file), path: file, size, mtime, revision: [size, mtime / 1000, mode].join(':') };
    const result = await readContent(base, read, tail === true, path.posix.extname);
    return result.editable && systemPath.test(file) ? { ...result, editable: false, readOnly: 'system' } : result;
  });

  // Whether a path is a file or a folder, without reading it.
  handle('container:inspect', async (target, container, filename) => {
    checkContainer(container);
    const file = checkPath(filename);
    const kind = String(await run(target, container, ['inspect', file])).trim();
    if (kind === 'file' || kind === 'folder') return { kind, path: file };
    if (kind === 'special') throw new Error('Choose a regular file or a folder.');
    throw stateError(kind, file, 'file or folder') || unexpected();
  });
  // Copies a file or folder into a granted folder on this PC, unpacked from the tar stream of `docker cp`. Returns
  // { path, left }, where `left` counts the links and devices inside that were left out, or null when skipped.
  handle('container:download', async (target, copy, container, filename, directory) => {
    checkContainer(container);
    const source = checkPath(filename);
    if (source === '/') throw new Error('Choose an item inside a folder.');
    if (!isId(copy)) throw new Error('Invalid copy request.');
    if (copies.has(copy)) throw new Error('A copy is already running in this block.');
    if (copies.size >= copyLimit) throw new Error('Too many copies are running. Wait for one to finish.');
    const budget = newBudget();
    copies.set(copy, budget);
    try {
      const local = localChildPath(await localTarget(directory), path.posix.basename(source));
      const kind = String(await run(target, container, ['inspect', source])).trim();
      checkCancel(budget);
      if (kind !== 'file' && kind !== 'folder') throw (kind !== 'special' && stateError(kind, source, 'file or folder')) || new Error('Only files and folders can be copied.');
      let left = 0;
      const placed = await placeLocal(local, { file: kind === 'file' }, budget, async written => {
        checkCancel(budget);
        const output = await open(target, ['cp', container + ':' + source, '-'], 'Docker could not copy ' + path.posix.basename(source) + '.');
        budget.stop = () => output.destroy(new Error('The copy was cancelled.'));
        try {
          const result = await extractTar(output, { target: written, budget });
          if (result.kind !== kind) throw new Error(path.posix.basename(source) + ' changed while it was copied. Try again.');
          left = result.skipped;
        } catch (error) {
          checkCancel(budget);
          throw containerFileError(error, container);
        } finally { output.destroy(); }
      });
      return placed && { path: placed, left };
    } finally { copies.delete(copy); }
  });
  function cancel(budget) {
    budget.cancelled = true;
    budget.stop?.();
  }
  handle('container:cancel', copy => {
    const budget = isId(copy) ? copies.get(copy) : undefined;
    if (budget) cancel(budget);
    return Boolean(budget);
  });
  // The page is gone: also stops a copy that has not started its command yet.
  return { stopAll() { for (const budget of copies.values()) cancel(budget); } };
};
Object.assign(module.exports, { helper, listLimit, isContainerPath, checkContainer, parseList, parseRead, containerFileError });
