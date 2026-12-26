#!/usr/bin/env bash
# Usage: new-lab.sh <NN> <slug>. Creates a running lesson from the healthy app.
. "$(dirname "$0")/common.sh"

number=$1 slug=$2
[[ $number =~ ^[0-9][0-9]$ && $slug =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] ||
  die 'Пример: make new-lab LAB=03 SLUG=n-plus-one'
for existing in "$root/labs/$number"-*; do
  [ ! -e "$existing" ] || die "Урок $number уже есть: ${existing#"$root"/}"
done

lab=$root/labs/$number-$slug
mkdir -p "$lab/solution"
cd "$root/base"
git ls-files --cached --others --exclude-standard api | tar cf - -T - | tar xf - -C "$lab"
cp .env.example "$lab/"
cd "$root/scripts/lesson-template"
find . -type f | while read -r file; do
  sed "s/{{NN}}/$number/g" "$file" >"$lab/$file"
done

echo "Создан labs/$number-$slug. Дальше: make up LAB=$number, make seed LAB=$number"
echo 'Порядок работы автора: docs/lesson-guide.md'
