#!/bin/sh
# Makes a forge job's container what the checks expect of GitHub's Ubuntu runner (.forgejo/workflows/lab-checks.yml):
# bubblewrap, jq and shellcheck, a Node 24 beside the image's own 22, and an ordinary user in a clean environment. The
# container's own user is root, for whom no file is locked, and its environment holds the job's token.
#
#   with-node 22|24 <command...>    runs it as that user, with that Node first on PATH, on four processors
#
# Four, as at GitHub: a job here sees every core of its machine and does not have them. With 20 in sight the unit tests
# ran 19 files at a time, took six times as long as with four, and nine ran into their time limits.
set -eu
umask 022

NODE_24=24.24.0
case "$(uname -m)" in
  x86_64) arch=x64 sum=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
  aarch64) arch=arm64 sum=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
  *) echo "::error::no Node 24 named here for $(uname -m)"; exit 1 ;;
esac

case "$(node --version)" in v22.*) ;; *) echo "::error::the image's Node is $(node --version), and the checks need a 22"; exit 1 ;; esac
curl -fsSL --retry 3 -o /tmp/node.tar.xz "https://nodejs.org/dist/v$NODE_24/node-v$NODE_24-linux-$arch.tar.xz"
echo "$sum  /tmp/node.tar.xz" | sha256sum -c --quiet
mkdir -p /opt/node24
tar -xJf /tmp/node.tar.xz --strip-components=1 --no-same-owner -C /opt/node24
rm /tmp/node.tar.xz

# Over HTTPS: a runner may reach the internet on 443 alone.
sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources
apt-get -qq update
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends bubblewrap jq shellcheck >/dev/null

# The runner starts a step with umask 0: what it made so far is writable for everybody.
useradd --create-home --uid 1001 runner
mkdir -p "$RUNNER_TEMP/checks"
chown -R runner: "$PWD" "$RUNNER_TEMP/checks"
chmod -R go-w "$PWD"

cat > /usr/local/bin/with-node <<EOF
#!/bin/sh
umask 022
case "\$1" in 22) first= ;; 24) first=/opt/node24/bin: ;; *) echo "with-node: 22 or 24" >&2; exit 2 ;; esac
shift
exec taskset -c 0-3 runuser -u runner -- env -i PATH="/home/runner/.local/bin:\${first}/usr/local/bin:/usr/bin:/bin" HOME=/home/runner USER=runner LOGNAME=runner \\
  LANG=C.UTF-8 CI=true RUNNER_TEMP="$RUNNER_TEMP/checks" "\$@"
EOF
chmod 755 /usr/local/bin/with-node
with-node 22 node --version
with-node 24 node --version
bwrap --version
