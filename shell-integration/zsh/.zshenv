# JovTerm shell integration for zsh. JovTerm points ZDOTDIR here so this file runs first.
# It puts the user's ZDOTDIR back, runs their own .zshenv, and adds a prompt hook that reports the
# current folder (OSC 7). zsh then reads .zprofile, .zshrc and .zlogin from the user's ZDOTDIR as usual.
if [[ -n "${JOVTERM_ZDOTDIR+set}" ]]; then
  ZDOTDIR="$JOVTERM_ZDOTDIR"
  unset JOVTERM_ZDOTDIR
else
  unset ZDOTDIR
fi
if [[ -r "${ZDOTDIR:-$HOME}/.zshenv" ]]; then
  source "${ZDOTDIR:-$HOME}/.zshenv"
fi

if [[ -o interactive ]]; then
  _jovterm_project="${${(%):-%x}:A:h:h}/project.sh"
  _jovterm_osc7() {
    emulate -L zsh
    local LC_ALL=C encoded="" char hex
    local -i index
    for (( index = 1; index <= ${#PWD}; index++ )); do
      char="${PWD[index]}"
      if [[ "$char" == [/._~A-Za-z0-9-] ]]; then
        encoded+="$char"
      else
        printf -v hex '%%%02X' "'$char"
        encoded+="$hex"
      fi
    done
    printf '\e]7;file://%s%s\a' "${HOST}" "$encoded"
  }
  # Command marks (OSC 133): the end of the last command with its exit code (D), the start of the prompt
  # (A), where input begins (B, added to the end of PS1) and where output begins (C). This precmd hook is
  # added before the user's own, so $? is still the command's status.
  _jovterm_precmd() {
    local code=$?
    # The first prompt comes after every startup file, so the project's versions win over what those chose.
    if [[ -n "${JOVTERM_PROJECT-}" ]]; then source "$_jovterm_project"; fi
    printf '\e]133;D;%s\a' "$code"
    _jovterm_osc7
    printf '\e]133;A\a'
    [[ "$PS1" == *'133;B'* ]] || PS1="$PS1"$'%{\e]133;B\a%}'
    return $code
  }
  _jovterm_preexec() { printf '\e]133;C\a'; }
  autoload -Uz add-zsh-hook
  add-zsh-hook precmd _jovterm_precmd
  add-zsh-hook preexec _jovterm_preexec
fi
