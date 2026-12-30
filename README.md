<div align="center">

# Bugnary

<img src="docs/images/bugnary.svg" width="100%" alt="Bugnary traces a wrong C++ answer back to the values that produced it. In this example 3 plus 3 gives 6 at step 154." />

**A local C++17 debugger for the moment your program runs, but the answer is wrong.**

<img alt="C++17" src="https://img.shields.io/badge/C%2B%2B17-075b9c?style=flat-square&amp;logo=cplusplus&amp;logoColor=white" />
<img alt="LLVM" src="https://img.shields.io/badge/LLVM-39475a?style=flat-square&amp;logo=llvm&amp;logoColor=white" />
<img alt="React" src="https://img.shields.io/badge/React-087998?style=flat-square&amp;logo=react&amp;logoColor=white" />
<img alt="Node.js" src="https://img.shields.io/badge/Node.js-307443?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" />
<img alt="MongoDB" src="https://img.shields.io/badge/MongoDB-16644e?style=flat-square&amp;logo=mongodb&amp;logoColor=white" />
<img alt="Redis" src="https://img.shields.io/badge/Redis-ac333b?style=flat-square&amp;logo=redis&amp;logoColor=white" />
<img alt="Docker" src="https://img.shields.io/badge/Docker-1165bd?style=flat-square&amp;logo=docker&amp;logoColor=white" />
<img alt="Socket.IO" src="https://img.shields.io/badge/Socket.IO-313845?style=flat-square&amp;logo=socketdotio&amp;logoColor=white" />

