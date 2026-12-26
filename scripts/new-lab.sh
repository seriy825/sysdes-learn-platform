#!/usr/bin/env bash
# Usage: new-lab.sh <NN> <slug> [from NN]. Creates a running lesson from the healthy app
# or from the solved state of another lesson.
. "$(dirname "$0")/common.sh"

number=$1 slug=$2 from=${3:-}
[[ $number =~ ^[0-9][0-9]$ && $slug =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] ||
  die 'Пример: make new-lab LAB=03 SLUG=n-plus-one'
for existing in "$root/labs/$number"-*; do
  [ ! -e "$existing" ] || die "Урок $number уже есть: ${existing#"$root"/}"
done

name=$number-$slug
lab=$root/labs/$name

copy_files() { git ls-files --cached --others --exclude-standard "$@" | tar cf - -T - | tar xf - -C "$lab"; }

fill_template() {
  find . -type f | while read -r file; do
    [ -e "$lab/$file" ] || sed "s/{{NN}}/$number/g" "$file" >"$lab/$file"
  done
}

if [ -n "$from" ]; then
  source=$(echo "$root/labs/$from"-*)
  [ -s "$source/solution/solution.patch" ] || die "У урока $from нет готового решения, продолжать нечего."
  mkdir -p "$lab/solution"
  cd "$source"
  copy_files . ':(exclude)README.md' ':(exclude)solution'
  sed "s/^name: sysdes-$from\$/name: sysdes-$number/" "$source/compose.yml" >"$lab/compose.yml"
  sed -E "/^(diff --git|---|\+\+\+|rename|copy) /s|labs/${source##*/}/|labs/$name/|g" solution/solution.patch |
    git -C "$root" apply
else
  mkdir -p "$lab/solution"
  cd "$root/base"
  copy_files api .env.example
fi
cd "$root/scripts/lesson-template"
fill_template

echo "Создан labs/$name. Дальше: make up LAB=$number, make seed LAB=$number"
echo 'Порядок работы автора: docs/lesson-guide.md'
