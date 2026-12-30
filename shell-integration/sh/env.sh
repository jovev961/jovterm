# Read through ENV by shells such as dash, ash and ksh when they start interactively, after their login files.
# JovTerm sets ENV only for a terminal in a project with its own versions, and puts the user's own ENV back here.
if [ -n "${JOVTERM_ENV-}" ]; then
  ENV="$JOVTERM_ENV"
  export ENV
  unset JOVTERM_ENV
  if [ -r "$ENV" ]; then . "$ENV"; fi
else
  unset ENV
fi
if [ -n "${JOVTERM_INTEGRATION-}" ]; then . "$JOVTERM_INTEGRATION/project.sh"; fi
unset JOVTERM_INTEGRATION
