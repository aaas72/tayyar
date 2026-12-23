#!/usr/bin/env bash
# Tayyar firewall (INSTALL.md §3, ADR-056 §3). Rebuilds the DOCKER-USER chain
# and the CI INPUT rule from /etc/tayyar/firewall.env. iptables rules do not
# survive a reboot: tayyar-firewall.service runs this before Docker starts, so
# the published ports are never open without them. Safe to run again.
#
# Settings (environment, from the unit's EnvironmentFile; never evaluated as shell):
#   EXT         external interface, e.g. eth0
#   ALLOW       company and VPN networks, space separated CIDRs
#   RELAY       SMTP relay address; RELAY_PORT its port (587 or 465)
#   CI_PROXY    optional corporate proxy for CI jobs, ADDRESS:PORT
#   PORTS       optional published ports (default "443 80 2222")
set -euo pipefail

fail() { echo "tayyar-firewall: $*" >&2; exit 1; }
ipv4='([0-9]{1,3}\.){3}[0-9]{1,3}'
[[ ${EXT:-} =~ ^[A-Za-z0-9_.-]{1,15}$ ]] || fail "EXT must be an interface name"
[[ -n ${ALLOW:-} ]] || fail "ALLOW must list at least one network"
for net in $ALLOW; do [[ $net =~ ^$ipv4(/[0-9]{1,2})?$ ]] || fail "ALLOW: not an IPv4 network: $net"; done
[[ ${RELAY:-} =~ ^$ipv4$ ]] || fail "RELAY must be an IPv4 address"
[[ ${RELAY_PORT:-} =~ ^[0-9]{1,5}$ ]] || fail "RELAY_PORT must be a port"
PORTS=${PORTS:-443 80 2222}
for p in $PORTS; do [[ $p =~ ^[0-9]{1,5}$ ]] || fail "PORTS: not a port: $p"; done
if [[ -n ${CI_PROXY:-} ]]; then
  [[ $CI_PROXY =~ ^($ipv4):([0-9]{1,5})$ ]] || fail "CI_PROXY must be ADDRESS:PORT"
  proxy_addr=${BASH_REMATCH[1]}
  proxy_port=${BASH_REMATCH[3]}
fi

ipt() { iptables -w "$@"; }
ipt -N DOCKER-USER 2>/dev/null || true
ipt -F DOCKER-USER

# 1) CI jobs (bridge tayyar-ci) reach the internet for packages, but no private,
#    link-local/metadata or loopback network; only the proxy, if there is one.
if [[ -n ${CI_PROXY:-} ]]; then
  ipt -A DOCKER-USER -i tayyar-ci -p tcp -d "$proxy_addr" --dport "$proxy_port" -j ACCEPT
fi
for net in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 169.254.0.0/16 100.64.0.0/10 127.0.0.0/8; do
  ipt -A DOCKER-USER -i tayyar-ci -d "$net" -j DROP
done

# 2) The public network (bridge tayyar-edge: nginx, git-ssh) takes connections
#    in but starts none; replies are ESTABLISHED and pass.
ipt -A DOCKER-USER -i tayyar-edge ! -o tayyar-edge -m conntrack --ctstate NEW -j DROP

# 3) The SMTP egress network (bridge tayyar-smtp) reaches the relay only. DNS
#    goes through Docker's resolver in the host namespace, not this bridge.
ipt -A DOCKER-USER -i tayyar-smtp -p tcp -d "$RELAY" --dport "$RELAY_PORT" -j ACCEPT
ipt -A DOCKER-USER -i tayyar-smtp -j DROP

# 4) Published ports: company and VPN networks only. --ctorigdstport matches
#    the port on the server, before Docker's DNAT.
for p in $PORTS; do
  for net in $ALLOW; do
    ipt -A DOCKER-USER -i "$EXT" -p tcp -m conntrack --ctdir ORIGINAL --ctorigdstport "$p" -s "$net" -j ACCEPT
  done
  ipt -A DOCKER-USER -i "$EXT" -p tcp -m conntrack --ctdir ORIGINAL --ctorigdstport "$p" -j DROP
done

# 5) CI jobs cannot reach the server itself (that traffic takes INPUT).
ipt -C INPUT -i tayyar-ci -j DROP 2>/dev/null || ipt -I INPUT -i tayyar-ci -j DROP

echo "tayyar-firewall: DOCKER-USER has $(($(ipt -S DOCKER-USER | wc -l) - 1)) rules"
