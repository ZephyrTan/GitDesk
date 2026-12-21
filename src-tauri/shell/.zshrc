unset ZDOTDIR
nvm() {
    unfunction nvm
    source "$NVM_DIR/nvm.sh" --no-use && nvm "$@"
}
