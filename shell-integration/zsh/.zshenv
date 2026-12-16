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
  autoload -Uz add-zsh-hook
  add-zsh-hook precmd _jovterm_osc7
fi
