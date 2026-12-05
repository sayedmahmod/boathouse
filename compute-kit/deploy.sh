#!/usr/bin/env bash
set -euo pipefail

case "${1:-}" in
  --local) target= ;;
  ""|-*) printf 'Use bash deploy.sh --local or bash deploy.sh SSH_HOST_ALIAS.\n' >&2; exit 2 ;;
  *) target=$1 ;;
esac
if [[ -n $target && ! $target =~ ^([A-Za-z0-9_][A-Za-z0-9_.-]*@)?[A-Za-z0-9][A-Za-z0-9._-]*$ ]]; then
  printf 'Use a trusted OpenSSH host alias or user@hostname.\n' >&2
  exit 2
fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if [[ -z $target ]]; then
  cd "$root"
  mkdir -p data conf
  docker compose up -d --wait --wait-timeout 240
  exit
fi
ssh_options=(-o BatchMode=yes -o StrictHostKeyChecking=yes -o PermitLocalCommand=no)
ssh "${ssh_options[@]}" "$target" 'umask 077; mkdir -p ~/.local/share/boathouse-compute/data ~/.local/share/boathouse-compute/conf'
COPYFILE_DISABLE=1 tar -C "$root" -cf - compose.yaml spark-connect env.example | \
  ssh "${ssh_options[@]}" "$target" 'cd ~/.local/share/boathouse-compute && tar -xf -'
ssh "${ssh_options[@]}" "$target" 'cd ~/.local/share/boathouse-compute && docker compose up -d --wait --wait-timeout 240'
