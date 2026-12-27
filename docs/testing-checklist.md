# Testing checklist (for lesson testers)

One checklist for every lesson. It turns the [lesson guide](lesson-guide.md) into checks; if the two disagree, the guide wins, and you report the difference. The lesson lead's requirements come on top of it.

## Rules
- Test one exact commit in your own fresh clone, never in the platformer's folder. Give your clone its own `COMPOSE_PROJECT_NAME` and ports in `.env` if another copy of the lesson is on the machine.
- Run things. "Read in the code" is not a result: mark such an item "from code, not run".
- Report, never fix. Probe changes, such as half-solutions, stay in your clone and are never pushed.
- Measure with no other stack running. Write down the machine, the seed profile and the limits.
- The planted problem is not a defect. A second problem next to it is.
- A change in `base/`, `scripts/`, the root files or `docs/` is tested too: `make lint`, `make test`, `make up`, `make seed` and `make check` for the base, then `make lint`, `make test` and `make verify-lab` for lesson 02, plus everything the change touches.

## 1. Requirements
- [ ] The lead's requirements cover the symptom, cause, patterns, metric and interview question of this topic in [topics.md](topics.md). A different metric or scale is explained, not silently dropped.
- [ ] Nothing the learner needs is missing: could a developer who does not know the answer find the cause with the tools the lesson gives?

## 2. Scope and code
- [ ] `git diff --stat main...HEAD` shows only `labs/NN-slug/`. The branch starts from the current `main`, or merges with it without conflicts.
- [ ] `git diff --no-index base/api labs/NN-slug/api`: every difference is the planted problem, the check, or something the requirements name. Compare a `FROM` lesson with the solved source lesson instead of the base. In `check/` only `check.ts` differs.
- [ ] No file name, class, comment, log line or test in the start state gives the problem away. Commit messages may name the topic, as the folder and the title do, but not the place in the code or the fix. A base test removed because it catches the problem returns in the patch.
- [ ] Exact package versions with a lockfile, and pinned image tags. Shared infrastructure comes from `base/blocks/`, with the client versions named in the guide.
- [ ] No secrets, personal data, author's paths or proxy settings. No dead code, no TODO, no template "Draft" line.
- [ ] Everything is in English, and the commits follow Conventional Commits with the scope `lab-NN`.

## 3. Learner's path, from a fresh clone
- [ ] Follow the README literally, command by command: `make up`, `make seed`, then everything in its text and hints. Each command works and shows what the text says.
- [ ] `docker compose up -d --wait` in the lesson folder also works without make (after `cp .env.example .env`, which overwrites your own project name and ports: set them again before you start anything).
- [ ] All services become healthy and stay so: no restarts, no unexpected errors in `docker compose logs`, during the load too.
- [ ] `make down` and `make up` keep the data. `make start` returns to the start after a code edit and a hand-made schema change. `make reset` refills everything, including the lesson's own tables.
- [ ] The lesson fits 4 CPUs and 16 GB together with its load: look at `docker stats`.

## 4. The problem
- [ ] It shows by the README's own steps, in the numbers the README names, and you can see the cause (plan, log, metric, queue, lock), not only the symptom.
- [ ] It is caused by volume, load, concurrency or failure. There is no `sleep` and no crippled setting, except a delay inside a simulated dependency when that is the topic. Every simulation (latency, limits, fewer rows) is stated in the README.
- [ ] The seed profile is the smallest one that shows the effect.
- [ ] It is the only problem: the other routes and pages behave as in the healthy base, or, for a `FROM` lesson, as in the solved source lesson.

## 5. The check
- [ ] At the start `make check` prints "Result: not passed" and ends with `Error 1`, and only the results that belong to the problem fail. `Error 2` or a crash means that the check could not run, which is not a failed lesson. (`make` itself exits with 2 in both cases, so read the line it prints.)
- [ ] With the solution it exits with 0.
- [ ] It is stable: 3 runs in a row at the start and 3 with the solution give the same verdict. Record the measured values next to the thresholds. If a passing value is above half of its threshold, or a failing one is below twice the threshold, report the margin as a risk.
- [ ] It fails with at least one typical half-solution. Name the ones you tried.
- [ ] It passes with at least one other valid solution, different from the patch in shape or names.
- [ ] It cannot be passed by a trick that leaves the problem in place, for example a constant answer, wrong data returned fast, or errors swallowed.
- [ ] It leaves the data as it found it, also after a failed run: compare row counts, stock, keys and queues before and after.
- [ ] Every failure prints a hint that helps and does not give the solution.

