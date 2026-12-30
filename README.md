# Bugnary

A debugger that shows why a C++ submission gives a wrong answer.

## Single-host production configuration

[compose.production.yml](compose.production.yml) is separate from the
development stack. Caddy serves the built React files and reverse proxies
`/api/*` and `/socket.io/*` to one API instance. Only Caddy publishes ports.
It defaults to loopback. The API and worker connect to an authenticated
MongoDB database and password-protected Redis over an internal network.
The worker has no HTTP listener or published ports. Its separate outbound
network permits Codeforces imports. Sandbox jobs still have no network.

### Local verification

Use Docker Engine with Linux containers, cgroup v2, Docker Compose v2 and
the Node/npm prerequisites below. On Linux export `DOCKER_GID` in the
test shell with the group ID described below. The local smoke test uses the existing
sandbox image. Run the following from the root.

```sh
npm ci
docker build -t bugnary-dev -f tracer/Dockerfile.dev tracer
docker build --network none -t bugnary-sandbox:step12 -f sandbox/Dockerfile .
node tests/production.mjs
node tests/production.mjs --client-close
node tests/extension-config.mjs
```

The first test builds an isolated Compose project, creates random credentials
and uses only loopback ports 18080 and 18443. It verifies Caddy's local
certificate with that project's CA, checks the invite and rate limits,
stops the worker to fill the queue, restarts it and checks a real trace
and live status. It checks exit codes and logs, then removes only that test
project and its disposable volumes. The default leaves the socket connected
at shutdown. The second run starts closing the client first. The last test builds the extension
in memory with example origins. Neither test requires a public domain.

### Server preparation and settings

