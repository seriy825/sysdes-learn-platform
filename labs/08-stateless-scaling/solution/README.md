# ⚠️ Spoiler: the solution of lesson 08

Try it yourself first: the lesson README has five hints.

If you have already applied your own migrations, revert them with `make migrate-down` and remove their files, or run `make start`.

```bash
make solution          # applies solution.patch, starts Redis and runs the migration
make check
make solution-revert   # reverts the migration and restores the files
```

<details>
<summary>Explanation</summary>

**The cause.** Two pieces of state lived inside one API instance: the sessions in a `Map` in the memory of the process, and the photos on the disk of the container. nginx sends each request to the next replica, and only one of three knew the session. A sign-out had the same problem: it usually reached a replica that did not know the session, so the session stayed alive on another one. Replacing the container, for example on a deployment, lost both sessions and photos.

**Sessions: Redis.** The key is `session:<token>`, the value is the user id, and the TTL is the session lifetime. Redis deletes expired sessions itself, so the cleanup code is gone. Every replica reads the session on every request, and a sign-out deletes the key for all of them at once.

- *When Redis is full.* The block uses `allkeys-lru` by default: a full Redis removes the keys that were not used for the longest time. That is right for a cache, but here each key is a signed-in customer. We filled Redis up: with `allkeys-lru` a customer who had signed in earlier got 401, and nothing was logged. With `noeviction` that customer stayed signed in, new sign-ins got 503, and the log showed the error. So the solution sets `MAXMEMORY_POLICY: noeviction`. One session took about 120 bytes, so 128 MB hold about a million. Watch the memory and raise the limit in time. If you also need a cache, give it its own Redis.
- *When Redis is down.* The API answers 503 for signed-in customers and keeps their cookie; the catalog works. The API processes do not restart, ioredis reconnects by itself. Three options in `sessions.service.ts` make this quick:

  | Failure | Option | What we measured |
  |---|---|---|
  | Redis is stopped | `enableOfflineQueue: false`: fail at once instead of waiting in a queue | 503 in about 5 ms, working again 6 s after its start |
  | Redis is frozen | `commandTimeout: 500` | 503 in 0.5 s |
  | the host of Redis vanishes and a new Redis gets another address | `socketTimeout: 2000`: drop a connection that has been silent for 2 s after a command | working again after 3.3-3.7 s in three runs |

  The last case is easy to miss. A host that vanishes does not close its connections, so the client goes on using a dead one. Without `socketTimeout` the API still answered 503 after 4 minutes, when we stopped waiting (two runs), although a healthy Redis was there all the time.
- *When Redis restarts.* The block saves nothing to disk, so everybody is signed out. That is acceptable in a lesson. Production needs persistence (AOF loses about one second of writes with its default setting), a replica with automatic failover (Sentinel, Cluster or a managed service), a password and a closed network.

**Photos: PostgreSQL.** A new table `avatars` with the user id and a `bytea` column. All replicas already share the database, it has backups, and nothing new has to be operated. This is fine because a photo is small (100 KB at most, and the web app scales it down to 256 x 256 pixels), there is one per user, and it is read rarely. It is a separate table because every request reads the row of the user, and TypeORM would load the photo with it. The table references `users`, so `make reset` empties it too, including a photo that an interrupted `make check` left.

It stops being fine when files are large or many: they inflate the database and its backups, take up its memory and connections, and pass through the API twice. Then they belong in object storage, with only the key in the database. That is lesson 11.

**Other correct variants**

- *Sessions in PostgreSQL.* It passes the check, and there is no new service. The price is one more query per request and a job that deletes expired rows. With 3 replicas we got 1078, 1294 and 1526 requests per second in three runs, and 1105-1219 with Redis. The runs differ too much to call one of them faster. While the database has capacity left, this is a good choice.
- *Photos on a volume shared by the replicas.* It passes the check here because all replicas run on one machine. With several machines it needs a network file system.
- *A JWT with a shared list of revoked tokens.* It passes the check; we tried it with the list in PostgreSQL. Without the list, or with the list in the memory of one replica, the check fails: the old cookie works after sign-out. Load the user from the database as before: a guard that passes on only the id from the token breaks the pages, and the check fails. A version number per user in the token is not enough either: a sign-out on the phone would then also sign the customer out on the laptop.

**These pass the check, but are not solutions**

- *Sessions in the memory of every replica, and the replicas send each other every change.* We tried it with `LISTEN` and `NOTIFY` of PostgreSQL. All replicas knew the cookie, but nobody kept it: before `docker compose up -d --force-recreate --wait api` six requests got 200, after it all six got 401. A single replica that starts later has the same gap. With the ready solution all six still get 200.
- *Photos in the same Redis as the sessions.* The Redis block saves nothing to disk. After `make down && make up` and a new sign-in, all six requests for the photo got 404, with the ready solution 200. A customer can sign in again, but cannot get a lost photo back, so the two kinds of data need different stores.
- *A JWT with the list of revoked tokens in this Redis, or in the memory of replicas that inform each other.* The list is lost when its containers are replaced, but the tokens stay valid. After `make down && make up` (list in Redis) or already after new API containers (list in memory) a cookie that had been signed out got 200 again, six times of six. Losing sessions signs customers out, losing this list signs a thief in again, so the list needs a store that survives a restart. A revocation entry must live at least as long as its token.
- *Sessions without an expiry time.* The check cannot wait for 24 hours. We removed the expiry from the ready solution: the test "answers 401 when the session has expired" failed.

This is why the lesson README asks for two criteria by hand and for `make test`. The test of the old session class is deleted together with the class.

**Why sticky sessions are a workaround.** `ip_hash` or `sticky cookie` in nginx hides both complaints: each customer always comes back to "their" replica. But the state still lives there. When we stopped one replica of three, 19-22 of 60 customers were signed out, and after a restart of all three one by one it was all 60. With the solution nobody was. Single orders can still fail in both cases, a read very rarely, see the measurements in the lesson README. In this stack `ip_hash` is even worse: nginx sees only the address of the web container and sends everyone to one replica.

**Files that belong to the solution:** `api/src/auth/sessions.service.ts`, `api/src/avatars/`, the migration `CreateAvatars`, the `redis` service in `compose.yml`, and `api/test/two-instances.test.ts`, which runs two copies of the app against the same Redis and PostgreSQL.

**Sources**

- [Key eviction](https://redis.io/docs/latest/develop/reference/eviction/), [persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/) and [Sentinel](https://redis.io/docs/latest/operate/oss_and_stack/management/sentinel/), Redis documentation
- [TOAST](https://www.postgresql.org/docs/current/storage-toast.html), PostgreSQL documentation: how large values are stored outside the row

</details>