## 6. The solution
- [ ] `make verify-lab` passes alone on the machine, with the lesson's default profile. Keep the numbers it prints.
- [ ] `make lint` and `make test` are green at the start and with the solution. New behaviour has integration tests against real services, and they fail without the solution.
- [ ] `make solution`, `make check`, `make solution-revert` leave `git status` clean and the schema as before. Every new migration has a `down` that works on filled tables.
- [ ] It works beyond the check: use the changed routes by hand, including wrong input, an empty result and parallel requests.
- [ ] It survives what the topic is about. If the lesson adds a component, stop and restart it, and compare the behaviour with what the texts claim.
- [ ] `solution/README.md` has the spoiler warning, names the planted problem, and explains the fix and its price.

## 7. Texts
- [ ] The README has the ten sections of the guide in order, 3 to 5 hints from vague to concrete, and 3 to 5 interview questions. Hints, answers, measurements and spoilers are collapsed.
- [ ] Symptom, task and acceptance criteria do not name the cause. The criteria match what the check really tests.
- [ ] You repeated the main measurements. Same conclusion and same order of magnitude is enough; report a number that differs by more than 2 times. Conditions are stated.
- [ ] Every technical statement is correct. Statements about PostgreSQL, Redis, Next.js and so on have an official source, for the version the lesson uses.
- [ ] All links open and say what the text claims. Relative links and code blocks work. A link that you cannot open is listed as not checked.
- [ ] "At work" says when NOT to use the pattern.

## 8. Only if it applies
- [ ] **Web changed:** pages at 1280 and 360 px, loading, empty and error states, no unexpected console errors, `web-lint` is part of `make lint`.
- [ ] **Redis:** the right eviction policy (a queue uses `noeviction` in its own Redis); behaviour with Redis stopped is as described; keys have a TTL or a reason not to.
- [ ] **Load balancer:** more than one replica really answers (`X-Upstream`); k6 and `make check` go through the balancer; stopping one replica under load does what the text says.
- [ ] **Toxiproxy:** the traffic really goes through it, measured with and without the toxic; the toxics are there again after `make down` and `make up`.
- [ ] **Workers and queues:** kill the worker in the middle of a job; count lost and repeated jobs.
- [ ] **Concurrency and failure lessons:** the problem shows in every one of 5 runs at the start and in none of 5 with the solution. "Usually" is not enough.
- [ ] **Lesson made with `FROM`:** the README keeps the line about the source lesson, and nothing of the source lesson's check, texts or problem is left.

## Verdict

One report per tested commit, sent to the lesson lead:

```
# Lesson NN, commit <full hash>: ACCEPT | RETURN
Machine, seed profile, limits, what else was running.

| Section | Result (pass / fail / n/a / not run) | Evidence: command, exit code, numbers |

Defects: severity, steps, expected, actual, file:line.
Half-solutions and other solutions tried, with the result of the check.
Check values, 3 runs at the start and 3 with the solution, next to the thresholds.
Not tested, and why.
```

Severity:
- **Blocker:** the learner cannot go on, data is lost, or the check gives a wrong verdict.
- **Major:** a wrong statement, a second problem, a spoiler, a broken command, a missing requirement.
- **Minor:** anything else that has to be fixed.
- **Observation:** a matter of taste or an idea. It does not need a fix.

ACCEPT means: every item that applies was run, and no blocker, major or minor defect is open. The only items that may stay not run are those the test machine cannot run, such as another operating system or a blocked link, and each is listed with its reason. Lack of time is not a reason. There is no "accept with remarks". The verdict is valid for that hash only. After a fix, check the fix, everything it could affect, and always `make verify-lab`, `make lint` and `make test` again, then give a new verdict for the new hash. A rebase without conflicts keeps the verdict, but name both hashes.
