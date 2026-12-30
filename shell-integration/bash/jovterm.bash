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
# The versions and variables of the project this terminal opened in, over what the files above chose.
if [ -n "${JOVTERM_PROJECT-}" ]; then . "${BASH_SOURCE[0]%/*}/../project.sh"; fi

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
# Command marks (OSC 133): the end of the last command with its exit code (D), the start of the prompt (A),
# and where input begins (B, added to the end of PS1 once). This runs first so $? is the command's status.
_jovterm_prompt() {
  local code=$?
  printf '\033]133;D;%s\007' "$code"
  _jovterm_osc7
  printf '\033]133;A\007'
  case "$PS1" in *'133;B'*) ;; *) PS1="$PS1"'\[\033]133;B\007\]' ;; esac
  return $code
}
PROMPT_COMMAND="_jovterm_prompt${PROMPT_COMMAND:+;$PROMPT_COMMAND}"