Use a dedicated Linux x86-64 host with [AVX for MongoDB](https://www.mongodb.com/docs/manual/administration/production-notes/),
cgroup v2, CPU, memory, swap and PID controllers, and a local Docker daemon.
For light, invitation-only use, start with 2 vCPU, 4 GiB RAM and an 80 GiB SSD.
Prefer 4 vCPU, 8 GiB and 160 GiB for builds alongside the services.
These are estimates for one worker. Measure free disk space, queue delay,
trace growth, OOM events and compilation time before increasing load.

Use `.env.example` as the key list. Keep a private `.env.production` with
owner-only permissions, outside image layers and backups of source code.
Use different random hex strings of at least 32 random bytes each for
`MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, `REDIS_PASSWORD`, `JWT_SECRET`
and `INVITE_CODE`. Only MongoDB receives the root password. On first launch
[the initializer](ops/init-mongo.js) creates an application user with
read/write access only to the Bugnary database. To rotate MongoDB passwords,
update the database users as well as the environment file. Initialization
does not run again on existing volumes. Never share resolved Compose output
or raw container inspections, which can include secrets.

| Setting | Meaning and default |
| --- | --- |
| `PUBLIC_HOST` | Bare hostname, default `localhost`. [Caddy HTTPS](https://caddyserver.com/docs/automatic-https) uses a local CA for localhost. Public certificates require a real domain and correct DNS. |
| `BIND_ADDRESS`, `HTTP_PORT`, `HTTPS_PORT` | Default `127.0.0.1`, 80 and 443. Keep local tests on loopback. On a future public host, publish only the proxy and restrict administrator access separately. |
| `DOCKER_GID` | Numeric group owning the Linux socket, from `stat -c %g /var/run/docker.sock`. Default 0 for local Docker Desktop. |
| `PORT`, `WEB_ORIGIN`, `MONGO_URI`, `REDIS_URL` | Direct Node launches. Production Compose sets the internal URIs, port 3000 and browser origin derived from the proxy. |
| `VITE_API_URL` | Public web build origin for HTTP and Socket.IO. Blank uses the current origin. |
| `EXTENSION_API_URL`, `EXTENSION_WEB_URL` | Set both to the HTTPS proxy origin for a production panel. No paths, credentials or wildcards. Defaults are the development API and web app. Rebuild the extension and reload it after changes. |
| `REQUESTS_PER_MINUTE`, `AUTH_PER_MINUTE` | Production Express requests per IP, default 300, with a shared registration and login cap of 10. HTTP 429 indicates throttling. Limits reset on API restart. Keep one API instance behind exactly one trusted proxy. |
| `QUEUE_LIMIT` | Default 50 across sessions, stress jobs and imports. Includes active, waiting, paused, delayed and reserved work. Admission checks run atomically in Redis. A crashed reservation expires after 30 seconds. A full queue returns HTTP 503. |
| `TRACE_RETENTION_DAYS` | Production defaults to 7 days from session creation. Direct development runs clean up only when configured. The worker removes up to 100 old terminal sessions' trace chunks each minute. The owner gets HTTP 410 for expired traces. Submitted source, input, outputs, metadata, mistakes and backups have separate lifetimes. |
| `SLICE_MAX_DEPTH`, `SLICE_MAX_SIZE` | Default 64 links and 256 steps. |
| `SANDBOX_RUNTIME` | Default `runc`. Optional `runsc` requires separate validation below. |

Registration requires `inviteCode` when the private invite is set. Production
requires it. Give invited users only that code. It is reusable until rotated.
The API checks the supplied code before password hashing and never stores it
on the user. Only public origin settings belong in browser builds.

### Operations and limits

Validate configuration without printing resolved credentials with
`docker compose --env-file .env.production -f compose.production.yml config --quiet`.
For a prepared host the corresponding Compose commands are `up -d --build --wait`,
`ps`, `logs --tail=50 api worker` and `stop`, with the same file flags.
Back up MongoDB, Redis and Caddy data securely. Test restoration separately.
Avoid removing persistent volumes. Health checks cover the proxy, the API's
database and Redis availability, the worker heartbeat and image access,
MongoDB and Redis. Containers use `unless-stopped`. Monitor unhealthy
services explicitly because a failed health probe alone does not restart them.

The API logs status and duration without URLs, headers or bodies. Worker
logs use fixed messages and aggregate cleanup counts. Database and proxy
request logs are disabled. Docker rotates API and worker logs. Keep
diagnostic dumps private. SIGTERM stops new work and allows active requests
and worker jobs to drain. The API releases lingering WebSocket upgrades
after a two-second closing handshake window. The API has 40 seconds and the worker 3 minutes
of Compose stop grace. For long imports, wait for the queue to drain first.

**Docker socket risk.** Only the worker mounts the Docker socket. A process
with [Docker daemon control](https://docs.docker.com/engine/security/) can
mount host files and start privileged containers. Treat a worker compromise
as potential host takeover, including the other services and their secrets.
A non-root container user does not remove this authority. Keep Docker off
public TCP ports. Prefer a dedicated sandbox machine for untrusted workloads.
Never mount the socket or project in a submitted program's container.

**gVisor evaluation.** [Install runsc](https://gvisor.dev/docs/user_guide/install/)
on Linux 5.9+ and [register it with Docker](https://gvisor.dev/docs/user_guide/quick_start/docker/).
On a VM, try [systrap](https://gvisor.dev/docs/architecture_guide/platforms/)
first. It does not require nested KVM. Confirm that Docker lists runsc.
Before accepting submissions, use an isolated staging host to run
`SANDBOX_RUNTIME=runsc node sandbox/test.js` and the tracer, worker and
browser checks under the same runtime. The sandbox verifies real cgroup
files, procfs, mount flags, syscall filtering and limits before uploading
source. Virtualized kernel interfaces may differ. Failed checks must block
execution. Do not bypass them or increase limits. Measure Clang overhead,
especially under the 15-second compile and 256 MiB ceilings. gVisor does
not protect the host from a compromised Docker controller.

## Bugnary API

Use Node.js 22.22.2+, 24.15+ or 26+ and Docker Compose for all workspaces
and tests. Run these commands from the repository root. The npm workspaces
are `apps/api`, `apps/worker`, `apps/web`, `apps/extension` and `packages/shared`.

```sh
npm ci
docker compose up -d --wait mongo redis
npm test --workspace @bugnary/api
```

MongoDB listens on `127.0.0.1:27017` only. The named volume
`bugnary_mongo-data` persists across `docker compose down`. This local
development database has no MongoDB authentication. Keep it on loopback.
Tests create and remove a unique `bugnary_test_*` database on this local
instance, independently of the application's connection string.

Redis is published only on `127.0.0.1:16379` and uses the named volume
`bugnary_redis-data`. The API defaults to this Compose service. Set
`REDIS_URL` in the root `.env` only to override it. The tests use a unique
queue on the local service and remove it afterward.

For a fresh checkout, create the ignored root `.env` with this command.
It generates a secret without printing it and refuses to overwrite an existing file.

```sh
node -e "require('node:fs').writeFileSync('.env', 'MONGO_URI=mongodb://127.0.0.1:27017/bugnary\nJWT_SECRET='+require('node:crypto').randomBytes(48).toString('hex')+'\n', {flag:'wx'})"
```

For an existing `.env`, use `.env.example` as the key list. Set `MONGO_URI`
to the local database and `JWT_SECRET` to a private random signing key.
Both are required. Optional `PORT` defaults to 3000. Shell values take
precedence. Run `npm start` to connect to MongoDB and start the API.

Open [GET /api/health](http://localhost:3000/api/health) while the server
is running. A healthy API returns HTTP 200 and `{"status":"ok"}`. This
checks MongoDB connection state and Redis availability in the running API. Unknown routes return JSON with HTTP 404,
and malformed JSON returns HTTP 400. Error responses omit stack traces.

### Authentication

| Method and path | Request | Success |
| --- | --- | --- |
| `POST /api/auth/register` | JSON with `name`, `email`, `password`, optional `codeforcesHandle` and `inviteCode` when enabled | 201 with `user` and `token` |
| `POST /api/auth/login` | JSON with `email` and `password` | 200 with `user` and `token` |
| `GET /api/auth/me` | `Authorization: Bearer <token>` | 200 with the current `user` |

The shared Zod schemas normalize email addresses and reject unknown fields.
Passwords must be at least eight characters and at most 72 UTF-8 bytes.
The API stores bcrypt hashes with cost 12. Responses expose only the user
ID, email, name, optional Codeforces handle and creation date. JWTs expire
after one hour. Keep tokens and signing keys private.

Invalid inputs return 400, duplicate registrations return 409, and invalid
credentials or missing, invalid or expired bearer tokens return 401.

### Codeforces history import

Start the API and worker with MongoDB and Redis running. Use a bearer token
for all requests below. There is no profile screen in this step.

| Request | Result |
| --- | --- |
| `POST /api/auth/codeforces-handle` with `{"codeforcesHandle":"your_handle"}` | Saves a handle on the signed-in account. Use the handle alone, without a profile URL. |
| `POST /api/import/codeforces` with no body | Returns HTTP 202 with a queued job ID for the saved handle. |
| `GET /api/import/codeforces/:id` | Returns the owner's status, counts and any error. Another account gets 404. |

In PowerShell, with the login token already in `$token`, run the following.

```powershell
$api = 'http://localhost:3000/api'
$headers = @{ Authorization = "Bearer $token" }
$body = @{ codeforcesHandle = (Read-Host 'Codeforces handle') } | ConvertTo-Json
Invoke-RestMethod "$api/auth/codeforces-handle" -Method Post -Headers $headers -ContentType application/json -Body $body | Out-Null
$job = Invoke-RestMethod "$api/import/codeforces" -Method Post -Headers $headers
do {
    Start-Sleep -Seconds 2
    $result = Invoke-RestMethod "$api/import/codeforces/$($job.id)" -Headers $headers
    $result | Select-Object status, pages, processed, inserted, updated, error
} while ($result.status -in 'queued','running')
```

Repeat from `$job` to refresh verdicts. A completed job reports `done`.
Counts cover completed pages. `processed` includes unchanged submissions,
`inserted` counts new submissions and `updated` counts changed ones.
Problems are shared by site and external ID. Submission IDs are unique per
account and source. Changing handles keeps previously imported records.
Saving a public handle does not verify ownership of the Codeforces account.

The worker reads public [user.status](https://codeforces.com/apiHelp/methods#user.status)
pages of 500 from position 1 in descending ID order. It stores
[problem and submission metadata](https://codeforces.com/apiHelp/objects#Submission)
including tags, optional rating, verdict and UTC submission date. A missing
verdict becomes `PENDING`. No source code or Codeforces credentials are needed.
New submissions during a scan may appear on the next import.

Workers sharing Redis space requests at least 2.1 seconds apart to respect
the [Codeforces API limit](https://codeforces.com/apiHelp) of one call per
two seconds. One import per account can be active (409) and at most five
starts per minute are allowed (429). A large import uses the worker until
it finishes. A temporary outage or throttling gets at most one retry per page.
A terminal error returns `failed` or `partial` if pages were already saved.
Correct an `invalid_handle` or wait for `rate_limited` or `api_unavailable`
to clear, then start a new job. It scans from the beginning and safely
updates earlier records. Automated tests use saved responses only.

### Using the Profile page

Start the API, worker and web app, sign in and open **Profile** at
`/profile`. Enter a Codeforces handle, choose **Save handle**, then
**Import history**. The page shows queued and running states, then counts
for processed, new and updated submissions. The pencil edits the handle.
Previous imports stay in your account when you change handles.

If polling fails, **Check status** looks up the same job. You can leave the
page during an import and return in the same browser tab. A partial import
keeps completed pages. Import again to pick up missing records. Automatic
tests use synthetic history and never send handles to Codeforces.

- The initial view covers the past year. **Week**, **Month** and **Year**
  group submissions and mistake counts. **From** and **To** select the
  inclusive dates in the browser's time zone.
- Hover over or tap an activity cell to see the date and submission count.
  The darkest green means four or more submissions. For longer windows,
  **Earlier** and **Later** move through the heatmap.
- Weak topics, elapsed time to fix and solved counts use the selected
  dates. The revision queue always shows what is due now across all dates.
  LeetCode history is partial. Small samples show “not enough data”.
- In the debugger, choose **Add or correct mistake** on a finished session
  and select **Save label**. Choose a different category and save again to
  replace the label. Reopening a session restores its saved label, including
  automatic labels. Corrections count in the original label period.

### Deleting a Bugnary account

In **Profile**, select **Delete account**. Check the email, enter the current
password and choose **Permanently delete my account**. Cancel closes the
form without sending a request. Successful deletion signs you out and
invalidates existing tokens. This is permanent. It leaves your Codeforces
account and the shared problem catalog intact.

`DELETE /api/account` requires a bearer token and a JSON body containing
only `password`. The server uses the token's account, checks the password
again and returns HTTP 204 on success. Incorrect passwords return 403.
The endpoint limits confirmation attempts to five per minute per account.

Deletion removes the user, sessions, trace chunks, stress tests, imports,
submissions, mistakes, revisions and their queued jobs. A running sandbox
may finish under its existing limits. The worker discards late results and
removes the locked job after it finishes. The API waits for admitted writes
to finish before cleanup. MongoDB and Redis do not share a transaction.
If cleanup returns 409 or 503, check the service status before trying again.
Tests use isolated databases, queues and disposable accounts.

### Private profile statistics

Send the signed-in user's bearer token to
`GET /api/profile/stats?range=week&from=2025-01-01&to=2025-01-05&timeZone=Asia%2FKolkata`.
The route reads the account from the token and rejects unknown parameters,
including `userId`. Responses are private and may not be cached.

| Parameter | Meaning |
| --- | --- |
| `range` | Group by `week` (default, starts Monday), `month` or `year`. |
| `timeZone` | IANA zone such as `Asia/Kolkata` or `America/New_York`. Defaults to UTC. |
| `to` | Last local date, inclusive, in `YYYY-MM-DD`. Defaults to today in the chosen zone. |
| `from` | First local date, inclusive. Defaults to the start of the period containing `to`. |

In PowerShell, with the API running and a login token in `$token`, use

```powershell
$headers = @{ Authorization = "Bearer $token" }
$url = 'http://localhost:3000/api/profile/stats?range=month&from=2025-01-01&to=2025-12-31&timeZone=Asia%2FKolkata'
Invoke-RestMethod $url -Headers $headers | ConvertTo-Json -Depth 6
```

- All counts exclude `PENDING`, `SUBMITTED`, `TESTING` and `SKIPPED`.
  `OK`, `ACCEPTED` and `AC` count as accepted. `acceptanceRate` is
  accepted submissions divided by judged submissions, including repeats.
- `submissionsByPeriod` labels each bucket by its local start date, even
  when the query covers part of the period. `activityByDay` uses local
  dates. Omitted periods and days have zero submissions.
- `weakTopics` considers distinct problems attempted in the window.
  Use each problem's first recorded judged attempt, including earlier
  history, and its solved status through the end date. Each tag counts
  once per problem. Topics need five problems. Rank by wrong-first share
  then unsolved share, both descending, then by topic name.
- `elapsedTimeToFix` includes problems first accepted in the window after
  a failed first attempt. Measure from that first failure to the first
  acceptance in UTC seconds, including breaks and time before the window.
  The median averages the two middle values for an even sample.
- `solvedByRating` counts each problem on its first recorded acceptance
  only. Missing ratings use `unrated`. For simultaneous submissions, earlier
  numeric external IDs come first, followed by database ID to break ties.
- Shares are fractions from 0 to 1. Counts stay visible for small samples.
  The API returns `"not enough data"` for the acceptance rate below five
  judged submissions, for the median below five fixes, and for the topic
  list when no topic qualifies. Results reflect recorded history only.

### Mistakes and revisions

These routes require a bearer token and use the signed-in user's records.

Send `POST /api/mistakes` with the ID of a session you own and one category.

```json
{ "sessionId": "507f1f77bcf86cd799439011", "category": "off_by_one" }
```

The API returns the saved label with HTTP 200. The owner-only
`GET /api/sessions/:id/submission` response includes `mistake` when a
label exists, with its session ID, category, origin and creation date. A missing or foreign session
returns 404. Only the following categories are valid.

- `off_by_one`, `overflow`, `out_of_bounds`, `uninitialised`, `wrong_transition`
- `wrong_base_case`, `missed_edge_case`, `state_not_reset`, `too_slow`, `other`

Each session has at most one label. The worker maps only the tracer warnings
`signed_overflow`, `out_of_bounds` and `uninitialized_read` to `overflow`,
`out_of_bounds` and `uninitialised` respectively. It never infers a category
from output, a timeout or an error message. A user label takes precedence.
Corrections retain the original label date and replace the previous count.

`GET /api/profile/stats` includes `mistakesByPeriod` using the same local dates,
Monday weeks and range as submission counts. Omitted categories have zero
labels. For example, a weekly entry can look like this.

```json
{ "start": "2024-12-30", "counts": { "wrong_base_case": 1, "overflow": 1 } }
```

`GET /api/profile/revisions` returns `{ "revisions": [] }` when nothing is due.
Each due entry includes `problem`, `stage` and UTC `dueAt`, earliest first.

1. The latest judged non-accepted submission starts stage 1. The due dates
   are 3, 7 and 21 elapsed days from that submission, each day lasting 24 hours.
2. Each acceptance at or after the current due time clears one stage. Early
   acceptances leave it unchanged. A late acceptance may leave the next
   milestone already due. Clearing stage 3 removes the problem.
3. Another wrong attempt restarts stage 1. Pending and skipped submissions
   are ignored. A session label alone does not create a judged submission.

The API refreshes the saved schedule from recorded submission history on
each read. This covers earlier imports and corrected verdicts. Repeating a
read or importing unchanged history never advances a stage.

### Sessions

Send a bearer token with every request. The API gets the owner from the
verified token. It rejects client-supplied `userId`, `status` and other
unknown fields.

| Request | Result |
| --- | --- |
| `POST /api/sessions` | HTTP 201 with `id` and status `queued` |
| `GET /api/sessions/:id` | HTTP 200 with `id`, `status` and `error`. Other users' sessions and missing IDs both return 404. |
| `GET /api/sessions/:id/submission` | Owner-only source, input, optional expected output, site, status and error. Missing or foreign sessions return 404. |
| `GET /api/sessions/:id/trace?chunk=0` | HTTP 200 with `index` and up to 250 ordered `events` for the owner. |
| `GET /api/sessions/:id/slice?step=7` | HTTP 200 with ordered `steps`, causal `edges`, `missing` links and a `truncated` flag for a recorded write. |

Send a JSON object with `site` (`web`, `leetcode` or `codeforces`), nonblank
`code` and string `input` (which can be empty). Optional fields are
`problemId` (a string), `expected` and `language`. The only accepted language
is `C++17`, also the default. Code is limited to 64 KiB. Input and expected
output are limited to 256 KiB each, measured in UTF-8 bytes. The JSON body
limit is 1 MiB. Invalid fields return 400 and oversized requests return 413.

Each API process allows 10 authenticated creation attempts per user per
minute, including rejected attempts. Further attempts return 429. Fetches
do not use this quota. Restarting the process resets its counters.

The API saves the session in MongoDB before adding a job to the BullMQ
`bugnary-sessions` queue. Job data contains only `sessionId`. A queue failure
marks the session `failed` and returns HTTP 503 with its ID and a generic error.

### Stress testing two C++17 solutions

Start the same local API and worker used for sessions. Rebuild the sandbox
image to include the untraced wrapper. Open the web app, sign in and choose
**Stress Test**. Use **Load example** to fill all three C++17 programs and
the size, then choose **Run stress test**. The generator prints size plus
seed. The solution adds one to the square for inputs of four or more.

| Case | Size | Seed | Input | Solution output | Brute output |
| --- | --- | --- | --- | --- | --- |
| Original | 6 | 1 | 7 | 50 | 49 |
| Smallest found | 1 | 3 | 4 | 17 | 16 |

**Debug this input** opens a normal session with the tested solution,
the smallest input found and the brute output as the expected output.
Step through the example to find where `answer` changes from 16 to 17.
**Back to stress test** returns to both cases and your draft, even when
the tracer rejects the solution. These stay in memory in the current tab
until you replace them, reload or log out. Editing the draft leaves the
last result tied to the submitted code. Run again to test your changes.

#### Debug a maximum-subarray bug

Find the largest sum of a **nonempty** contiguous part of an array. In
**Stress Test**, paste the three files below and set **Size** to `5`.

| Field | File |
| --- | --- |
| Solution | [Kadane's algorithm with a bad initial value](tests/samples/stress/max_subarray_bug.cpp) |
| Brute force | [Check every nonempty subarray](tests/samples/stress/max_subarray_brute.cpp) |
| Generator | [Generate negative numbers](tests/samples/stress/max_subarray_generator.cpp) |

Choose **Run stress test**. Seed 1 gives `-5 -2 -8 -5 -2`. The best sum is
`-2`, but the solution prints `0`. The smallest case found has one element.

```text
1
-5
```

Choose **Debug this input**, go to **Last** and click the value of `best`.
Line 16 computes `ending = -5`, but line 17 keeps the larger value `0`.
Click the line 13 entry in the slice. Initializing `best` to zero lets an
empty subarray win even though the only legal choice is `-5`.

Choose **Back to stress test**, replace line 13 with `int best = a[0];`
and run again. The corrected solution should match the brute force for
20 seeds. This generator covers only negative arrays. Other inputs may
still fail.

#### Stress test API

- `POST /api/stress-tests` takes exactly `code`, `brute`, `generator` and
  `size`. The three source strings must be nonblank and at most 64 KiB
  each. Use an integer size from 1 to 100000. The API allows five creation
  requests per minute per account. HTTP 201 returns a queued job ID.
- `GET /api/stress-tests/:id` returns the state and results. Both endpoints
  require a bearer token. A foreign or unknown ID returns 404. The API
  sends only the job ID to BullMQ. It never returns the three sources.
- A normal generator reads `seed size` from stdin, separated by a space,
  and prints one complete UTF-8 test input. For a `class Solution` generator,
  use one public method with two `int` or `long long` arguments in that order.
  A returned string supplies raw input including any newlines. Other supported
  return types produce one serialized value.
- Each candidate may use a normal `main()` or the supported `class Solution`
  signature described below. Both receive the same generated bytes. For a
  method, generate one JSON argument per line. Give normal programs matching
  output formatting. Keep each seed independent of files or prior runs.
- The worker compiles each program once in its own fresh Step 12 container.
  Each seed starts a new process in the same container for that role.
  No trace is generated. The runner compares stdout after removing trailing
  whitespace. Leading and internal whitespace count. The first difference
  ends the initial search and starts a bounded search for a smaller case.

| Limit | Value |
| --- | --- |
| Initial seeds | 1 through 20 at the requested size |
| Shrinking | Up to 8 smaller sizes and 3 seeds per size, using the remaining time |
| Total work | 40 seconds including sandbox setup and compilation. Cleanup follows even on timeout. |
| Compilation | Up to 15 seconds per program within the shared budget |
| Execution | 2 seconds per program per seed |
| Output | 64 KiB combined stdout and stderr per execution |

Poll while the status is `queued` or `running`. A `mismatch` includes the
first differing seed. A `no_mismatch` result covers the tested seeds only.
It does not prove correctness. An `error` names the active `program`
(`generator`, `brute` or `solution`), a reason and a short message.
`total_timeout` applies to the whole job. A `failed` job indicates a queue
or worker problem. The `tested` count includes completed comparisons in
the initial search only.

#### Shrinking a mismatch

The runner reuses the compiled programs and the original 40-second deadline.
It changes the generator's size argument without editing generated input or
either solution. It tries size 1 first, checks small ranges in ascending order
and probes the midpoint of larger ranges. At each size it tries the original
failing seed and up to two subsequent seeds, wrapping from 20 to 1.

A candidate replaces the best case only if generation and both runs succeed
and the outputs still differ. Program errors skip that candidate. A timeout
or output limit stops shrinking immediately and preserves the best verified
case. All containers are then removed.

For new mismatches, `GET /api/stress-tests/:id` includes these fields.

| Field | Meaning |
| --- | --- |
| `original` | First mismatch, including `size`, `seed`, `input`, `bruteOutput` and `solutionOutput`. The top-level case fields also describe this case. |
| `smallestFound` | Same fields for the lowest generator size found. If no smaller case was found, this equals `original` and the message says so. |
| `shrinkAttempts`, `shrinkErrors` | Number of candidate runs started and number skipped for program errors. |
| `shrinkStop` | Present when a limit stopped the search, such as `timeout`, `total_timeout` or `output_limit`. |

**Smallest found** refers to the generator size. The input text can stay
the same or even grow. The search can miss a failing size or seed, especially
when failures occur at scattered sizes.

#### Reproduce the known mismatch in PowerShell

Use a local login token in `$token`. Run from the repository root with the
default API port, replacing the port if needed.

```powershell
$headers = @{ Authorization = "Bearer $token" }
$url = "http://localhost:3000/api/stress-tests"
$body = @{
  code = Get-Content -Raw tests/samples/stress/bug.cpp
  brute = Get-Content -Raw tests/samples/stress/brute.cpp
  generator = Get-Content -Raw tests/samples/stress/generator.cpp
  size = 5
} | ConvertTo-Json
$job = Invoke-RestMethod -Uri $url -Method Post -Headers $headers -ContentType 'application/json' -Body $body
do {
  Start-Sleep -Seconds 1
  $result = Invoke-RestMethod -Uri "$url/$($job.id)" -Headers $headers
} while ($result.status -in 'queued','running')
$result
```

The generator adds the seed to 5. At seed 3 it prints 8. The brute returns
64 and the buggy method adds one, returning 65. With enough time, the
smallest found has size 3 and seed 5. Both pairs produce the same input, 8.
Inspect `$result.original` and `$result.smallestFound` to compare them. Run `npm.cmd test -w @bugnary/api` and then
`npm.cmd test -w @bugnary/worker` for request and sandbox coverage.

### Running the worker

Build the images in the sandbox section below. With MongoDB and Redis running,
start the API with `npm start` and run `npm run worker` in a second terminal
from the repository root. Both processes use the same MongoDB and Redis
settings. Starting the worker also processes existing queued sessions.

Each worker handles one job at a time. It loads the code and input from
MongoDB and passes them to the sandbox without database, Redis or JWT
credentials. A successful submission
moves from `queued` through `compiling` and `running` to `done`. A job can
also end in `compile_error`, `unsupported`, `timeout` or `runtime_error`.
Output limit errors count as runtime errors. Error text is capped at 500
characters. BullMQ retries infrastructure failures once after one second.
A second failure marks the session `failed`.

For `done` or `runtime_error`, fetch chunks starting at zero (the default).
Increment the index until HTTP 404 signals the end of the published trace.
Pending traces and other users' traces also return 404. Invalid chunk
parameters return 400. A missing chunk within the published count returns
503 so the player can retry. For older sessions without a count, a later
chunk proves a gap, but a missing final chunk cannot be distinguished from
the end.
Only the final attempt's chunks are visible. Retries replace partial results.

Run `npm test` for API, worker, web and extension tests in sequence. Backend tests use temporary databases
and queues on the local services. The worker tests require the sandbox image.
Run the sandbox and tracer suites separately using the commands below.

### Live session updates

With the API and worker running, open a third terminal in the repository root.
Run `npm run demo` to register a fresh test account, submit a C++17 sum,
print live statuses and fetch the final session and first trace chunk. Each
run leaves a test account and session in the configured database. The script
uses the local API port and keeps credentials out of its output.

Connect a Socket.IO client to the API origin with `auth: { token }` using
the JWT from registration or login. Connect before submitting and listen
for `session:status`. The queued event can precede the POST response. Match
events by `sessionId`. A typical event looks like this.

```json
{"sessionId":"65b10b4ad011c933a47cb280","status":"running","error":null}
```

The server verifies the account, assigns its private room and disconnects
at token expiry. The API sends the initial queued state after saving the
session. The worker publishes transitions through Redis Pub/Sub after each
MongoDB update. The API looks up the owner before forwarding each event.
Errors are null or at most 500 characters.

Live events are not replayed. After reconnecting, use the authenticated
session GET to refresh the current state and the trace GET for stored events.
Use a fresh login if the token expired.

## Web app on Windows PowerShell

Start Docker Desktop in Linux container mode. Use the repository root in
each PowerShell terminal. Configure the root `.env` as described above.
For a fresh checkout, install dependencies and build the two images once.

```powershell
npm.cmd ci
docker build -t bugnary-dev -f tracer/Dockerfile.dev tracer
docker build --network none -t bugnary-sandbox:step12 -f sandbox/Dockerfile .
```

In terminal 1, start the local services and API.

```powershell
docker compose up -d --wait mongo redis
npm.cmd start
```

In terminal 2, start the worker. This also processes existing queued jobs.

```powershell
npm.cmd run worker
```

In terminal 3, start Vite.

```powershell
npm.cmd run web
```

Open the URL Vite prints, normally [http://127.0.0.1:5173](http://127.0.0.1:5173).
Vite forwards `/api` and `/socket.io` to the local API using the root
`PORT` setting (default 3000). Restart Vite if the port changes.

Create an account or log in. The tab stores its JWT in `sessionStorage`.
Logout or an authenticated 401 clears it. Paste C++17 code, add input and
optionally expected output, then select **Run code**. Expected output is
stored without comparison. The page follows the current submission over
Socket.IO, checks status after reconnecting and refreshes active jobs every
five seconds in case an event was missed.

### Navigating a trace

After a successful run or a runtime error, the page loads the recorded
events in chunk order. The worker saves the chunk count with the final status.
If loading fails, **Retry** reloads the chunks without running the code again.

The timeline starts at the first event. Drag the slider or use these controls.

| Button | Key | Action |
| --- | --- | --- |
| First | Home | Jump to the first event |
| Back | Left arrow | Move back one event |
| Next | Right arrow | Move forward one event |
| Last | End | Jump to the last recorded event |

The highlighted line scrolls into view as you move. The details show the
step, type, source line, target, value and warning. Keyboard shortcuts leave
text fields alone. Empty traces show a message. A single event stays selected
with navigation disabled. A truncation notice means later events were dropped.

Use **Edit submission** to change the draft and **Back to trace** to return
to the same event in the original submitted code. Submitting another job
replaces that trace. Reloading the page clears the current submission view.

### Following function calls

Submit [factorial.cpp](tests/samples/factorial.cpp) with empty input and
move to step 14. **Call stack** lists the active frames, newest first.
The highlighted frame is `factorial(n = 1)`. Each row shows the live
parameter values and source line. A waiting caller shows the line where
it invoked its child. The frame remains on the stack through its return
and leaves at `frame_exit`.

**Recursion tree** uses D3 to lay out SVG nodes. Each node shows the
original arguments and, once reached, the return value (including
`false`, `0` or `void`). The number identifies the invocation. Select
a node or stack row to jump to its call step. Select `main` to go to the
first event. Rewinding removes later calls and hides future results.
Try [fibonacci.cpp](tests/samples/fibonacci.cpp) at step 80 to see the
second branch start after the first branch returns 5.

Scroll the tree in either direction. It shows up to 120 nodes including
`main`, keeping the active path and then the earliest calls that fit.
A notice reports the number hidden. This display limit does not remove
trace events or affect slicing.

An open call at the end of a partial trace is marked **Unfinished**.
When a timeout removes the container before a trace can be collected,
the player reports that no call trace is available. Programs without
user calls show a short message. Older traces without argument metadata
show `?`. Rebuild the sandbox image and resubmit to see arguments.

### Inspecting variables

The Variables panel shows the state immediately after the selected event.
It replays writes through that position, so stepping backward removes later
changes. Blue marks reads, green marks writes and a split background marks
both. A question mark means the value is unknown or uninitialized. A real
zero, including an implicit C++ zero initializer, appears as `0` once recorded.

The label beside each name shows the first recorded line and the
`frame:declaration` pair. Each pair has independent storage, including when
names match. A `scope_exit` removes a block or loop variable. A `frame_exit`
removes the remaining locals and parameters of one invocation. Stepping
back over either event restores those values. Repeating an uninitialized declaration
resets it to unknown. Arrays and vectors show zero-based indices, 12 per
page. The panel opens at an accessed index and links to other accessed pages.
For truncated traces the panel only reconstructs state up to the last event.

Try [the variable sample](tests/samples/variable_state.cpp) with empty input.
At step 12 the two variables named `x` hold 2 and 9. At step 13 the inner
`x` disappears. Step 15 reads and writes `a[1]`, changing it from 2 to 4.

If upgrading from an older tracer, rebuild the runtime from the repository
root and submit again. Old traces lack the identity and size metadata.

```powershell
docker build --network none -t bugnary-sandbox:step12 -f sandbox/Dockerfile .
```

### Explaining a value

Click a scalar or indexed value to follow its most recent write at or before
the current timeline position. A question mark with no recorded write shows
a message. The dependency list stays on the selected write while you click
individual rows to move the timeline. Click a different value to change the
selection. Arrows point from a cause to a later step that used it.

- **data** follows a recorded read back to its source write or return.
- **condition** follows the branch that controlled an event. The branch's
  own reads and any enclosing conditions are included.

For example, run [off_by_one.cpp](tests/bugs/off_by_one.cpp) with empty input,
go to step 7 and select `sum`. The slice includes steps 1, 3, 4, 5 and 7.
Step 4 supplies `i = 0` to the check at step 5. That check, `i < 1`, allowed
the addition at step 7. The later failed check is outside this write's history.

The API accepts a single positive `step` up to 20,000. When starting at a
sort, include the zero-based destination cell as well, for example
`GET /api/sessions/:id/slice?step=26&index=1`. Invalid queries return
400. An absent write, unpublished trace or another user's session returns
404. The service reads chunks from the owner's published attempt as needed.
Each step appears once in ascending order. Each edge has `from`, `to` and
`kind`. The web app uses these step numbers to find source lines and values
in the loaded trace.

Set `SLICE_MAX_DEPTH` (default 64 links, minimum 0) and `SLICE_MAX_SIZE`
(default 256 steps, minimum 1) in the root `.env` and restart the API to
change limits. The selected write counts as one step at depth zero. The API
sets `truncated` when the limits exclude a dependency. Broken links are
listed separately in `missing`. A truncated execution trace has its own
notice on the timeline.

### Web checks

Run just the component tests or check the production build with

```powershell
npm.cmd test -w @bugnary/web
npm.cmd run build -w @bugnary/web
```

### Phase 3 browser check

Run the following from the repository root after installing dependencies
with `npm.cmd ci` and building the sandbox image. Playwright uses installed
Google Chrome by default. For installed Microsoft Edge set
`$env:BUGNARY_BROWSER = 'msedge'` in PowerShell before running the test.

```powershell
docker compose up -d --wait mongo redis
npm.cmd run test:e2e
```

The test starts Vite, the API and a separate worker on a temporary MongoDB
database and Redis queue. Both C++ programs run through the Docker sandbox.
In one 1366 × 768 browser page the test registers a temporary account,
submits `tests/bugs/off_by_one.cpp`, steps in both directions and checks
the four contributing steps and the selected write. It jumps back to the
initial sum using the slice.

The second program produces 521 events. The test hides the middle chunk
from the API, verifies the error, restores the chunk and retries. It checks
all four keyboard controls and full visibility of the selected line. A
test-only depth limit of four links triggers the truncation notice.
The recursion test runs both samples through the same services and checks
frame navigation in both directions. Screenshots stay in the ignored
`build/phase3/` and `build/phase4/` directories. Each run replaces
the previous images. Run this check separately from `npm.cmd test`.

## Standalone Docker sandbox

Run from the repository root with Node.js and Docker Desktop using Linux
containers and cgroup v2. Build the development image once, then the
non-root sandbox image. The sandbox build context uses an allowlist of
tracer files. No API, worker, MongoDB or Redis service is needed.

```sh
docker build -t bugnary-dev -f tracer/Dockerfile.dev tracer
docker build --network none -t bugnary-sandbox:step12 -f sandbox/Dockerfile .
node sandbox/runner.js tests/samples/arrays.cpp
node sandbox/test.js
```

The CLI accepts a source path and an optional input file path. It prints
one JSON result with the status and, on success, stdout and the trace.
The older PowerShell tracer command below is for trusted local examples.
Use the standalone runner for isolated jobs.

Every job starts a fresh container as UID/GID 65534. The runner checks the
Docker configuration and effective kernel limits before sending source.
The root filesystem is read-only. A 32 MiB executable tmpfs at `/tmp`
holds the job files. There are no host mounts, Docker socket, project files
or application credentials. Docker networking is disabled. The runner drops
all capabilities, sets no-new-privileges and requires the seccomp filter,
one CPU, 256 MiB RAM, zero additional swap and a maximum of 64 processes.

The host uses fixed Docker commands with shell execution disabled. Source
and input travel over stdin. Rewriting and compilation share 15 seconds.
Execution gets 5 seconds. Combined program stdout and stderr are limited to
1,000,000 bytes. The trace is separate, with at most 20,000 events and a
16 MiB collection limit. A timeout or excess output triggers forced container
removal. Cleanup is checked on every exit. The image also has a 45-second
fallback lifetime for a disconnected runner.

To tighten limits for a job, pass an options object to the JavaScript API.
Each setting must be a positive integer at or below the default.

```js
import { runJob } from './sandbox/runner.js';

const result = await runJob({ code, input }, {
  compileMs: 12000, runMs: 3000, outputBytes: 500000, traceEvents: 10000,
});
```

The test script runs one check at a time and stops on the first failure.
It uses a bounded, single-parent PID pressure test and one allocation over
the memory ceiling. The fixed PID, filesystem and network probes run under
the same limits without depending on the tracer accepting unsupported APIs.
They check kernel enforcement separately from language rejection. Docker
isolation still relies on the host kernel and Docker daemon.

## Chrome side panel for manual practice

**Practice only. Do not use during live contests.**

Paste code and input manually. Automatic page reading is deferred. The
extension has no LeetCode or Codeforces site access or content scripts and cannot detect contest
pages. It sends your submission only when you click **Debug this**.

1. Install the dependencies and set up the root `.env` as above. Start Docker
   Desktop and run these commands from the repository root in PowerShell.

   ```powershell
   docker compose up -d --wait mongo redis
   npm.cmd run build -w @bugnary/extension
   ```

2. With the sandbox image built, start `npm.cmd start`, `npm.cmd run worker`
   and `npm.cmd run web` in three terminals. Create an account at
   [Bugnary](http://127.0.0.1:5173) if needed.
3. In Chrome 116 or later, visit `chrome://extensions`, turn on **Developer mode**,
   click **Load unpacked** and select **apps/extension/dist**. Pin Bugnary and
   click its toolbar icon to open the side panel.
4. Log in. Choose **LeetCode · class Solution** and paste [Two Sum](tests/samples/solution.cpp) into **Solution**.
   Paste the following two lines into **Input**.

   ```text
   [2,7,11,15]
   9
   ```

5. Click **Debug this** once. Watch for **Done** or a diagnostic. **Open debugger**
   opens `/sessions/<id>`. Sign in with the same account in the new tab.
   The tab uses its own login. Click **Last** to check the result at step 25.
   The returned indices are 0 and 1.

Code and input stay in panel memory until you click **Debug this**. The extension
keeps the JWT in `chrome.storage.session`. Only the session ID travels in the
debugger URL. Log out separately in the panel and web tab. If the API is
offline, start it and submit again. Closing the panel discards the draft.

In development, the API and Socket.IO accept browser origins only from
`http://127.0.0.1:5173` and
`chrome-extension://fgcegcnpihpjjjphcjmadbdgolkkedif`. The public manifest
key pins the unpacked ID. Production replaces the development web origin
with the configured HTTPS web origin. Clients without an Origin header still need a JWT
for protected requests. By default Chrome host permissions cover HTTP localhost across
ports. The built extension's connection policy limits HTTP and WebSocket
traffic to the local API port (default 3000). After changing `PORT` or
extension files, rebuild and click **Reload** on the extension card. A custom
API build scopes permission to its configured API host and restricts HTTP
and socket connections to that origin's exact port.

Run `npm.cmd test -w @bugnary/extension` for panel tests. The unpacked
extension test needs a separate Playwright Chrome for Testing installation.
Run `npx.cmd playwright install chromium --no-shell` once, then
`npm.cmd run test:e2e -- extension.spec.js` with the local data services
running. It opens the actual panel document in an isolated browser profile.

### Codeforces practice by manual paste

Choose **Codeforces · main()** in **Program format**. Paste the full C++17
[positive-sum example](tests/samples/codeforces_bug.cpp) into **Solution**
and paste all test cases into **Input** as standard input.

```text
2
2
-2 -3
3
2 -1 5
```

Click **Debug this**, then **Open debugger**. Each case should sum only
positive values. The expected answers are 0 and 7 on separate lines.
The buggy program prints 1 and 8. Go to step 53 while the second case is
still in scope and click `sum`. Follow the data arrows through steps 41
and 34 to step 1 on line 7. Change `START` from 1 to 0 and submit again.

| Pattern | Trace support |
| --- | --- |
| `<bits/stdc++.h>`, `using namespace std`, `endl`, `while (t--)` | Supported. The branch reads the old count. Each iteration has its own local lifetimes. |
| Stream setup | Standalone `ios::sync_with_stdio(false)`, `ios_base::sync_with_stdio(0)`, `cin.tie(nullptr)` and `cin.tie(0)` keep their original calls. Arguments with side effects are rejected. |
| `typedef` and `using` | File and block aliases for supported scalar, string and vector types. |
| Global constants | Const `int` and `long long` before main with constant numeric initializers, including simple arithmetic on earlier constants. Traced once in the main frame. Mutable globals and conditional initializers are rejected. |
| `std::sort` | Whole `vector<int>` or `vector<long long>` in ascending or descending order. See below for the accepted forms. |

Run `node --test tests/check_step42.mjs` after rebuilding the sandbox.
It checks output against the original programs, dependencies and rejection lines.

### Tracing a whole-vector sort

Use one of these standalone C++17 calls on a named vector or a vector
reference. Use the algorithm header or `bits/stdc++.h`.

```cpp
std::sort(v.begin(), v.end());
std::sort(v.begin(), v.end(), std::greater<>());
std::sort(v.rbegin(), v.rend());
```

The matching typed `std::greater<int>()` or `std::greater<long long>()` also
works. Partial or mixed ranges, arrays, strings, matrix rows, custom
comparators and reverse iterators combined with a comparator are rejected
with the original source line.

The real call runs once. One `sort` event records the direction, `oldValues`,
the resulting array in `value` and the prior write step at each original
position in `fromSteps`. Large integers remain decimal strings. The size
history stays unchanged. The timeline previews both orders. Step back to
inspect the old cells and their write history.

Click a sorted cell to follow its value through the sort. The slice groups
matching positions in `sorts[step]` with `before` and `after` indices. Equal
values cannot be distinguished. All possible sources are considered under
the slice limits. These links explain value origins, not internal comparisons.
Sort snapshots have a combined 4 MiB budget per trace to bound storage.
If the next snapshot would exceed it, logging stops and the trace is marked
truncated. Execution continues under the sandbox limits.

Try [sort_bug.cpp](tests/samples/sort_bug.cpp) with this input.

```text
2
9 4 5
6 1 8
```

The minimum scores are 4 and 1. The program prints 5 and 6. At step 29,
click `answer`. Step 26 moved the 6 from `scores[0]` to `scores[1]`.
Step 27 selected index 1 on line 12. Change that index to 0.
Run `node --test --test-concurrency=1 tests/check_step42.mjs tests/check_step43.mjs`
with the rebuilt sandbox to check supported and rejected cases.

## Debug a Solution method through the API

Start MongoDB, Redis, the API and the worker as above. Rebuild the sandbox
after updating the tracer with `docker build -t bugnary-sandbox:step12 -f sandbox/Dockerfile .`.
Send an authenticated `POST /api/sessions` with this JSON body.

```json
{
  "site": "leetcode",
  "code": "class Solution { public: vector<int> pairAt(vector<int>& a, int target) { if (a[0] + a[1] == target) return {0, 1}; return {}; } };",
  "input": "[2,7,11,15]\n9"
}
```

The owner can poll `GET /api/sessions/:id`. When the status is `done`,
`output` contains the answer as text, here `"[0,1]"`. The worker keeps
output out of live status messages. To inspect the decision, use
[Two Sum](tests/samples/solution.cpp) with the same input. Fetch
`GET /api/sessions/:id/trace` and find the final `result` write. Request
`GET /api/sessions/:id/slice?step=25` for that sample. The slice goes
through the return on line 7 and the helper on line 2.

- Supply one public entry method in `class Solution`. Define helpers inside
  the class as private or protected methods. Omit `main`. Standard headers
  for the supported types and `using namespace std` are provided.
- Parameters and results can be `int`, `long long`, `bool`, `char`, `string`,
  `vector<int>` or rectangular `vector<vector<int>>`. Named parameters
  can also be mutable or const lvalue references. Return by value.
  Helpers may return `void`. Data members, inheritance, overloaded public
  entries and default arguments are unsupported.
- Use one JSON value per line in declaration order. Use decimal integers,
  `true` or `false`, quoted strings, a quoted single byte for a character,
  arrays such as `[2,7]` or matrices such as `[[1,2],[3,4]]`.
  Leave input empty for a method with no parameters. The wrapper reads
  stdin at runtime. The rewriter never receives the input.
- Bad arguments give `runtime_error` and an input diagnostic. Unsupported
  methods and fields give `unsupported`. Compiler errors and trace events
  refer to the submitted lines. The normal tracer and sandbox limits apply.

Run `node --test tests/check_step29.mjs` for sandbox checks, then
`npm test -w @bugnary/worker` for the API and queue integration.

## C++17 tracer support

The command-line tracer rewrites a copy of one C++17 file and saves a JSONL
trace. The function reader can inspect a wider range of programs than the
rewriter can instrument.

| Area | Supported by the tracer | Outside the current subset |
| --- | --- | --- |
| Program | One C++17 file with parameterless `main` or a `Solution` entry method, nested blocks, basic `cin` and `cout`, limited global constants for `main` as above | Other global and static storage, general preprocessor directives, arbitrary headers and library calls |
| Integers | Local `int` and `long long`, including const values, checked arithmetic, comparisons, scalar `+=` and `-=`, binary `min` and `max`, `abs`, `swap` and whole-vector `std::sort` as above | Other integer widths and unsigned declarations, general bitwise and shift expressions, other scalar compound assignments and nested assignments |
| Characters and strings | `char` and `std::string` values, mutable and const references, indexed bytes, input, concatenation, comparison and range loops | C-style character buffers, wide strings and other string methods such as `substr`, `find` and `erase` |
| Booleans | Local `bool`, input, assignments, logical expressions, conditions, by-value parameters and results | Boolean compound assignments, `bool[]`, `vector<bool>` and free-function Boolean references |
| Arrays | Fixed-size 1D and 2D `int` arrays, indexed reads, writes and compound updates | Other element types, variable-length arrays, higher dimensions, array parameters, incrementing an index inside an array subscript |
| Vectors | `vector<int>` and `vector<long long>` with `size`, `empty`, `back`, `push_back` and `pop_back`. Rectangular 2D vectors of either integer type, runtime sizes, initializer lists, indexed operations, mutable and const references including rows | Matrix row insertion or resizing, other element types, ragged rows, higher dimensions, copying and whole-vector assignment, temporary vector arguments, iterators and methods including `at`, `resize`, `clear`, `begin` and `end` |
| Control | `if/else`, `while`, range loops on named vectors and strings, `for` with a condition and optional `++`, `--`, `+=` or `-=`, `break`, `continue`, short-circuit checks and scalar `?:` | `do-while`, missing loop conditions, condition declarations and assignments, `if` initializers and `switch` |
| Free functions | Direct calls, recursion up to 64 active user calls, named `int`, `long long`, `bool`, `char` and `std::string` values, vector and text references, scalar, string and `void` returns | Other parameter and result types, numeric references, vectors by value, indirect calls, lambdas, default arguments and variadic functions |

Version 1 explicitly excludes user pointers, classes other than `Solution`,
user templates, threads, file and network access, and map/set visualization.
The rewriter also rejects map/set use even when no visualization is needed.
Unsupported constructs are reported with their original source line. The
first unsupported header can stop processing before the body is inspected.

### Phase 4 acceptance checks

| Check | Result | Evidence |
| --- | --- | --- |
| Trace a buggy knapsack through its table | PASS | Chrome displayed all 18 cells of the 3 × 6 table. The final cell held 6 instead of 7. |
| Distinguish recursive frames and identical names | PASS | At factorial step 15 the five parameters named `n` had values 5 through 1 in frames 2 through 6. Stepping from 17 to 18 removed frame 6. Back restored it. |
| Explain a selected 2D cell | PASS | Clicking `dp[2][5]` returned 47 steps. The write at step 154 read `value[1]` from step 14 instead of `value[2]`. No missing links or truncation. |
| Keep Phase 1 tests passing | PASS | The clean Docker CTest suite includes the original rewrite, runtime, control-flow and known-bug checks. |

The browser checks are in `tests/e2e/knapsack.spec.js` and
`tests/e2e/recursion.spec.js`. The latter also follows the final factorial
answer back to the base return at step 17. Run `npm.cmd run test:e2e` to
refresh the local screenshots in `build/phase4/`.

CTest compares original and instrumented stdout and exit status on the
defined inputs for 30 programs in `tests/samples` and 16 in `tests/bugs`.
This includes the nested calls in `basic.cpp` and safe mode 0 of
`matrix_bounds.cpp`. For unsafe inputs the tests check warnings and safe
stops without executing the invalid original. The hand-instrumented
`prefix_sum.cpp` has its own output and trace check. Parser and rejection
fixtures are outside the output comparison.

Warnings stop the checked program with status 3 and leave a partial trace.
The warning's `line` refers to the original file. Its `value` is
`out_of_bounds`, `uninitialized_read`, `signed_overflow`, `invalid_shift`,
`division_by_zero`, `empty_vector`, `empty_string`, `range_invalidated`, `recursion_depth` or `missing_return`.
The arithmetic checks cover supported integer operations, including remainder
by zero and the signed minimum divided by -1. They do not validate arbitrary C++.

## Tracer development environment

With Docker running, build the image from the repository root.

```sh
docker build -t bugnary-dev -f tracer/Dockerfile.dev tracer
```

Check the installed tools or open a shell in the container.

```sh
docker run --rm bugnary-dev clang --version
docker run --rm bugnary-dev cmake --version
docker run --rm -it bugnary-dev bash
```

## List C++17 function definitions

From the repository root in PowerShell, start a shell with the project mounted read-only.

```powershell
docker run --rm -it -v "${PWD}:/workspace:ro" bugnary-dev bash
```

Inside the container, build the tool, run CTest and inspect the sample.

```sh
cmake -S tracer -B /tmp/build -DCMAKE_CXX_COMPILER=clang++
cmake --build /tmp/build
ctest --test-dir /tmp/build --output-on-failure
/tmp/build/list-functions tests/samples/basic.cpp
```

Replace the sample path with one C++17 file. Each output line shows the
qualified function name and the line where its name appears, such as
`square:5`. The tool skips header definitions and declarations without a
definition. It does not run or rewrite the input. Exit the shell to discard
the container and its build files.

## Unsupported C++17 constructs

The reader checks the input file and ignores system header internals.
It rejects user pointers, classes and structs other than `Solution`, user
templates, threads, and known file and network APIs. It temporarily rejects
map and set containers, including unordered and multi variants, because
visualisation is unavailable.

Inside the development container, try the following after building.

```sh
/tmp/build/list-functions tests/samples/valid.cpp
/tmp/build/list-functions tests/samples/mixed.cpp
```

The first command lists functions. The second exits with status 1 and
writes these diagnostics to standard error instead of listing functions.

```text
unsupported: file access at line 4
unsupported: network access at line 5
unsupported: pointer at line 7
```

Each construct is reported once per line. Checks use Clang types and known
library declarations, including file streams, `fopen` and `socket`. Indirect
calls and unrecognised APIs can escape detection. Sandbox isolation is still
required before executing submissions.

## Trace local integers

With Docker running and the local `bugnary-dev` image from above, run this
from the repository root in PowerShell.

```powershell
./tracer/run.ps1 -Source tests/samples/scalars.cpp -Stdin '2 7'
```

The command builds a runner from the local image, mounts the source and input
read-only, and rewrites, compiles and runs a copy in a fresh offline container.
The sample prints `9`. The command displays the directory containing
`rewritten.cpp` and `trace.jsonl` under `build/<job>/out/`. The input is saved
locally in the same job folder. Omit `-Stdin` for programs without input.

The rewriter accepts a single parameterless `main`, free functions, nested blocks,
local `int`, `long long` and `bool` declarations, simple assignments and checked integer
arithmetic. It supports basic `std::cin` and `std::cout` chains. Use valid
integer input. Failed extraction stops the run to avoid logging an unset
value. Uninitialized declarations and empty vectors emit a `declare` event
with a null value. A vector declaration can supply its initial size. A write or read
identifies its storage by frame, declaration ID and optional element index.
Sequence kind and size are stored on the first element write or the
`declare` event. Each event refers to the original source line.

Use plain includes for `<string>`, `<iostream>`, `<vector>`, `<algorithm>`, `<utility>`,
`<cstdlib>`, `<cmath>`, `<climits>` or `<bits/stdc++.h>`.
Preprocessing is restricted. Local names beginning with `bugnary` are reserved.
Use defined arithmetic for output comparisons. A checked arithmetic error
stops execution before the invalid operation.

### Characters and strings

Use named C++17 `char` and `std::string` values, including const and mutable
references. Passing a string by value creates separate cells in the new
frame. A reference keeps the caller's identity. Functions can return
characters and strings by value. Use `cin >> s >> ch` for whitespace-delimited
input. A character can be subtracted from another character to form an
integer index, as in `count[s[i] - 'a']++`.

The tracer supports indexed reads and writes, assignment, `+=`, `+`, `==`,
`!=`, `<`, `>`, `size()`, `length()`, `empty()`, `back()`, `push_back()` and
`pop_back()`. Range loops can copy characters or bind them by reference.
Unsupported methods report the original source line. Growth, shrinkage
or replacement while a range or character reference is held can invalidate
that reference, so the tracer stops with `range_invalidated`.

The variable panel follows C++ byte offsets. A space is shown as ␠, a
newline as `\n`, a tab as `\t` and a null byte as `\0`. Non-ASCII bytes
use hexadecimal escapes. Text is rendered as plain React text. The tracer
treats only indices below the length as cells, including for reads. It
stops with `out_of_bounds` at `s.size()` or beyond, and `empty_string`
for a last-element operation on an empty string.

| Sample | Input | Output | What to inspect |
| --- | --- | --- | --- |
| `tests/samples/palindrome.cpp` | `ababa` | `1` | Recursive checks read the original string. |
| `tests/samples/frequency.cpp` | `ababa a` | `3 3` | An indexed histogram and a range loop agree. |
| `tests/bugs/wrong_character.cpp` | None | `a` instead of `t` | Select **Last**, then `result[2]`. Step 10 used `word[1]` because step 5 set `index` to 1. |

Run `node --test tests/check_step28.mjs` after rebuilding the sandbox.

### Wide integers, standard functions and conditional values

The JSON trace stores every `long long` as a decimal string, including
small values, vector cells, arguments and return values. Ordinary `int`
values stay numeric. This preserves all digits through MongoDB, JSON
parsing and browser replay. C++ still performs the arithmetic. For
example, `long long p = 1LL * a * b` promotes before multiplication.
Assigning an overflowing `int` product to a wider variable cannot fix it.

Use binary `std::min` and `std::max`, integer `std::abs` and
`std::swap` on writable integers or indexed cells. The tracer saves
both original swap sources before publishing either write. Checked
arithmetic includes the signed minimum divided by -1 and the absolute
value of the signed minimum.

For `test ? a : b` the tracer records a `branch` and evaluates one arm.
A `choice` event contains the selected value and its reads. Its
`controlledBy` points to the test. The enclosing write or return reads
that choice, so the slice skips the unused arm.

Submit `tests/bugs/wrong_choice.cpp` with no input and expected output
`9007199254740993`. Select **Last**, then **answer**. The program prints
`7` because line 8 uses the smaller penalty. The slice contains steps
1, 2, 4, 5 and 6. Step 3 initializes the unused value and is absent.
Run `node --test tests/check_step27.mjs` after rebuilding the sandbox.

## Trace free functions and recursion

Use named `int`, `long long`, `bool`, `char` or `std::string` parameters by value. Functions may also take vector, string and character references and return a supported value or `void`. The rewriter keeps each argument in its original
call position. C++17 leaves the order between arguments unspecified.
Use the same Clang toolchain to compare the original and traced runs.
Array and scalar references, pointer parameters, default arguments and
variadic functions are rejected with a source line.

`main` is root frame 1. Its final values stay available for inspection.
Each user call emits `call` at the call site with a fresh `frame` and the
caller's `parentFrame`. The `args` array captures parameter names and entry
values, using labels such as `&memo` for vector references. Scalar parameter
writes link to the corresponding argument
sources. A `return` records the value and its reads before local cleanup.
Void returns have a null value. The receiving write links directly to the
return step, even after `frame_exit`. A guard such as `if (n == 0) return 1;`
controls both the early return and the path that continues past the guard.

The tracer stops before entering a 65th simultaneous user call. A
`recursion_depth` warning points to the call site. The rewriter also limits
declared local storage in each non-main function to 16 KiB. This counts
the vector object itself, excluding its heap allocation.

```powershell
./tracer/run.ps1 -Source tests/samples/factorial.cpp
./tracer/run.ps1 -Source tests/samples/fibonacci.cpp
./tracer/run.ps1 -Source tests/bugs/base_case.cpp
node --test tests/check_recursion.mjs
```

The first two samples print 120 and 8. The faulty factorial prints 0 for
2! instead of 2. Follow `answer` at step 17 through returns 15, 13 and 11.
Step 11 returns 0 on line 3 because the check at step 10 found `n == 0`.
The fix in a correct factorial would be to return 1 there.

### Vector references and aliases

Functions can take `vector<int>&`, `const vector<int>&`,
`vector<vector<int>>&` and `const vector<vector<int>>&`, or the same forms with `long long`. Pass a named
vector, an existing vector reference or a row such as `board[i]`. The
tracer tracks changes to the original vector across calls. Temporary
vectors and other reference parameter types are outside this subset.

Passing a vector by reference creates no copy or parameter write. If
two parameters refer to the same vector, both use the original name,
declaration and coordinates. Each read captures its source write when
the element is read. A later call can change that element without
changing the earlier link.

On an access through a reference, `frame` identifies the executing
function and `ownerFrame` identifies the vector's storage. Replay uses
`ownerFrame` when present and falls back to `frame` for local variables
and older traces. Each `reads[].frame` identifies the source storage.
The vector survives a helper's exit until its own scope or frame ends.

```powershell
./tracer/run.ps1 -Source tests/samples/vector_alias.cpp
./tracer/run.ps1 -Source tests/samples/matrix_alias.cpp
./tracer/run.ps1 -Source tests/bugs/memo_base.cpp
node --test tests/check_references.mjs
```

The buggy Fibonacci sample prints `10 10` instead of `5 5`. Select
`answer` at step 105. Its slice reaches the write to `memo[5]` at
step 97 and the incorrect `memo[1] = 2` at step 37 on line 8. The latter
write runs in frame 6 and belongs to the vector declared in frame 1.

## Trace one-dimensional arrays and vectors

```powershell
./tracer/run.ps1 -Source tests/samples/arrays.cpp
```

The sample prints `12`. It copies `b[i] + 1` into `a[i]` and then adds `x`
with `+=`. Read events link to the last write of that element. The update
records both the old value and the new write. Each subscript evaluates its
index once, so the two uses of `i` in the copy produce two dependencies.

Use local fixed-size `int` arrays or `std::vector<int>` with integer indices.
The rewriter supports initializer lists and vector size/fill constructors.
An index may call a supported integer function or read another element.
The rewriter rejects `a[i++]` with a source line.

Before an invalid access, the runtime saves a warning with the original line
and element name. Its value is `out_of_bounds` or `uninitialized_read`.
Both stop execution with status 3. The runner reports the output directory
so you can inspect the partial trace.

### Growing and shrinking a vector

On a named `vector<int>`, `vector<long long>` or reference, use `size()`, `empty()` and `back()`.
Mutable vectors also support writing to `back()`, `push_back(value)` and
`pop_back()`. The tracer evaluates the argument once, including calls,
`v.push_back(i++)` and `v.push_back(v[0])`. An empty `back()` or `pop_back()`
stops with an `empty_vector` warning at the source line.

Each push or pop records a write with `operation` and `newSize`. A push
records the new cell. A pop records the new size and removes the last
cell from replay. Size reads link to the last structural write or the
initial shape. Stepping back restores both values and dependency links.

Submit `tests/bugs/vector_pop.cpp` with no input and expected output `1`.
The buggy output is `0`. Choose **Last** and click `remaining`. The slice
shows both pushes and both pops. Select step 6 on line 7, then **Back**
to see the value 4 that the extra pop removed. The correct backtracking
example is `tests/samples/vector_methods.cpp`.

Matrix shape stays fixed. Adding a row can invalidate references to
existing rows, and resizing a row can break the rectangular table.
The tracer rejects these operations with a source line, including calls
that forward a row to a helper that could resize it.

## Trace 2D tables and 0/1 knapsack

In the web player, submit `tests/bugs/knapsack.cpp` with the contents of
`tests/samples/knapsack.in`. Choose **Last** and select `dp[2][5]` in
**Variables**. Its value is 6. The slice links the write on line 18 to
`value[1]` instead of the second item's value. The correct program produces 7.

Rows and columns start at zero. Step forward or back to see the table after
each event. Blue marks reads, green marks writes and a split cell means both.
`?` means no value has been recorded yet. Selecting a cell explains its latest
write through that step. Scroll inside large tables to keep both headers visible.
`npm run test:e2e` saves the browser check locally in `build/phase4/knapsack.png`.

Use fixed C++17 bounds for local arrays, for example `int dp[4][6] = {};`.
For input-dependent sizes use
`vector<vector<int>> dp(n + 1, vector<int>(capacity + 1, 0));`.
Rectangular initializer lists also work. Resizing rows, assigning entire
rows, non-integer indices and increments inside subscripts are unsupported.

A matrix declaration records `kind`, `rows` and `columns`. Each initialized
cell gets a write in row-major order. A bare array declaration reads no
uninitialized storage. The cell identity includes the frame, declaration,
row and column. Targets such as `dp[2][5]` and their dependencies carry
zero-based `row` and `column` fields. The tracer checks the row before
evaluating the column and evaluates each supported index once. A bounds
warning identifies the failing `axis` and stops before the invalid access.

Run these from the repository root in PowerShell after building the images.

```powershell
./tracer/run.ps1 -Source tests/samples/knapsack.cpp -Stdin '2 5 2 3 3 4'
./tracer/run.ps1 -Source tests/bugs/knapsack.cpp -Stdin '2 5 2 3 3 4'
node --test tests/check_knapsack.mjs
```

The first pair is the number of items and the capacity. The next pairs
are weight and value. The correct result is 7. The buggy recurrence on
line 18 credits the first item twice and returns 6. The test follows the
final write of `dp[2][5]` through the existing slice service. It verifies
that the wrong sum uses `dp[1][2] = 3` and `value[1] = 3` instead of
`value[2] = 4`. CTest compares both instrumented outputs with the originals.

## Trace conditions and loops

```powershell
./tracer/run.ps1 -Source tests/samples/nested.cpp
./tracer/run.ps1 -Source tests/samples/off_by_one.cpp
```

Each `if`, `for` or `while` check emits one `branch` event with a Boolean
result and the original keyword line. Only operands actually evaluated
appear in its reads. A skipped right operand of `&&` or `||` produces no read.
Body events link to the innermost check through `controlledBy`. An `else`
links to the false check. A loop update links to that iteration's true check.

Braced and unbraced bodies, nested blocks, `break` and `continue` are supported.
Use an explicit condition and a scalar `++`, `--`, `+=` or `-=` update in a conventional `for` header,
or omit the update. Prefix and postfix changes also work as statements and
in conditions. Condition declarations and assignments are rejected.

Range loops support a named integer vector, including one passed by
reference. In `for (int x : v)` each iteration creates a local copy that
expires on exit. In `for (int& x : v)` writes update the original cell.
`const int&` reads that cell directly. Matching `long long` and `auto`
forms also work. A push or pop on the active range stops with a
`range_invalidated` warning. See `tests/samples/range.cpp` and
`tests/bugs/range_copy.cpp` for the distinction between copies and aliases.

The second sample deliberately uses `i <= 1` with a one-element array.
Expect output `7` and status 3. The last warning points to the second true
check, which allowed the invalid index.

## Known-cause regression checks

Run `ctest --test-dir /tmp/build -R phase1- --output-on-failure` in the
built development container. The fixtures in `tests/bugs/` preserve the bugs
on purpose. For defined executions, the tests compare stdout byte for byte
and check the trace against the known cause. For undefined behavior, only
the checked copy runs.

| Sample | What the trace must show |
| --- | --- |
| `off_by_one.cpp` | The loop stops at index 1 and misses the second element. |
| `out_of_bounds.cpp` | Index 2 is outside a two-element array. |
| `wrong_initial.cpp` | The sum starts at 1 and ends at 8 instead of 7. |
| `wrong_condition.cpp` | The comparison admits a negative number into a positive-only sum. |
| `wrong_index.cpp` | With `i = 1`, the expression `a[i - 1]` reads element 0. |
| `state_not_reset.cpp` | The second total includes the previous 4 and becomes 10 instead of 6. |
