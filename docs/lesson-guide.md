# Lesson guide (for lesson authors)

The course is one small shop app and 26 lessons. Every lesson reproduces ONE system design problem from [topics.md](topics.md). A developer runs it, sees the problem, finds the cause, fixes it, and proves the fix.

## Boundaries
- Lesson work stays in `labs/NN-slug/`. It never edits `base/`, `scripts/`, the root files, `docs/` or another lesson. If the base needs a change, ask the platform lead and describe the need.
- Start with `make new-lab LAB=NN SLUG=slug`. It copies the healthy base; your lesson then plants its one problem. If the lesson builds on another one, see the end of this guide.
- Branch `lab/NN-slug`, one pull request per lesson. `make verify-lab LAB=NN` must pass before the push.
- Everything is in English: texts, command and check output, hints, UI, seed data, comments.

## Roles
- **Lesson lead** writes the lesson's requirements from [topics.md](topics.md) and this guide, reviews code and texts, and decides. The lead does not write or fix lesson code or texts.
- **Platform builder (platformer)** builds the lesson and makes every fix in it, including small ones, whoever found the problem. A fix that belongs in the base goes to the platform lead.
- **Tester** is independent of the platformer. Checks the lesson against the lead's requirements by running everything, and checks whether the requirements themselves are complete. Reports, never fixes. Works through the [testing checklist](testing-checklist.md).
- **Platform lead** owns `base/`, `scripts/`, the root files and `docs/`, and merges the pull requests. Changes there follow the same flow, except the status column in the root README: it needs no tester.

Flow: the lead writes the requirements, the platformer builds, the lead reviews, the tester checks. Findings go back to the platformer, and the tester checks the fixes again.

The planted problem is part of a correct lesson, not a defect. The lead names it in the requirements, the platformer explains it in `solution/README.md` and never in the start code, and the tester confirms that it shows.

Only checked, fully working code goes to the repository. All reviews, checks and fixes happen on local commits; push the branch when the tester has accepted its last commit. Merge exactly that commit. Any later change, except a rebase without conflicts, needs the tester again.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/): `feat`, `fix`, `chore`, `build`, `docs`, `refactor`, `test`, `perf` or `ci`, with the lesson as scope: `feat(lab-03): add the n+1 lesson`.

## Workflow

Run everything inside `labs/NN-slug/`. From the root the same commands need `LAB=NN`.

1. **Create.** `make new-lab LAB=NN SLUG=slug` in the root (it copies the last commit and refuses while its source has uncommitted changes), then `cd labs/NN-slug`, `make up`, `make seed`, `make check`. The new lesson is healthy and green.
2. **Plant the problem** in `api/`, `compose.yml` or the data, and write `api/src/check/check.ts`. After every code or compose change: `make up`. After every seed change: `make reset`. When you add a lesson seed for the first time, run both, in this order.
3. **Clean the start state.** `make format`, `make lint`, `make test`. Then `make check` must fail for the right reason.
4. **Commit the start state.** The patch is built against the last commit, and `make verify-lab` refuses to run while the lesson or `base/` has uncommitted changes or the lesson has a `compose.override.yml`.
5. **Solve it** in the same files, as a learner would: edit, `make up`, `make check`. Run `make lint` and `make test` again: they must be green with the solution too.
6. **Save the solution.** `make solution-patch` writes all uncommitted changes of the lesson, except `README.md` and `solution/`, to `solution/solution.patch`. Then `make solution-revert` restores the start state, files and schema.
7. **Prove it.** `make verify-lab` tests the committed start state with the patch, which may still be uncommitted. It uses its own compose project, volumes and free ports, so your data stays. It fails if the patch no longer applies, if the check passes at the start or fails with the solution, and if the revert leaves a trace in files or schema. Stop other lessons first, they distort the numbers.
8. **Commit** the patch and the texts, `git status` must be clean. Then the review and the tester, then the push and the pull request.

Two clones on one machine, for example yours and the tester's, must not run the same lesson under one project name. In the `.env` of the second clone set another `COMPOSE_PROJECT_NAME`, `WEB_PORT`, `DB_PORT`, `PROMETHEUS_PORT` and `GRAFANA_PORT`. `make test`, `make lint` and `make verify-lab` are separate by themselves.

While containers of a project exist, running or stopped, `make` in another folder refuses to touch them. After `make down` nothing shows whose data the volumes hold, so the next folder that uses the name takes them over. Plain `docker compose` commands are not guarded at all: there only your own project name protects the other clone.

If the start code changes later, the patch may go stale. Apply what still fits with `git apply --3way solution/solution.patch`, fix the rest, `git reset`, then repeat steps 5 to 7. `make start` returns to the last commit with a fresh database and moves uncommitted files to `git stash`.

To see what your lesson changed in the API: `git diff --no-index base/api labs/NN-slug/api` in the root.

## The problem
- One main problem, reproduced honestly: caused by volume, load, concurrency or failure. No `sleep`, no crippled settings, unless the topic itself is a slow dependency; then the delay lives in the simulated dependency and the README says so.
- Everything else stays healthy. A second accidental problem is a bug.
- Every scale simulation (limits, added latency, fewer rows) is stated in the README in one line.
- Code and comments never reveal the defect. If a base test catches your planted problem, remove that test from the start state and add it back in the solution.
- Runs on 4 CPUs and 16 GB RAM next to the load generator. Choose the smallest seed profile that shows the effect.

