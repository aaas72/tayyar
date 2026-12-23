#!/bin/sh
# git-ssh entrypoint: fixed commands only, no user input reaches this shell.
set -eu

# Settings for sshd's children (they get no environment); never printed.
node /opt/tayyar-ssh/src/write-config.mjs

# Host keys live in a volume so the fingerprint survives rebuilds.
for type in ed25519 ecdsa; do
  key="/etc/tayyar-ssh/host-keys/ssh_host_${type}_key"
  if [ ! -f "$key" ]; then
    ssh-keygen -q -t "$type" -N '' -C 'tayyar' -f "$key"
    echo "git-ssh: generated $type host key"
  fi
done

exec /usr/sbin/sshd -D -e -f /etc/tayyar-ssh/sshd_config
