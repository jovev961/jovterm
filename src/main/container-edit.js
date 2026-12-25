'use strict';
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { encodeText, editLimit } = require('./file-content');

// Changes files inside a running container: save, create, rename, delete. Like the reading helper this is one
// constant script per call, `docker exec -i … sh -c <editHelper> jovterm <op> …`; paths and names are arguments and
// a saved text arrives on standard input, never in the script. One line, for hosts reached over SSH.
//
// Saving never leaves a file half written. The text goes to a temporary file first and only counts when it was
// written without an error and every byte arrived; the file must still be the one that was opened; then the temporary
// file takes its place. When that is not possible (a bind-mounted file, a folder without write permission, hard links,
// an owner that cannot be kept) the file is written in place, and should that fail halfway, the temporary file with the
// whole text stays and is named.
//
// The first word of the reply is `saved SIZE MTIME MODE layer|volume`, `done`, or why nothing was done.
// `true > file` and not `: > file`: a failed redirection of a special builtin ends a POSIX shell.
const editHelper = [
  'exec 2>/dev/null; LC_ALL=C; export LC_ALL; op=$1; shift; nl=$(printf "\\n_"); nl=${nl%_};',
  'say() { printf "%s\\n" "$*"; exit 0; };',
  'need() { for t do command -v "$t" >/dev/null || say notool "$t"; done; };',
  'gone() { case $(stat -L -- "$1" 2>&1 >/dev/null) in *"Permission denied") say denied ;; *) say missing ;; esac; };',
  // The real folder of a path in `d`, and the path in it in `p`: the last part itself may be a link. The `_` keeps a
  // line break at the end of a name, which $(…) would drop, and with it the item meant.
  'place() { d=$(cd -- "${1%/*}/" && pwd -P && echo _) || { [ ! -e "${1%/*}/" ] || say denied; gone "${1%/*}/"; }; d=${d%_}; d=${d%"$nl"}; p=${d%/}/${1##*/}; };',
  // `over` is set when a mount holds `p` that outlives the container: not one in memory, and not the hosts, hostname
  // and resolv.conf that Docker writes itself. The last mount listed is the one in use. `under` is set when `p` is a
  // mount point or has one inside, and when the mounts cannot be read. Mount paths are escaped as \040, which %b only
  // reads safely as \0040: a digit may follow.
  String.raw`mounts() { m=$(sed "s/\\\\\([0-7][0-7][0-7]\)/\\\\0\1/g" /proc/self/mountinfo | { over=; under=1; first=1; inside=;`,
  'while read -r a b c r m z; do [ -z "$first" ] || under=; first=; m=$(printf "%b_" "$m"); m=${m%_};',
  'if [ "$m" != / ]; then case $p in "$m"|"$m"/*) over=1; case "$r $z" in */containers/*/hosts\\ *|*/containers/*/hostname\\ *|*/containers/*/resolv.conf\\ *|*" - tmpfs "*) over= ;; esac ;; esac; fi;',
  'case $m in "$p"|"$p"/*) inside=1 ;; esac; done; echo "$over:$under$inside"; }); over=${m%:*}; under=${m#*:}; };',
  'case $op in',
  'write) need stat cat cp mv rm wc sed; f=$1; want=$2; bytes=$3; id=$4;',
  '[ -e "$f" ] || gone "$f"; [ -f "$f" ] || say special;',
  // A link keeps pointing to the file, which is what gets saved.
  'if [ -L "$f" ]; then need readlink; f=$(readlink -f -- "$f" && echo _) || say missing; f=${f%_}; f=${f%"$nl"}; fi; place "$f"; f=$p;',
  'case $f in /proc/*|/sys/*|/dev/*) say system ;; esac;',
  '[ -w "$f" ] || say denied;',
  'now() { stat -c "%s:%Y:%f" -- "$f"; }; count() { n=$(wc -c < "$1"); n=${n##* }; [ "$n" = "$bytes" ]; };',
  '[ "$(now)" = "$want" ] || say changed; mode=$(stat -c %a -- "$f"); mounts;',
  'umask 077; n=.jovterm-$id.tmp; t=${d%/}/$n; beside=1;',
  '{ cp -p -- "$f" "$t" && true > "$t"; } || { rm -f -- "$t"; beside=;',
  'for x in "${TMPDIR:-/tmp}" /tmp /var/tmp; do t=${x%/}/$n; true > "$t" && break; t=; done; };',
  '[ -n "$t" ] || say nostage;',
  '{ cat > "$t" && count "$t"; } || { rm -f -- "$t"; say short; };',
  '[ "$(now)" = "$want" ] || { rm -f -- "$t"; say changed; };',
  'trap "" HUP INT TERM;',
  // Writing drops set-user-ID and set-group-ID; the owner can put them back.
  'remode() { [ "$(stat -c %a -- "$1")" = "$mode" ] || chmod "$mode" -- "$1"; };',
  // Owner, group, mode and one link: only then the new file can stand in for the old one.
  'kept() { [ "$(stat -c "%u %g %f %h" -- "$f")" = "$(stat -c "%u %g %f %h" -- "$t")" ]; };',
  // The revision is read before anyone else can write to the new file: a rename keeps it.
  'if [ -n "$beside" ] && { remode "$t"; kept; } && s=$(stat -c "%s %Y %f" -- "$t") && mv -f -- "$t" "$f"; then :;',
  // Opening the file to append shows whether it can be written, without changing it.
  'else true >> "$f" || { rm -f -- "$t"; say locked; };',
  '{ cat "$t" > "$f" && count "$f"; } || say partial "$t"; remode "$f"; s=$(stat -c "%s %Y %f" -- "$f"); rm -f -- "$t"; fi;',
  'if [ -n "$over" ]; then say saved "$s" volume; fi; say saved "$s" layer ;;',
  'create) need mkdir; place "$1"; if [ -e "$p" ] || [ -L "$p" ]; then say exists; fi; [ -w "$d" ] || say denied;',
  'if [ "$2" = folder ]; then mkdir -- "$p" || say failed; else ( set -C; : > "$p" ) || say failed; fi; say done ;;',
  'rename) need mv sed; place "$1"; if [ ! -e "$p" ] && [ ! -L "$p" ]; then gone "$1"; fi; q=${d%/}/$2;',
  'if [ -e "$q" ] || [ -L "$q" ]; then say exists; fi; [ -w "$d" ] || say denied;',
  'mounts; [ -z "$under" ] || say mount; mv -- "$p" "$q" || say failed; say done ;;',
  'delete) need rm sed; place "$1"; if [ ! -e "$p" ] && [ ! -L "$p" ]; then gone "$1"; fi; [ -w "$d" ] || say denied;',
  // Deleting through a mount would empty a volume, or a folder of the host.
  'mounts; [ -z "$under" ] || say mount; rm -rf -- "$p"; if [ -e "$p" ] || [ -L "$p" ]; then say left; fi; say done ;;',
  '*) exit 2 ;;',
  'esac',
].join(' ');