## What a lesson contains
| Path | Content |
|---|---|
| `README.md` | see below |
| `compose.yml` | base services plus only the blocks the lesson needs |
| `compose.test.yml` | services for `make test` and `make lint` |
| `.env.example`, `Makefile` | created by `new-lab`, normally unchanged |
| `api/` | full copy of the base API with the planted problem; the learner edits here |
| `api/src/check/check.ts` | automatic acceptance check, the only file in `check/` you edit |
| `web/` | only if the lesson changes the web app |
| `load/` | k6 scenario, if the base one is not enough |
| `db/` | extra seed data, if needed |
| `solution/` | `solution.patch` and `README.md` with a spoiler warning and an explanation |

README sections, in this order:

1. Symptom: measured numbers and their conditions.
2. Task.
3. Acceptance criteria.
4. Where to start.
5. Hints: 3 to 5, collapsed, from vague to concrete, none with the full solution.
6. What to think about next: collapsed if it gives something away.
7. Measurements: comparison of variants, collapsed.
8. Interview questions: 3 to 5, with collapsed answers.
9. At work: also when NOT to use it.
10. Resources: from topics.md.

`make new-lab` writes the headings and, for a lesson made with `FROM`, the line that says which solution it starts from. Keep that line.

## How to change the stack

A lesson's `compose.yml` takes every service from base with `extends` and adds only its differences. Paths in it are relative to the lesson, paths inside base stay relative to base.

| Need | Do |
|---|---|
| default seed profile | `db: environment: SEED_PROFILE: small`, `medium` or `full` |
| extra data | `db/seed.sql`, plus on `db`: `environment: LESSON_SEED: /lesson/seed.sql` and `volumes: [./db:/lesson:ro]`. It runs in the transaction of the base seed, so no `VACUUM` in it. Empty your own tables first: `make reset` clears only base tables and those that reference them |
| other limits | `cpus` and `mem_limit` on the service |
| other PostgreSQL settings | repeat the whole `command` of `db` with your additions |
| own k6 scenario | on `k6`: `volumes: [./load:/lesson:ro]` and `command: ['run', '--quiet', '/lesson/name.js']` |
| Redis, load balancer, broken network | [base/blocks](../base/blocks/README.md) |
| another process on the API code | a service that extends `api` with its own `command`, `healthcheck` and `build: ./api`. Do not set `image`: compose gives every service its own image name, and services that share one get recreated by an unchanged `up` |
| a real service in tests | add it to `compose.test.yml` and to `depends_on` of `api-test` |
| own web app | copy `base/web` (tracked files only) to `web/`, set `build: ./web` on `web`, add `web-lint` to `compose.test.yml` like `api-lint` |

Seed profiles: `small` 10k users and 50k orders, `medium` 100k and 500k, `full` 1M and 5M. User 1 is heavy (5,000, 20,000 or 60,000 orders), user 2 has 12 orders, user 3 none.

Migrations: never edit an applied one, and in a solution only add new files. `make solution-revert` rolls back exactly the migrations that the patch adds, so each needs a working `down`.

## The check
- `runChecks` in `api/src/check/check.ts` returns the results. Helpers in `api/src/check/lib/`: `runLoad` (parallel requests, p95), `summarizePlan` (Seq Scans and pages read), and in `shop.ts` the demo users, `latencyResult` and `checkOrderCreation`.
- Judges behaviour, never names or the shape of the code. A different valid solution must pass.
- Must fail at the start, fail with a typical half-solution, and pass with the solution.
- Thresholds come from measurement, with margin for a slower laptop. Each failure prints a hint.
- Leaves the data as it found it.

## Code
- TypeScript strict, NestJS and Next.js as in the base; same module style, linters and test setup. New behaviour gets integration tests against real services.
- Redis client: `ioredis` 6.2.0. Queues: `bullmq` 6.9.2 with `@nestjs/bullmq` 12.1.0, and `ioredis` as well, because BullMQ does not install it by itself. A queue gets its own Redis using `noeviction`. Use exactly these versions, so that lessons do not differ. Take shared infrastructure from `base/blocks/`.
- Add a package without local Node, inside the lesson folder:
  ```bash
  docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD/api:/app" -w /app \
    node:24.24.0-alpine3.24 npm install --save-exact --package-lock-only ioredis@6.2.0
  ```
- Exact versions, lockfile committed, image tags pinned. No secrets, no traces of the author's environment.
- Comments in English, only where the reason is not obvious. No dead code, no TODO.

## Numbers and claims
Only what you measured, with the limits it was measured on. Statements about PostgreSQL, Redis and so on need an official source in the resources.

## Lessons that build on another
10 and 12 start from the solution of 09; 22 from 13; 23 from 21 and 22; 24 and 25 from 22; 26 from 17. Wait until the earlier lesson is merged, then create yours from its solved state: `make new-lab LAB=10 SLUG=cache-stampede FROM=09`. This copies the committed files of lesson 09 and applies its solution. Replace its check with your own. When a lesson needs two others, start from the later one and copy the missing module by hand. Do not import from another lesson's folder.
