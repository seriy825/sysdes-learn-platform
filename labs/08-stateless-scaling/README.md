# 08. Stateless scaling and load balancing

This lesson starts from the healthy shop. New in it: sign-in, a small account page with a profile photo, and a load balancer.

## Symptom

The shop ran on one API container and got slow at peak. A larger machine would not have helped much: by default, one Node.js process [runs JavaScript on one thread](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop), so it can use only about one core for it. There are worker threads for heavy calculations, but the usual way to use more cores for a web API is to run more processes. Yesterday the team put nginx in front of the API and started 3 copies. More requests per second get through, but customers now complain: "I am signed out all the time" and "my profile photo comes and goes".

We measured the share of requests that a signed-in user sent with a valid cookie and that were still answered with 401:

| API replicas | Answered 401 |
|---|---|
| 1 | 0% |
| 3 | 67% |

In the browser, with 3 replicas and `make load` running next to it: we uploaded a photo and reloaded the account page 100 times. The page showed the customer as signed in 36 times, and with the photo 8 times.

Conditions: profile `small` (10 thousand users, 50 thousand orders), database limited to 2 CPU and 2 GB, a machine with 4 CPU. The table: `make load VUS=20 DURATION=20s`, three runs each after a warm-up of 10 s, 66.5-67.0% with 3 replicas.

What is simulated: every API replica is limited to 0.5 CPU, so that one of them is quickly full, and all replicas run on one machine. In production they would be on different ones. The sign-in is a demo too: there is no password, so it is not authentication, and a public copy must hold demo data only.

## Task

Make the shop work with any number of API replicas: a customer stays signed in and sees the same photo, whichever replica answers. Do not reduce the number of replicas and do not change the API.

You work in `api/` and `compose.yml`. `API_REPLICAS=1 make up` starts the old setup with one copy, if you want to compare. If you need more infrastructure, look at the [ready-made blocks](../../base/blocks/README.md).

## Acceptance criteria

`make check` tests the behavior, not the way you reach it. It talks to every replica directly and to the load balancer:

- at least 3 replicas answer;
- the requests of one client are spread over all replicas;
- every replica answers with complete data: the user and the orders match the database;
- a session created on one replica works on every other one and through the load balancer;
- after sign-out the old cookie is rejected on every replica, and other sessions of the same customer, for example on a phone, work as before;
- a photo uploaded or replaced through one replica is served byte for byte by every one, and is gone from all of them after the removal;
- "My orders" of signed-in users through the load balancer: no errors, p95 at most 300 ms with 10 parallel requests;
- creating an order still works, and the stock goes down by what was ordered.

`make test` is green at the start and must stay green. The check cannot wait 24 hours for a session to end, so a test does it faster: it sets the lifetime (`SESSION_TTL_SECONDS`) to 1 second and expects 401 after that. Tests that send requests to the API stay as they are. A test that calls a class directly may be changed or deleted together with the class. If your solution needs another service, add it to `compose.test.yml` too, and to `depends_on` of `api-test` there. Otherwise `make test` does not start it.

Two more criteria are checked by hand, because `make check` runs in a container and cannot replace others. Run all blocks in one terminal. First define helpers and sign in:

```bash
api=http://localhost:3000/api
sign_in() {      # saves the cookie of customer 2 in the file $1
  curl -s -o /dev/null -c "$1" -H 'Content-Type: application/json' -d '{"userId":2}' $api/auth/login
}
show() {         # six requests with the cookie from the file $2, so that every replica is asked
  printf '%-22s' "$1"
  for i in 1 2 3 4 5 6; do curl -s -o /dev/null -w '%{http_code} ' -b "$2" $api/$3; done; echo
}
sign_in_and_out() {
  sign_in /tmp/ended
  show 'before the sign-out:' /tmp/ended users/me
  curl -s -o /dev/null -X POST -b /tmp/ended $api/auth/logout   # the file keeps the old cookie
}
sign_in /tmp/jar
```

Then sign in in the browser as the same customer (user 2, "Ordinary customer") and upload a photo.

**1. New API containers, as in a deployment: the same cookie and the photo still work, and a cookie that was signed out before stays invalid.**

```bash
sign_in_and_out
docker compose up -d --force-recreate --wait api </dev/null
show 'photo:' /tmp/jar users/me/avatar
show 'signed-out cookie:' /tmp/ended users/me
```

**2. New containers for everything, also for services that you added: the photo is still there, and the signed-out cookie stays invalid.** The other sessions may end here, if you can explain why that is acceptable. So this block signs in again:

```bash
sign_in_and_out
make down && make up </dev/null      # the volumes stay
sign_in /tmp/jar
show 'photo:' /tmp/jar users/me/avatar
show 'signed-out cookie:' /tmp/ended users/me
```

Between the output of Docker, each block must print:

```
before the sign-out:  200 200 200 200 200 200
photo:                200 200 200 200 200 200
signed-out cookie:    401 401 401 401 401 401
```

In the line `photo`, 401 means that the session is gone, 404 that the photo is gone. At the start of the lesson this line has no 200 in either block.

If you interrupt `make check`, some sessions and a photo of a user who is not a demo user may stay. They do not disturb the next run. Such a session ends after 24 hours, like any other. If such a photo bothers you, remove it where your solution keeps photos: whether `make reset` does that depends on your solution.

## Where to start

```bash
cd labs/08-stateless-scaling
make up
make seed                # profile small, a few seconds
make check               # must fail now
make load VUS=20         # sign in, ten actions, sign out, without pauses
```

Open http://localhost:3000/account, sign in, upload a photo and reload the page several times. The load balancer deals requests out in turn, so a lone visitor can fall into a regular pattern. Run `make load` in a second terminal: with other customers around it looks as random as in the complaints.

Then follow one cookie. The `X-Upstream` header names the replica that answered:

```bash
curl -s -c /tmp/jar -H 'Content-Type: application/json' -d '{"userId":2}' \
  http://localhost:3000/api/auth/login
for i in 1 2 3 4 5 6; do
  curl -s -o /dev/null -w '%{http_code} %header{x-upstream}\n' -b /tmp/jar \
    http://localhost:3000/api/users/me
done
```

`docker compose logs lb` shows the same for all requests.

## Hints

<details>
<summary>Hint 1: where to look</summary>

Compare the status codes with the addresses in `X-Upstream`. Is the cookie bad, or does the answer depend on something else? Do the same with `/api/users/me/avatar`.

</details>

<details>
<summary>Hint 2: what the cause is</summary>

With one container everything works. Find in `api/src/auth` and `api/src/avatars` where a sign-in and an upload leave their data. Who else can read that place? What happens to it when the container is replaced?

</details>

<details>
<summary>Hint 3: the complaints are gone, but the check does not pass</summary>

If you made the load balancer send each customer to a fixed replica, the customer still depends on that one replica. Sign in with `curl` as in "Where to start" and note the address in `X-Upstream`. This shows which container has it:

```bash
docker compose ps -q api | xargs docker inspect \
  -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}} {{.Name}}'
```

Stop that container with `docker stop` and its name, then send the same cookie again. `make up` starts it again.

If only the sessions or only the photos work, one half is left: they are two places with the same cause.

If the cookie survives the sign-out, ask who knows that the session has ended. A browser that deletes its cookie does not make a copy of that cookie invalid.

</details>

<details>
<summary>Hint 4: what a good place looks like</summary>

The API process should keep nothing that the next request needs. A session is tiny, read on every request and has an end date. A photo is up to 100 KB, read rarely and must not get lost. All replicas must reach both over the network. The same store does not have to suit both.

Does the shop already have something that all replicas share? What does `base/blocks` offer?

</details>

<details>
<summary>Hint 5: before you call it done</summary>

The new store is now part of every request of a signed-in customer. Stop it and send a request: does the API answer quickly with a clear error, or does it hang? Does it recover without a restart? What happens to old entries, and what does the store do when its memory is full?

</details>

## What to think about next

<details>
<summary>Open when the check has passed: there are answers here</summary>