const controlPattern = /[\x00-\x1f\x7f]/;

function checkName(value) {
  if (typeof value !== 'string' || !value.trim() || value === '.' || value === '..' || /\//.test(value) || controlPattern.test(value) || Buffer.byteLength(value) > 255) {
    throw new Error('Enter a name without a slash.');
  }
  return value;
}

// The revision of a file as the reading side hands it out (`size:mtime:mode`, the mode in decimal), as stat prints it.
function statRevision(revision) {
  const match = /^(\d{1,16}):(-?\d{1,15}):(\d{1,10})$/.exec(revision);
  if (!match) throw new Error('Invalid editor save.');
  return match[1] + ':' + match[2] + ':' + Number(match[3]).toString(16);
}

function editError(reply, target) {
  const [word, ...rest] = reply.split(' ');
  if (word === 'missing') return 'No file or folder named ' + target + ' was found in the container.';
  if (word === 'denied') return 'The container’s user has no permission to change ' + target + '.';
  if (word === 'special') return 'Choose a regular file.';
  if (word === 'system') return 'Files in /proc, /sys and /dev belong to the system and are not changed here.';
  if (word === 'locked') return target + ' cannot be written. It may be on a read-only volume. Nothing was changed.';
  if (word === 'nostage') return 'The file was not saved: the container has no folder for a temporary file. Its disk may be read only.';
  if (word === 'changed') return 'The file changed in the container. Copy your edits before reloading.';
  if (word === 'short') return 'The file was not saved: the text did not arrive whole, or the container’s disk is full.';
  if (word === 'partial') return 'The file could not be written completely. Your whole text is in ' + rest.join(' ') + ' in the container.';
  if (word === 'exists') return 'An item with that name already exists.';
  if (word === 'mount') return target + ' is a mounted volume or holds one, so it is not changed here.';
  if (word === 'left') return 'Not everything in ' + target + ' could be deleted.';
  if (word === 'failed') return 'The container could not change ' + target + '. Its disk may be full or read only, or its user may not change this item.';
  if (word === 'notool') return 'The container has no usable “' + rest.join(' ') + '” command, which JovTerm needs to change its files.';
  return 'The container returned an unexpected reply.';
}