[See the bug](#see-the-bug) · [Run locally](#run-locally) · [Architecture](#architecture) · [C++ support](#c-support) · [Tests](#tests) · [Security](#security)

</div>

Paste a program and a failing input. Step through the run, click a wrong value and follow the variables and conditions that produced it. Bugnary also compares two solutions, searches for a smaller failing case and visualizes recursive calls.

> **Project status** · Runs locally. **Not deployed.** Browser input is manual paste only. Automatic page reading is deferred. The sandbox has been tested with `runc`. **gVisor is unverified.**

## See the bug

A knapsack can hold weight 5. The first item weighs 2 and is worth 3. The second weighs 3 and is worth 4. Both fit, so the answer should be **7**. Why does this program compute **6**?

[![Knapsack at step 154. The green cell dp[2][5] holds 6. Blue cells mark reads, and the dependency list links value[1] to this write.](docs/images/knapsack.png)](docs/images/knapsack.png)

1. [Start Bugnary](#run-locally), create a local account and paste [the buggy C++ file](tests/bugs/knapsack.cpp) into **Source code**.
2. Paste [the input](tests/samples/knapsack.in) below, enter `7` as **Expected output** and select **Run code**. This field saves your expectation for reference. Use **Stress Test** for automatic comparison.

   ```text
   2 5
   2 3
   3 4
   ```

3. Go to **Last**, click the `6` in row 2, column 5 and select **Step 154** at the bottom of the dependency list. The debugger jumps to the write on line 18. Use **Back** and **Next** or the arrow keys to compare states.
4. Follow the **data** link from `value[1] = 3` at step 14. The program used the first item’s value for both items. The **condition** link explains why the update ran. The second item did fit.
5. Replace `value[1]` with `value[i]` on line 18 and run again. The cell now holds **7**. Compare the [correct program](tests/samples/knapsack.cpp) and the [regression test](tests/check_knapsack.mjs).

A **backward slice** is the part of this run that contributed to a selected value. Here the slice includes the read of `value[1]`. The missing `value[2]` is the clue.

## Explore the debugger

All four screenshots come from Playwright tests with synthetic accounts, inputs and submission history. Select an image to view it at full size.

| Replay recursion | Find a counterexample |
| --- | --- |
| [![Fibonacci call stack and recursion tree at step 80](docs/images/recursion.png)](docs/images/recursion.png) | [![Stress test with the original mismatch and the smallest case found](docs/images/stress.png)](docs/images/stress.png) |
| Run [Fibonacci](tests/samples/fibonacci.cpp). Select a tree node to jump to the call. Step backward to see the active frames change. | Choose **Stress Test → Load example → Run stress test**. The smallest case found returns 17 for input 4. The reference returns 16. **Debug this input** opens the smaller case. |

<details>
<summary><strong>Practice profile</strong> · Review weak topics, mistakes and due problems</summary>

[![Synthetic Codeforces history with a daily activity chart, topic statistics, ratings and scheduled revisions](docs/images/profile.png)](docs/images/profile.png)

The optional Codeforces import uses the official API and updates pending verdicts on re-import. The browser tests use [a fake history provider](tests/e2e/worker.js). Dates follow the browser's time zone. Small samples show **not enough data**. LeetCode history is partial.

The debugger labels overflow, out-of-bounds access and uninitialized reads when the trace supplies evidence. You can correct the label. The revision queue uses 3, 7 and 21 day checkpoints.

</details>

## Run locally

Use Git, Node.js 24.15+ or 26+, npm, Docker Compose v2 and Docker Desktop in **Linux container mode** or Docker Engine with cgroup v2. The images include Clang 18 and LLVM. The desktop tests use Chrome and Playwright Chromium. Use a machine with [AVX support for MongoDB](https://www.mongodb.com/docs/manual/administration/production-notes/).

The commands below use Windows PowerShell. On Linux use `npm` and `npx` in place of `npm.cmd` and `npx.cmd`. Run everything from the repository root after cloning.

### 1. Install and configure

Copy the repository's HTTPS URL from **Code**. A private checkout requires GitHub access.

```powershell
$repo = Read-Host 'Repository HTTPS URL'
git clone $repo Bugnary
Set-Location Bugnary
npm.cmd ci
```

Generate a local signing key without printing it. This command refuses to overwrite an existing `.env`. If you have one, check it against [.env.example](.env.example) instead.

```powershell
node -e "require('node:fs').writeFileSync('.env', 'MONGO_URI=mongodb://127.0.0.1:27017/bugnary\nJWT_SECRET='+require('node:crypto').randomBytes(48).toString('hex')+'\n', {flag:'wx'})"
```

### 2. Build and start the data services

Check that ports 27017 and 16379 are free. Development Compose binds both to loopback. To keep this checkout separate from an existing project, set `$env:COMPOSE_PROJECT_NAME` to a unique name before running Compose and use the same name when stopping it. For example, run `$env:COMPOSE_PROJECT_NAME = 'bugnary-demo-' + (Get-Random)` in the setup terminal. Separate projects still need free ports.

```powershell
docker build -t bugnary-dev -f tracer/Dockerfile.dev tracer
docker build --network none -t bugnary-sandbox:step12 -f sandbox/Dockerfile .
docker compose up -d --wait mongo redis
```

Rebuild the second image after changing the tracer. The worker expects the exact `bugnary-sandbox:step12` tag.

### 3. Open three terminals

| Terminal | Command | What to look for |
| --- | --- | --- |
| API | `npm.cmd start` | [Health endpoint](http://localhost:3000/api/health) returns `{"status":"ok"}` |
| Worker | `npm.cmd run worker` | `Bugnary session worker ready` |
| Web | `npm.cmd run web` | Open [127.0.0.1:5173](http://127.0.0.1:5173) and look for **Live** after signing in |

Run all three commands from the repository root in separate terminals. Use the exact web origin above. Vite proxies `/api` and `/socket.io`. Registration needs an invitation only when configured locally. For an end-to-end check, run `npm.cmd run demo` in a fourth terminal. It creates a local demo account and prints `queued → compiling → running → done` followed by trace information.

Stop the three processes with **Ctrl+C**. Run `docker compose stop mongo redis` in the original Compose terminal to keep your data.

<details>
<summary><strong>Optional Chrome side panel</strong> · LeetCode and Codeforces practice</summary>

**Practice only. Do not use during live contests.**

1. Run `npm.cmd run build -w @bugnary/extension`. In `chrome://extensions` enable **Developer mode**, choose **Load unpacked** and select `apps/extension/dist`.
2. Open the side panel and log in with your local account. Choose **Codeforces** for a full [program](tests/samples/codeforces_bug.cpp) or **LeetCode** for [a Solution class](tests/samples/solution.cpp).
3. Paste code and input. For Two Sum, supply `[2,7,11,15]` on the first line and `9` on the second. Click **Debug this**, then **Open debugger**. The web tab uses its own login.

The panel sends pasted code only on click. It has no platform content scripts or LeetCode or Codeforces host access. It cannot detect contest pages. Its token stays in `chrome.storage.session`. Only the session ID travels in the debugger URL.

</details>

## Architecture

```mermaid
flowchart LR
    Web["React + Vite"] -->|REST| API["Express API"]
    Panel["Chrome MV3 panel"] -->|REST| API
    API -->|Job ID| Q["Redis / BullMQ"]
    Q --> W["Node worker"]
    W -->|Source and stdin| Box["Disposable Docker sandbox"]
    Box -->|JSONL events| W
    W -->|Status and trace chunks| DB[("MongoDB")]
    API <-->|Owner-scoped queries| DB
    W -->|Status after save| Pub["Redis Pub/Sub"]
    Pub --> API
    API -->|Socket.IO| Web
    API -->|Socket.IO| Panel
```

The diagram shows logical connections. Vite proxies web requests during development. The [production configuration](compose.production.yml) uses Caddy for HTTPS, the web build and WebSocket upgrades. Only the worker receives the Docker socket.

### Design decisions

| Problem | Implementation |
| --- | --- |
| Preserve program behavior | [Clang LibTooling](tracer/src/rewriter.cpp) inspects the AST and instruments a copy. The tracer rejects unsupported constructs with source lines. Tests compare original and instrumented output on defined inputs. |
| Keep a value's history across scopes | The [C++ runtime](tracer/runtime/trace_runtime.cpp) keys writes by frame, declaration and cell. A read records its last writer. A reference uses the original object's identity. |
| Explain a result without replaying the program | The [slice service](apps/api/src/services/backwardSlice.js) walks data and control links breadth first, including reads made by branches. It fetches referenced chunks and reports missing links and truncation. |
| Step backward deterministically | [Replay](apps/web/src/variableState.js) rebuilds state from recorded events through the selected step. Departed frames disappear. Unknown values display as `?`. Large `long long` values travel as decimal strings. |
| Recover from reconnects and retries | [The worker](apps/worker/src/process-session.js) versions attempts and writes 250-event chunks. The API publishes status to the owner's room. Clients reconcile with HTTP after reconnecting. |
| Find smaller failures | [Stress testing](sandbox/stress.js) compiles three programs once per job. It keeps a smaller input only when both executions succeed and still disagree. **Smallest found** is a bounded search result. |


## C++ support

Bugnary traces a subset of C++17. Start with one file and a parameterless `main()`. For LeetCode-style input in the extension, paste a `class Solution` with one public entry method and optional helpers. Bugnary generates a driver and reads one argument per line from stdin. Input text stays out of generated source.

| Area | Examples you can trace | Limits |
| --- | --- | --- |
| Scalars | `int`, `long long`, `bool`, `char`, checked arithmetic, comparisons, `min`, `max`, `abs`, `swap` | No general unsigned, bitwise or shift support |
| Text | `std::string`, indexing, concatenation, comparison, `size`, `length`, `empty`, `back`, `push_back`, `pop_back` | Byte indexing. No `substr`, `find` or `erase` |
| Arrays and vectors | Fixed 1D/2D `int` arrays, 1D and rectangular 2D vectors of `int` or `long long`, size checks and 1D push/pop | No ragged matrices, row insertion, arbitrary resizing or `vector<bool>` |
| Control flow | `if/else`, `for`, `while`, range loops over vectors and strings, `break`, `continue`, `&&`, `||` and scalar `?:` | No `switch` or `do-while` |
| Functions | Recursion up to 64 active user calls, scalar and string values, vector and text references, `void` | No numeric references, lambdas or member fields. The Solution driver also accepts and returns `vector<int>` and `vector<vector<int>>` |
| Practice programs | Basic `cin` and `cout`, `bits/stdc++.h`, simple aliases, constant globals and [multiple cases](tests/samples/codeforces_bug.cpp) | No user pointers, other classes, user templates, maps, sets, threads, file or network access |

**Sorting** covers whole integer vectors in ascending order or descending with `greater<>` or reverse iterators. One sort event records the before and after values. Equal elements have multiple possible origins. Partial ranges, custom comparators, arrays and strings are rejected.

Submissions accept up to 64 KiB of source and 256 KiB of input. The tracer instruments a copy. Keep the original file for edits.

A compiler error means the code could not build. An **unsupported** result means the tracer cannot safely explain that construct. Check the reported line first. The stress runner compares output without tracing, so a mismatch can still be useful when the debugger cannot instrument the solution. A search without a mismatch proves nothing about untested inputs.

## Environment variables

[.env.example](.env.example) lists the keys. The two values generated in [local setup](#run-locally) are sufficient for the development defaults. Restart Node processes after editing `.env`. Rebuild browser bundles after changing public origins.

| Setting | Purpose |
| --- | --- |
| `MONGO_URI`, `JWT_SECRET` | Required by the API. Use a private signing key. The worker needs database access and no signing key. |
| `REDIS_URL`, `PORT`, `WEB_ORIGIN` | Local Redis on port 16379, API on 3000, web at `http://127.0.0.1:5173` |
| `VITE_API_URL` | Public API and Socket.IO origin. Leave blank for same-origin requests through Vite or Caddy. |
| `EXTENSION_API_URL`, `EXTENSION_WEB_URL` | Public API and debugger origins. Defaults point to local services. Use HTTPS origins without paths for remote builds. |
| `SLICE_MAX_DEPTH`, `SLICE_MAX_SIZE` | 64 dependency links deep and 256 steps including the selected write |
| `QUEUE_LIMIT` | 50 jobs across sessions, stress tests and imports, including active and reserved work. A full queue returns HTTP 503. |
| `TRACE_RETENTION_DAYS` | Opt in locally. Production defaults to 7 days from session creation. Expired traces return HTTP 410. Source, input, output and session metadata remain. |

<details>
<summary><strong>Single-host configuration</strong> · Private settings, health and operations</summary>

[Production Compose](compose.production.yml) sets internal database URLs, API port and web origin. Use an owner-only environment file outside source control. Generate separate random hex values from at least 32 random bytes for each secret.

| Setting | Purpose |
| --- | --- |
| `INVITE_CODE` | Required in production. A reusable registration code that remains valid until rotated. Optional locally. |
| `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD`, `REDIS_PASSWORD` | Private credentials. [Mongo initialization](ops/init-mongo.js) runs only on an empty volume. Rotate existing database credentials in the database too. |
| `PUBLIC_HOST`, `BIND_ADDRESS`, `HTTP_PORT`, `HTTPS_PORT` | Caddy defaults to `localhost` on `127.0.0.1` with ports 80 and 443. MongoDB, Redis and the worker have no published ports. |
| `REQUESTS_PER_MINUTE`, `AUTH_PER_MINUTE` | Production defaults to 300 requests per IP and a shared 10 for login and registration. HTTP 429 means throttled. Use one API behind one trusted proxy. |
| `DOCKER_GID`, `SANDBOX_RUNTIME` | Docker Desktop group default 0. On Linux use the numeric result of `stat -c %g /var/run/docker.sock`. Default runtime is `runc`. |

Use `docker compose --env-file .env.production -f compose.production.yml config --quiet` to validate a prepared configuration without printing credentials. Health checks cover the proxy, API dependencies, worker heartbeat and image access, Redis and MongoDB. Monitor unhealthy services separately. The `unless-stopped` policy restarts exited containers. SIGTERM allows 40 seconds for the API and 3 minutes for the worker to drain. Let long imports finish first.

API logs use status and duration. Worker logs use fixed messages and cleanup counts. Keep raw inspections, backups and resolved configuration private.

</details>

## Tests

Keep the development data services running. Stop the three application terminals first. Use an isolated checkout and disposable databases for integration tests. Run each command to completion before starting the next. The browser suite starts its own processes and uses one worker.

```powershell
npx.cmd playwright install chromium --no-shell

# CTest, sandbox containment and trace regressions
docker run --rm --network none -v "${PWD}:/src:ro" -w /src bugnary-dev sh -c 'cmake -S tracer -B /tmp/build -DCMAKE_CXX_COMPILER=clang++ && cmake --build /tmp/build && ctest --test-dir /tmp/build --output-on-failure'
node sandbox/test.js
node --test --test-concurrency=1 tests/check_references.mjs tests/check_recursion.mjs tests/check_knapsack.mjs tests/check_step27.mjs tests/check_step28.mjs tests/check_step29.mjs tests/check_step42.mjs tests/check_step43.mjs

# API, worker, extension and web
npm.cmd test -w @bugnary/api -- --no-file-parallelism
npm.cmd test -w @bugnary/worker -- --no-file-parallelism
npm.cmd test -w @bugnary/extension -- --no-file-parallelism
npm.cmd test -w @bugnary/web -- --no-file-parallelism

# Browser bundles and Playwright
npm.cmd run build -w @bugnary/extension
npm.cmd run build -w @bugnary/web
npm.cmd run test:e2e

# Local configuration and shutdown checks
node tests/extension-config.mjs
node tests/production.mjs
node tests/production.mjs --client-close
```

The [local proxy checks](tests/production.mjs) use disposable credentials, isolated Compose projects and loopback ports 18080 and 18443. They remove their own test volumes. On Linux set `DOCKER_GID` in the test shell first. The two runs exercise different WebSocket shutdown orders.

**Troubleshooting** · If Docker reports a missing Linux engine pipe, start Docker Desktop and wait for `docker info` to show a server. If jobs stay queued, check the worker terminal, Redis port and sandbox image tag. If live updates fail, compare the browser origin with `WEB_ORIGIN`, including the hostname and port.

## Security

- **Submitted code is untrusted.** The [runner](sandbox/runner.js) starts a fresh non-root container with no network, a read-only root filesystem, a small executable tmpfs, dropped capabilities and no new privileges. It receives no project mount, Docker socket or application credentials.
- **Default trace budget** · 1 CPU, 256 MiB RAM without extra swap, 64 processes, 15 seconds to compile, 5 seconds to run, 1,000,000 output bytes and 20,000 events. Timeouts remove the container. A truncated trace only explains events that were recorded.
- **Account boundaries** · Session reads and live updates are scoped to the authenticated owner. The browser stores its token in `sessionStorage`. Never paste credentials or sensitive data into source or input. A stored submission includes both.
- **Host risk** · Only the production worker controls Docker. [Docker daemon access](https://docs.docker.com/engine/security/) can grant control of the host, including files and other services. A compromised worker could bypass container restrictions. Keep the daemon private and use a dedicated, isolated machine for untrusted workloads.
- **gVisor is unverified.** Evaluating it requires a compatible Linux host, [installing runsc](https://gvisor.dev/docs/user_guide/install/), [registering it with Docker](https://gvisor.dev/docs/user_guide/quick_start/docker/) and repeating the containment, compiler and resource checks. The local results here cover `runc` only.
