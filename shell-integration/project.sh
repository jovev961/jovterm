# JovTerm project environment for bash, zsh and other POSIX shells. JOVTERM_PROJECT holds one NAME=value a line;
# the PATH line holds only the folders that go first. The shell starts with these already set. This file sets them
# again once the user's startup files have run, because those may choose another version. It is data, never code.
if [ -n "${JOVTERM_PROJECT-}" ]; then
  while IFS= read -r _jovterm_line; do
    case "$_jovterm_line" in
      PATH=*)
        case "$PATH:" in
          "${_jovterm_line#PATH=}:"*) ;;
          *) PATH="${_jovterm_line#PATH=}:$PATH"; export PATH ;;
        esac ;;
      ?*=*) export "$_jovterm_line" ;;
    esac
  done <<JOVTERM_END
$JOVTERM_PROJECT
JOVTERM_END
  unset JOVTERM_PROJECT _jovterm_line
fi
