#!/usr/bin/env bash
# Builds the Pages site: the live app at the root, a pull request's copy in
# preview/. Usage: build-pages.sh <live-dir> <pr-dir> <pr-number or ""> <out-dir>
set -euo pipefail
live=$1 pr=$2 num=$3 out=$4
copy() { # app files only (no git, tests, workflows)
  mkdir -p "$2"
  (cd "$1" && tar --exclude=.git --exclude=.github --exclude=.claude --exclude=test --exclude=scripts --exclude=node_modules --exclude=android --exclude=native --exclude=capacitor.config.json --exclude='package*.json' -cf - .) | (cd "$2" && tar -xf -)
}
# Own storage for a copy under <dir>, keys 'tracktime-<name>.…': settings and
# plan (localStorage/sessionStorage), sessions and recordings (IndexedDB) and
# the offline cache, so trying it never touches the live app's data.
own_storage() {
  local d=$1 n=$2
  sed -i "s/'tracktime\./'tracktime-$n./g" "$d"/js/*.js
  sed -i "s/'tracktime-rec'/'tracktime-$n-rec'/" "$d"/js/recorder.js
  sed -i "s/'tracktime-v/'tracktime-$n-v/g" "$d"/sw.js
  # Older sw.js deleted every other cache on the site: keep to its own.
  sed -i "s/keys.filter((k) => k !== VERSION)/keys.filter((k) => k !== VERSION \&\& k.startsWith('tracktime-$n-'))/" "$d"/sw.js
  sed -i "s/k.startsWith('tracktime-v')/k.startsWith('tracktime-$n-v')/" "$d"/sw.js
}
# A label in the corner, so a copy is never mistaken for the live app.
badge() {
  sed -i "s|</body>|<div aria-hidden=\"true\" style=\"position:fixed;bottom:calc(env(safe-area-inset-bottom) + 96px);left:6px;z-index:2147483647;background:$2;color:#0a1622;font:800 11px/1.4 system-ui,sans-serif;letter-spacing:.06em;padding:2px 7px;border-radius:6px;pointer-events:none\">$3</div>\n</body>|" "$1"/index.html
}
rm -rf "$out"
copy "$live" "$out"
# Demo: main again, where Ride settings picks a video file instead of turning
# on the camera (DEMO in js/app.js). Own storage, DEMO badge.
d="$out/demo"
copy "$live" "$d"
rm -rf "$d/rider-models" # the web demo never downloads them
own_storage "$d" demo
sed -i 's|<html lang="en">|<html lang="en" data-demo>|' "$d"/index.html
sed -i "s|<title>TrackTime</title>|<title>TrackTime demo</title>|" "$d"/index.html
badge "$d" '#7fd1ff' 'DEMO'
grep -q 'data-demo' "$d"/index.html || { echo "demo: <html> tag not found" >&2; exit 1; }
echo "demo: main"
mkdir -p "$out/preview"
if [ -z "$num" ] || [ ! -d "$pr" ]; then
  cat > "$out/preview/index.html" <<'HTML'
<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TrackTime preview</title>
<body style="background:#0a1622;color:#f4f1ea;font:17px system-ui;padding:24px">
<h1>No preview right now</h1><p>There is no open pull request. The live app is <a style="color:#3e9bff" href="../">here</a>.</p>
HTML
  exit 0
fi
p="$out/preview"
copy "$pr" "$p"
own_storage "$p" preview
sed -i "s|<title>TrackTime</title>|<title>TrackTime preview (PR #$num)</title>|" "$p"/index.html
badge "$p" '#f5c84c' "PREVIEW · PR #$num"
echo "preview: PR #$num"
