#!/bin/sh
# 업로드 묶음 만들기: sh oms/tools/deploy/build.sh 결과폴더
# 커밋된 파일만 넣습니다. 결과(oms-payload.zip, oms-form.ps1, oms-steps.ps1, oms.cmd)를 PC의 한 폴더에 두고 oms.cmd 를 실행합니다.
set -e
here=$(cd "$(dirname "$0")" && pwd); root=$(git -C "$here" rev-parse --show-toplevel); out=$1
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
git -C "$root" archive HEAD oms | tar -x -C "$tmp"
src=$tmp/oms; dst=$tmp/payload/oms
mkdir -p "$dst" "$out"
cp -R "$src/www/." "$dst/"
cp -R "$src/app" "$dst/app"
cp -R "$src/database" "$dst/app/database"
mkdir "$dst/storage"; cp "$src/storage/.htaccess" "$dst/storage/"
cp "$src/tools/deploy/config.cafe24.php" "$dst/app/config/config.php"
rm "$dst/app/config/config.sample.php"
echo probe > "$dst/app/probe.txt"; echo probe > "$dst/storage/probe.txt"
rm -f "$out/oms-payload.zip"
(cd "$tmp/payload" && python3 -c "import shutil,sys; shutil.make_archive(sys.argv[1], 'zip', '.', 'oms')" "$(cd "$out" && pwd)/oms-payload")
# Windows PowerShell 5 는 BOM 이 없으면 한글을 깨뜨림
for f in oms-form.ps1 oms-steps.ps1; do { printf '\357\273\277'; sed 's/$/\r/' "$src/tools/deploy/$f"; } > "$out/$f"; done
sed 's/$/\r/' "$src/tools/deploy/oms.cmd" > "$out/oms.cmd"
