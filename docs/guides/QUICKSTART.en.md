# Native quick start

Use [START-HERE](../../START-HERE.md) for the current handoff. `.\scripts\run.ps1 delivery:final` builds selected targets and packages without the full test suite. Startup verifies the recorded source and outputs and selects the current isolated/extracted build. See [STATUS](STATUS.md) and [delivery details](../实施/最终交付入口与构建收口-v1.0.md) for exact scope and pending work.


The current delivery adds Plus source-video trim, crop, timed captions, explicit audio retention/mute and independent native approval/payment. Four focused native checks, four browser workflow checks and the required server/web/Alipay/Douyin builds passed; no full suite or device acceptance ran. Real services and sales remain disabled. See [video workflow and configuration](../实施/Plus原片视频剪辑与定时字幕-v1.0.md), [exact evidence](../verification/plus-video-source.json), [recordings](../media/plus-video/README.md) and [numbered status](STATUS.md).

## 1. Dependencies and browser replay

Install Git and PowerShell with network access. Documentation/contract validation also needs local Python 3. The current verified runtime is Node 24.22.1 and pnpm 10.13.1. Bootstrap downloads Node 24 LTS from its official source and checks the official checksum. Optional native PostgreSQL is EDB 17.6-1; its download hash is recorded without claiming an independently published vendor checksum.

```powershell
.\scripts\bootstrap-native.ps1
.\scripts\run.ps1 install --frozen-lockfile
.\scripts\run.ps1 dev:preview
```

Open `http://127.0.0.1:4173/`. Shared screens use only `src/preview/fixtures.ts`: no business API, provider or payment calls, and no `.env.local` required. The scene selector can jump to later states; this is not evidence of real production. Close the tabs and stop the server with `Ctrl+C` afterward.

## 2. Native database and API

Supply native Windows FFmpeg and ffprobe binaries, preferably under `runtime/tools/`, and verify their source. The project does not obtain media tools through WSL or another project’s containers.

```powershell
.\scripts\bootstrap-native.ps1 -Postgres
.\scripts\run.ps1 exec tsx scripts/dev-setup.ts
```

First setup publishes only loopback HTTP configuration and random credentials when the private file is absent; it issues no certificates. `--phase=configure` and `--phase=database` separate Web configuration from native database work (default: all). New SCRAM PostgreSQL uses a UTF-8 application database, migrations and seed; setup-started instances are normally stopped afterward, retaining data. Existing bytes stay untouched. HTTPS/TLS, paid flags, remote DBs, incomplete/duplicate keys or mismatched paths are rejected. Missing configuration plus existing DB state is refused rather than rotating credentials. Review/back up an old local cluster before explicit `--allow-existing-database`; no password reset, database deletion or lock removal. Never print or commit credentials.

Set actual project-local executable paths in the generated file:

```dotenv
FFMPEG_PATH=E:/your-checkout/runtime/tools/ffmpeg/bin/ffmpeg.exe
FFPROBE_PATH=E:/your-checkout/runtime/tools/ffmpeg/bin/ffprobe.exe
PAYMENTS_ENABLED=false
PROVIDER_GENERATION_ENABLED=false
COMMUNITY_PUBLISHING_ENABLED=false
CODEX_SERVICE_ENABLED=false
```

```powershell
.\scripts\run.ps1 dev:api
```

New setup defaults to `http://127.0.0.1:3100`. Prefer `setup-local.ps1` followed by `run.ps1 local:start`: it starts the prepared owned local DB if stopped, waits for real HTTP readiness, and stops only DB/services it started while retaining data. A standalone `dev:api` does not start PostgreSQL; doctor accurately reports a stopped DB rather than resetting it. Paid/generation/publication/listening stay disabled. Contracts remain in `assets/development/v1.1/contracts/`; generated clients are in `src/shared/contracts/`.

## 3. Workers and maintenance

Use a separate root-directory terminal for each process:

```powershell
.\scripts\run.ps1 dev:worker
.\scripts\run.ps1 dev:reaper
.\scripts\run.ps1 dev:media-maintenance
```

With paid flags off, the development worker supports operational recovery/maintenance but does not register unadmitted production capabilities. Production generation refuses an incomplete required-stage registry. `start:api`, `start:worker`, `start:reaper` and `start:media-maintenance` use entries emitted by `build:server`.

The independent signed deletion-journal CLI is:

```powershell
.\scripts\run.ps1 privacy:journal initialize
.\scripts\run.ps1 privacy:journal status
```

Initialize only after configuring an independent directory, source and signing key. Do not roll the journal back with a database backup. Restore uses `block/replay/finish --expected-head-sha256=<externally-pinned-digest>`; first read the [restore protocol](../实施/数据库外删除日志与原生备份恢复-v1.0.md). Keep payment disabled until financial recovery is admitted. Do not reconstruct an empty journal, remove locks or fabricate checkpoints to bypass a gate.

## 4. Mini-program builds and native testing

```powershell
# C01 transport/carrier decision remains open: compile only, not HTTPS enablement or device acceptance.
.\scripts\run.ps1 build:alipay
.\scripts\run.ps1 build:douyin
```

Successful outputs can be inspected in official tools. C01 still blocks formal hosts: their HTTPS transport requirement has no confirmed compatible carrier under this project’s external HTTP-only constraint. Do not add HTTPS or loosen arbitrary HTTP transport, and do not call compilation device acceptance. App/merchant/login/upload/payment/album rights and Douyin’s admitted trade contract remain separately gated. Never inject private keys into `TARO_APP_*`.

Loopback HTTP is not a phone-accessible production backend; existing LAN HTTP deployment is unchanged. Actual Plus and management pages are API-origin `/plus/` and `/ops/` routes. `dev:preview` is the explicitly synthetic shared-page replay.

## 5. Verification and capture

```powershell
.\scripts\run.ps1 typecheck
.\scripts\run.ps1 test
.\scripts\run.ps1 test:integration
.\scripts\run.ps1 build:server
.\scripts\run.ps1 build:preview
.\scripts\run.ps1 verify:implementation
.\scripts\run.ps1 verify:docs
.\scripts\run.ps1 verify:publication
```

`verify:implementation` runs six sequential checks: types, units, native integration, server and both mini-program builds, then records source/contract/resource hashes. Individual commands are for targeted checks; do not repeat the full suite without a reason. Integration needs the native database and media binaries. Role/provider/host responses are explicit fixtures. Local logs stay in ignored `runtime/test-results/`; public summaries are in `docs/verification/`.

For recording, start `dev:preview` and follow the [demo guide](DEMO.md) to run `docs:media`. Refresh source evidence after code changes, applicable media after UI changes, and links after documentation changes. Commit/push normally and verify the remote under the [contribution rules](../../CONTRIBUTING.md).

Recreate the visible-disclosure fixture with `.\scripts\run.ps1 docs:disclosure`. Self-drawn media and native static video require no external model; actual image pixels/all 450 frames are checked, connections closed and temporary directories removed. See [media and scope](../media/ai-disclosure/README.md).
