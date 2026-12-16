# JovTerm shell integration for bash, started with --rcfile. A login bash ignores --rcfile, so this file
# reads the login files the same way a login shell would, then reports the current folder (OSC 7) at
# each prompt. The user's files are unchanged.
if [ -r /etc/profile ]; then . /etc/profile; fi
_jovterm_loaded=
for _jovterm_file in "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile"; do
  if [ -r "$_jovterm_file" ]; then . "$_jovterm_file"; _jovterm_loaded=1; break; fi
done
if [ -z "$_jovterm_loaded" ] && [ -r "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi
unset _jovterm_file _jovterm_loaded

_jovterm_osc7() {
  local LC_ALL=C encoded="" char code index
  for (( index = 0; index < ${#PWD}; index++ )); do
    char="${PWD:index:1}"
    case "$char" in
      [/._~A-Za-z0-9-]) encoded+="$char" ;;
      # bash 3.2 reads bytes above 127 as negative numbers, so the code is masked to one byte.
      *) printf -v code '%d' "'$char"; printf -v char '%%%02X' $(( code & 255 )); encoded+="$char" ;;
    esac
  done
  printf '\033]7;file://%s%s\007' "$HOSTNAME" "$encoded"
}
PROMPT_COMMAND="_jovterm_osc7${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