1. **How nginx chooses.** It works on L7: it sees single HTTP requests, not only connections, and can send each to another replica. By default it takes turns (round robin). `least_conn` picks the replica with the fewest active requests, which helps when some requests take much longer than others. Our solution passes the check with both.
2. **Readiness and liveness.** Readiness asks "can this replica take traffic now?", liveness asks "is the process stuck?". In an orchestrator such as Kubernetes a failed readiness probe takes the replica out of the balancing, and a failed liveness probe restarts it. `/api/health` checks the database, so it is a readiness check. As a liveness check it would restart all replicas when the database is down, which helps nobody. Should it check the session store too? Then an outage of that store would also take down the catalog, which does not need it.

   Here nobody takes an unready replica out. The health check in `compose.yml` only sets the order of the start (`depends_on`) and the status in `make ps`. nginx never asks `/api/health`: [active health checks](https://nginx.org/en/docs/http/ngx_http_upstream_hc_module.html) are part of its commercial version. It only notices requests that fail: after a connection error or a timeout it can try the next replica, and with the settings of our block a replica with 3 such failures within 1 s gets no requests for 1 s. A replica that is reachable and answers 503 keeps getting its share of the customers.
3. **Stopping a replica.** On `SIGTERM` the API stops accepting connections, closes the idle ones, finishes the requests it has and then exits. A read that fails on the way goes to the next replica, so failed reads are rare, but not impossible: we saw one in 27 runs with the ready solution. A `POST` is different: once it has been sent, nginx does not repeat it, because the customer could buy twice. If the API closes an idle connection at the moment when nginx sends an order over it, the customer gets 502. When we stopped a replica of the ready solution, up to 4 orders per run failed: see the measurements. A kill also interrupts the orders in progress, and then nobody knows whether the order was saved.

   To lose fewer requests, an orchestrator first takes the replica out of the balancing, waits a little and only then stops it. To lose none, the client must be able to repeat a `POST` safely. That is the topic of lesson 07.
4. **The new single points of failure.** One nginx and one session store now serve everyone. Production runs at least two load balancers behind a shared address, or a managed one, and a replicated store.
5. **Connections.** Every replica has its own pool: 4 replicas x `DB_POOL_SIZE=10` are up to 40 connections. PostgreSQL [allows 100 by default](https://www.postgresql.org/docs/current/runtime-config-connection.html). This is the topic of lesson 05.
6. **HTTPS.** The site here runs on plain HTTP, so the cookie has no `Secure` attribute. Behind HTTPS it must have one, otherwise the browser may send it over an open connection.
7. **The web tier.** Next.js keeps its cache on each instance by default. Several copies of `web` would have the same kind of problem with cached pages (lesson 12).

</details>

## Measurements

<details>
<summary>Open after your own attempt: a comparison of the variants</summary>

**Throughput with the ready solution**, `make load VUS=20 DURATION=30s` after a warm-up of 10 s, median of three runs:

| Replicas | Requests per second (all runs) | Compared with one | p95, ms |
|---|---|---|---|
| 1 | 571 (484, 571, 619) | 1 | 87 |
| 2 | 883 (838, 883, 935) | 1.5 | 78 |
| 3 | 1116 (1105, 1116, 1219) | 2.0 | 63 |
| 4 | 1409 (1333, 1409, 1483) | 2.5 | 44 |

The API was closest to its limit: in one sample per run, each replica used 36-54% of a core, with a limit of 50%. The database used up to 74% of its 200%, nginx up to 16% of 50%, Redis up to 6% of 50%. We did not look into why four replicas give 2.5 and not 4. All containers and k6 share four cores here, so other machines will give other numbers.

Do not measure this at the start of the lesson: an answer with 401 costs almost nothing, so the broken shop looks faster than the repaired one.

**What the check says**

| Variant | Check | What fails |
|---|---|---|
| start | no | sessions, photos, 401 under load |
| one replica, start or solution | no | the number of replicas |
| start and `ip_hash` | no | one client reaches 1 replica of 3; sessions; photos |
| start and `sticky cookie` | no | the same |
| only the sessions moved | no | photos |
| only the photos moved | no | sessions, 401 under load |
| signed token (JWT), photos moved | no | the old cookie works after sign-out on all replicas |
| the same with a list of revoked tokens in memory | no | the old cookie works on 2 replicas of 3 |
| signed token with a list of revoked tokens in PostgreSQL, photos on a shared volume | yes | |
| the same, but the API takes the user from the token and knows only the id | no | incomplete data of the user |
| signed token with a version number per user, which a sign-out increases | no | the sign-out also ends the other sessions of the customer |
| sign-out that ends this session and all older ones of the user | no | the older session |
| one token per user in PostgreSQL | no | a second sign-in ends the first session, so the checks of the data and the photos fail too |
| sessions in memory, every replica sends its changes to the others; photos on a shared volume | yes | but not criterion 1 by hand: the cookie gets 401 |
| signed token, revoked tokens in the memory of every replica, sent to the others | yes | but not criterion 1 by hand: the signed-out cookie gets 200 again |
| signed token, revoked tokens in Redis | yes | but not criterion 2 by hand: the signed-out cookie gets 200 again |
| sessions and photos in Redis | yes | but not criterion 2 by hand: the photo gets 404 |
| sessions in PostgreSQL, photos in PostgreSQL | yes | |
| sessions in Redis, photos on a volume shared by the replicas | yes | |
| sessions in Redis, photos in PostgreSQL (ready solution) | yes | |
| the same with `least_conn` | yes | |

With `ip_hash` nginx looks at the address of its client, and its only client is the web container. So all customers land on one replica. In the check, p95 of "My orders" was 98 ms with `ip_hash` on top of the solution, 93 ms with a single replica and 52-53 ms with three replicas and no `ip_hash` (three runs).

**Replicas stop under load.** 60 signed-in customers read their profile and orders, and every third request is a new order. After some seconds one of three replicas gets `docker stop` or `docker kill`, or all three are restarted one by one, each after the previous one is healthy. A run lasts 30 s, a restart run 50 s. In series A a run had about 10,000 reads and 5,000 orders, a restart run 15,000-19,000 and 7,000-9,000, together 440-560 requests per second. Series B is a repetition with an independently written script.

| | Failed orders per run, series A | Series B | Customers signed out |
|---|---|---|---|
| **Ready solution** | | | |
| one replica stops | 0, 0, 0 | 0, 4, 0, 1, 0, 1 | 0 of 60 |
| one replica is killed | 3, 0, 5 | 1, 1, 2, 1, 4, 8, 0, 2, 0 | 0 of 60 |
| restart one by one | 1, 2, 0 | 1, 0, 0 | 0 of 60 |
| **Sessions in memory and `sticky cookie`** | | | |
| one replica stops | 5, 1, 0 | 0, 0, 1 | 19-22 of 60 |
| one replica is killed | 5, 0, 1 | 3, 1, 11 | 19-21 of 60 |
| restart one by one | 5, 4, 4 | 2 (one run) | 60 of 60 |

Failed reads with the solution: none in the 9 runs of series A, one in the 18 runs of series B, after a kill. With the solution, every failure was a 502. So a stop can lose orders too, not only a kill, and three runs without a loss do not prove that there is none. Moving the state out saves the sessions, but not an order that is on its way to a replica when this replica closes the connection or dies. nginx does not repeat it. In series A the slowest request with the solution took 0.5-0.9 s.

</details>

## Interview questions

<details>
<summary>1. How do you scale the web tier, and where do you keep sessions?</summary>

By default, one Node.js process runs JavaScript on one thread, so to use more cores you usually run more processes. Run several identical copies behind a load balancer and keep no state in them that the next request needs. Sessions go to a shared store with an expiry time, usually Redis, or a table in the database while the load is small. Files go to object storage. Any copy can then answer any request, and copies can be added, replaced or lost.

</details>

<details>
<summary>2. Why are sticky sessions a workaround?</summary>

The state still lives in one process. When it stops, crashes or is deployed, its customers are signed out: in our measurement about a third of them, and all of them after a restart of the replicas one by one. The load is uneven, and a new replica does not take over existing customers. Sticky sessions make sense for a while, until an old application is changed, or as an optimization for a local cache that may get lost.

</details>

<details>
<summary>3. Server-side session or JWT?</summary>

A JWT needs no store: every replica checks the signature with the same key. But the server cannot take it back before it expires. A sign-out, a blocked user or a stolen token then needs a shared list of revoked tokens, and that is a store again. A common compromise is an access token that lives for minutes and a refresh token stored on the server. For one web application, a server-side session is simpler.

</details>

<details>
<summary>4. What happens when the session store goes down?</summary>

Nobody is recognised, although the catalog can go on working. The API must answer quickly with 503, not hang and use up its connections, and reconnect by itself. It must not answer 401 and not delete the cookie, because the session may still exist. In production the store is replicated with automatic failover and writes to disk, so that a restart does not sign everybody out.

</details>

<details>
<summary>5. You doubled the number of replicas and nothing got faster. Why?</summary>

The limit is somewhere else: most often the database, or a lock, an external service or the load balancer. More replicas can even make it worse, because each brings its own pool of connections. Find the resource that is full first, then scale that one.

</details>

## At work

- Test with at least two replicas from the first day, also on your own machine. This kind of problem does not exist with one.
- Look for other local state before you scale out: rate limit counters, in-memory caches, scheduled jobs that now run once per replica, WebSocket connections, temporary files.
- Several stateless replicas also let you update without closing the shop: replace them one by one, each after the previous one is healthy. Decide what happens to the few writes that are interrupted.
- Watch the share of 401 answers. An increase right after a deployment is a typical sign of lost sessions.

When **not** to scale out:

- the database is the limit: more replicas only add connections and queries;
- one replica is enough and a short outage is acceptable. A load balancer and a session store are two more things to operate;
- the code is slow for a reason you can fix, for example N+1 queries or a missing index.

## Resources

- [Module ngx_http_upstream_module](https://nginx.org/en/docs/http/ngx_http_upstream_module.html), nginx documentation: `least_conn`, `ip_hash`, `sticky`, `resolve`
- [proxy_next_upstream](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_next_upstream), nginx documentation: which requests go to the next server
- [Compose Deploy Specification](https://docs.docker.com/reference/compose-file/deploy/), Docker documentation: `replicas`
- [Self-hosting](https://nextjs.org/docs/app/guides/self-hosting), Next.js documentation: several instances and their caches
- [Don't Block the Event Loop](https://nodejs.org/en/learn/asynchronous-work/dont-block-the-event-loop), Node.js documentation: which threads a process has and what they do
- [Lifecycle events](https://docs.nestjs.com/fundamentals/lifecycle-events), NestJS documentation: what happens on `SIGTERM`
- [Liveness, Readiness, and Startup Probes](https://kubernetes.io/docs/concepts/workloads/pods/probes/), Kubernetes documentation
- [Session Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html), OWASP: cookie attributes and ending a session on the server

Ready solution, with spoilers: [solution](solution/README.md).
