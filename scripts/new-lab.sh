#!/usr/bin/env bash
# Usage: new-lab.sh <NN> <slug> [from NN]. Creates a running lesson from the healthy app
# or from the solved state of another lesson.
. "$(dirname "$0")/common.sh"

number=$1 slug=$2 from=${3:-}
[[ $number =~ ^[0-9][0-9]$ && $slug =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]] ||
  die 'Example: make new-lab LAB=03 SLUG=n-plus-one'
cd "$root"
for existing in "labs/$number"-*; do
  [ ! -e "$existing" ] || die "Lesson $number already exists: $existing"
done

lab=labs/$number-$slug
if [ -n "$from" ]; then
  source=$(echo "labs/$from"-*)
  source_patch=$source/solution/solution.patch
  [ -s "$source_patch" ] || die "Lesson $from has no solution to continue from."
  ! solution_applied "$source_patch" ||
    die "The solution of lesson $from is applied. Restore its start first: make solution-revert LAB=$from"
  start="This lesson starts from the solution of [lesson $from](../${source##*/}/README.md)."
else
  source=base
  start='This lesson starts from the healthy shop.'
fi
changes=$(git status --porcelain -- "$source")
[ -z "$changes" ] || die "A new lesson copies the last commit, but $source has uncommitted changes. Commit or remove them:
$changes"

trap 'rm -rf "$lab" "$lab.tmp"' EXIT
trap 'exit 130' INT TERM
mkdir "$lab"

if [ -n "$from" ]; then
  git archive "HEAD:$source" | tar xf - -C "$lab"
  rm -r "$lab/README.md" "$lab/solution"
  # The first three path parts, a/labs/NN-slug, belong to the source.
  git apply -p3 --directory="$lab" "$source_patch" ||
    die "The solution of lesson $from does not fit its last commit. Check it: make verify-lab LAB=$from"
  sed "s/^name:.*/name: sysdes-$number/" "$lab/compose.yml" >"$lab.tmp"
  mv "$lab.tmp" "$lab/compose.yml"
else
  git archive HEAD:base api .env.example | tar xf - -C "$lab"
fi

mkdir "$lab/solution"
template=scripts/lesson-template
for file in $(cd "$template" && find . -type f); do
  [ -e "$lab/$file" ] || sed "s/{{NN}}/$number/g; s|{{START}}|$start|" "$template/$file" >"$lab/$file"
done
trap - EXIT

echo "Created $lab. Next: make up LAB=$number, make seed LAB=$number"
echo 'How to build a lesson: docs/lesson-guide.md'
