# A Mac with no developer tools: hide them, install the app, click through it.
set -u
root=$PWD; shots=$root/shots; drv=/tmp/drv; mkdir -p "$shots" $drv
curl -fsSL "https://nodejs.org/dist/v24.24.0/node-v24.24.0-darwin-$(uname -m | sed s/x86_64/x64/).tar.gz" | tar xz -C $drv --strip-components 2 "*/bin/node"; $drv/node --version || exit 1; cp .github/first-run/*.mjs $drv/
swiftc -O .github/first-run/ax.swift -o $drv/ax || exit 1
if [ "$1" = published ]; then
  curl -fsSL -o $drv/a.dmg https://github.com/oya-browser/keel-releases/releases/download/v0.4.166/OyaFactory.dmg
  hdiutil attach -quiet -nobrowse -mountpoint /tmp/dmg $drv/a.dmg; cp -R "/tmp/dmg/Oya Factory.app" /Applications/; hdiutil detach -quiet /tmp/dmg
  spctl -a -vv "/Applications/Oya Factory.app" 2>&1 | head -3
else ditto -x -k app/app.zip /Applications; fi
for d in /opt/homebrew /usr/local/bin /usr/local/lib/node_modules /Users/runner/hostedtoolcache /Library/Developer/CommandLineTools; do sudo mv "$d" "$d.hidden" 2>/dev/null; done
for x in /Applications/Xcode*.app; do sudo mv "$x" "${x%.app}.hidden" 2>/dev/null; done
sudo rm -f /var/db/xcode_select_link /etc/paths.d/*
mkdir -p $drv/dot; for f in .zshrc .zprofile .bash_profile .bashrc .profile .gitconfig .npmrc .cargo .bun .local .nvm .rustup; do mv "$HOME/$f" $drv/dot/ 2>/dev/null; done
clean() { env -i HOME="$HOME" USER="$USER" LOGNAME="$USER" SHELL=/bin/zsh TMPDIR="$TMPDIR" PATH=/usr/bin:/bin:/usr/sbin:/sbin "$@"; }
echo "tools left: $(clean /bin/zsh -lc 'for x in node npm gh bun pnpm claude codex brew; do command -v $x; done; xcode-select -p' 2>&1 | tr '\n' ' ')"
clean "/Applications/Oya Factory.app/Contents/MacOS/keel-desktop" >$drv/app.log 2>&1 &
app=$!; sleep 8
$drv/node $drv/flow.mjs mac "$shots"; code=$?
osascript -e 'tell application "Oya Factory" to quit' 2>&1; sleep 12
echo "still running after quitting: $(ps -axo args | grep -E 'keel|/claude|codex|agy|opencode' | grep -vE 'grep|drv|keel/keel|provisioner' | cut -c1-120)"
ls -d ~/.keel/tools/*/* 2>/dev/null
git=$(ls ~/.keel/tools/*/git/cmd/git 2>/dev/null | head -1)
[ -n "$git" ] && for p in ~/Dev/KeelWorkspace/*/; do echo "== $p"; "$git" -C "$p" log --format='%h <%ae> %s'; "$git" -C "$p" status --short; done
tail -5 $drv/app.log; exit $code