// `run(target, container, script, args, options)` runs a script in the container and returns what it prints.
module.exports = function registerContainerEdits({ handle, run, confirm, checkContainer, checkPath }) {
  const edit = async (target, container, args, options) => String(await run(target, container, editHelper, args, options)).trim();

  function checkItem(filename) {
    const file = checkPath(filename);
    if (file === '/') throw new Error('Choose an item inside a folder.');
    return file;
  }

  async function change(target, container, args) {
    const reply = await edit(target, container, args, { timeout: 60000 });
    if (reply !== 'done') throw new Error(editError(reply, args[1]));
    return true;
  }

  // Saves a text over the file that was opened. `kept` says whether the change outlives the container.
  handle('container:write', async (target, container, filename, text, revision, encoding) => {
    checkContainer(container);
    const file = checkItem(filename);
    const input = encodeText(text, revision, encoding);
    const size = Number(revision.split(':')[0]);
    if (size > editLimit) throw new Error('Choose a regular file up to 1 MiB.');
    const id = randomUUID();
    const reply = await edit(target, container, ['write', file, statRevision(revision), String(input.length), id], { input, timeout: 60000 }).catch(error => {
      // A code says the container could not be reached. Anything else may have ended a save that was under way.
      if (/^(?:NO[A-Z]+|STOPPED): /.test(error.message)) throw error;
      throw new Error(error.message + ' The file may have been saved: open it again to check. If it is damaged, look for .jovterm-' + id + '.tmp beside it or in /tmp.');
    });
    const saved = /^saved (\d{1,16}) (-?\d{1,15}) ([0-9a-f]{1,8}) (layer|volume)$/.exec(reply);
    if (!saved || Number(saved[1]) !== input.length) throw new Error(editError(saved ? 'changed' : reply, file));
    return { size: Number(saved[1]), mtime: Number(saved[2]) * 1000, revision: [saved[1], saved[2], Number.parseInt(saved[3], 16)].join(':'), kept: saved[4] === 'volume' };
  });
  handle('container:create', async (target, container, directory, name, folder) => {
    checkContainer(container);
    const file = checkPath(path.posix.join(checkPath(directory), checkName(name)));
    await change(target, container, ['create', file, folder === true ? 'folder' : 'file']);
    return file;
  });
  handle('container:rename', async (target, container, filename, name) => {
    checkContainer(container);
    const file = checkItem(filename);
    const renamed = checkPath(path.posix.join(path.posix.dirname(file), checkName(name)));
    await change(target, container, ['rename', file, name]);
    return renamed;
  });
  handle('container:delete', async (target, container, filename) => {
    checkContainer(container);
    const file = checkItem(filename);
    if (!await confirm('container-delete', file, container)) return false;
    return change(target, container, ['delete', file]);
  });
};
Object.assign(module.exports, { editHelper, statRevision, checkName });
