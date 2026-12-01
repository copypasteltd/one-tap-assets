# 源码交付与快速启动 / Source delivery and quick start

**2026-12-01 检查提示 / Inspection note:** 当前完整交付指针仍保留10月30日来源，与后续源码有摘要差异，不能直接复用为最新源码包。服务端组件漏收 `ops/` 的脚本错误已修复；诊断入口及source map随下一次实际构建收集。独立检查产物不是新的完整交付包，不能据此声称双小程序或生产已通过。详见[本轮记录](../verification/local-inspection-2026-12-01.json)。The old full-delivery record is intentionally retained and remains stale; the collector repair does not refresh that record or certify all targets.

**2026-10-31 部署更新 / Deployment update:** native LAN service is available at `http://192.168.31.20:38480/`. [实际部署与运维](../deployment/HTTP内网部署与运维-2026-10-31.md) · [配置快照](../../deploy/linux/README.md) · [16 项服务端核对](../verification/http-lan-server.json) · [8 项跨 LAN HTTP 核对](../verification/http-lan-client.json)。以下包清单保持其原打包时点和验证范围，不代表生产准入；新部署状态由 LAN 回执说明。


当前主要功能包已增加Plus社区预设编排，入口见[START-HERE](../../START-HERE.md)、[当前状态](../guides/STATUS.md)、[新媒体](../media/plus-presets/README.md)和[准确证据](../verification/plus-preset-source.json)。类型/服务端/Plus/双小程序的实际结果及ZIP/SHA以当前两个交付清单为准；13项作者/Plus原生重点检查，不执行全面测试。以下旧轮启动/媒体记录保留原来源。 / The current package adds preset composition. See current manifests for exact outputs; earlier startup/media records below retain their original scope.

当前统一入口为[START-HERE](../../START-HERE.md)。运行`.\scripts\run.ps1 delivery:final`即可执行必要类型检查、服务端/Plus/双小程序构建及打包；全面测试不作为交付前提。实际目标状态以[current.json](current.json)、ZIP和SHA256以[package.json](package.json)为准。启动和doctor校验当前记录并选择实际独立或解压目录，不再默认借用旧产物。详情见[本轮细则](../实施/最终交付入口与构建收口-v1.0.md)和[证据](../verification/final-closure-source.json)。以下为既有说明及历史交付来源。 / Use START-HERE and delivery:final for focused final packaging; current manifests supersede historical build selections below.


本轮服务端、Plus、支付宝和抖音均为当前源码重新构建的成功产物，随完整源码入包；10项关键检查及四服务启动/停止通过，实际HTTPS核对4个HTML和4份Plus资源。全面测试、真实服务/隔离、宿主/真机和云端未执行或未准入，仍需分别完成。[具体证据](../verification/final-closure-source.json) · [既有截图/录屏](../media/plus-video/README.md)。 / All four current build targets pass and are included; focused native startup and HTTP checks do not establish provider, device or production acceptance.

## 1. 交付内容 / Contents

| 编号 / No. | 内容 / Component | 入口 / Entry |
| --- | --- | --- |
| 01 | 支付宝、抖音小程序及17个共享页面 / Both mini-programs and 17 shared screens | `src/mini-alipay/`, `src/mini-douyin/`, `src/shared/` |
| 02 | API、鉴权、照片、方案、订单、资金恢复、领取、社区与售后 / API and business modules | `src/api/` |
| 03 | 内容、制作、后期、QC、独立双复核、交付及实例回收 / Production and recovery workers | `src/worker/` |
| 04 | 十套官方风格、三路线规格、Skill和固定字体 / Presets, specifications, skills and fonts | `assets/` |
| 05 | 双语说明、C定型稿、截图、MP4/WebM/GIF、开发文档 / Bilingual docs, designs and media | `README.md`, `README.en.md`, `docs/` |
| 06 | 当前服务端、网页和双小程序成功产物 / Current server, web and both mini-program outputs | 包内 / In archive: `runtime/build/` |
| 07 | 每项文件SHA-256、构建状态与排除项 / File hashes, build status and exclusions | 包内 / In archive: `DELIVERY-MANIFEST.json` |

源码与构建文件放在同一ZIP，成功产物按实际状态纳入；失败或超时的目标不借用历史文件。包不包含真实配置、个人Codex账户、客户照片、数据库、运行日志或依赖目录。需要联网安装固定依赖及原生工具，并配置外部服务；这不是离线安装器。

One ZIP contains the source and outputs that actually built successfully. Failed/timed-out targets never reuse older outputs. Credentials, personal Codex profiles, customer photos, databases, logs and `node_modules` are excluded. Native tools, pinned dependencies and external services must be installed/configured; this is not an offline installer.

## 2. 首次启动 / First run

在Windows解压到普通项目目录，进入ZIP中的`one-tap-assets`目录后执行：

Extract on Windows, enter the `one-tap-assets` directory, then run:

```powershell
.\scripts\setup-local.ps1
.\scripts\run.ps1 doctor
```

初始化脚本安装项目内原生工具/固定依赖；仅配置不存在时一次性生成回环HTTP配置和随机凭证，不签发证书、不覆盖已有私密配置。`-Phase configure`与`-Phase database`可分开运行；新UTF-8应用库迁移/种子后正常停止本轮启动的集群，数据保留。旧HTTPS/不完整/付费配置原样拒绝，未标记旧本机库须核对/备份后显式`-AllowExistingDatabase`，不重置密码、不清锁。FFmpeg/ffprobe使用PATH或项目本地配置。全部操作不调用Docker、WSL或虚拟机。

Setup creates only loopback HTTP configuration/random credentials when absent, never certificates or private-file replacement. Configuration and native UTF-8 database preparation can run separately via `-Phase configure`/`database`; a DB started by setup stops afterward with data retained. Legacy HTTPS/incomplete/paid configuration is refused untouched. Review/back up an unmarked old local cluster before explicit `-AllowExistingDatabase`; no password reset or lock removal. Use native project-local/PATH media tools. No Docker, WSL or VMs.

### 查看页面 / View screens

```powershell
.\scripts\run.ps1 preview:serve
```

打开`http://127.0.0.1:4173/`。这是双小程序共享页面的浏览器回放，包含合成商品/订单，供查看拍照、识别、方案、订单、领取及作者入口；它不发起真实付款或模型调用，也不是Plus编辑器。关闭本次浏览器标签，终端按`Ctrl+C`停止。

Open `http://127.0.0.1:4173/`. This serves the compiled shared mini-program screens with explicitly synthetic product/order data. It does not buy models, perform payments or implement the Plus editor. Close the opened tab when finished and press `Ctrl+C` to stop.

### 启动后端 / Start the backend

```powershell
.\scripts\run.ps1 local:start
```

一次启动API、Worker、独立实例回收器和媒体维护器；仅HTTP回环/关闭付费配置，按需启动已经准备并绑定所有权的本机数据库，迁移后等待真实HTTP及全部服务就绪。新配置默认`http://127.0.0.1:3100`。任一服务退出或Ctrl+C会停止所属服务及本轮启动的数据库，数据保留；预先运行的集群不停止。`/healthz`检查数据库，`/readyz`保留原删除日志门禁；`local:start --once`做一次启动/退出冒烟。doctor对已停止数据库如实报告未连接，不因此重建配置。

This starts the prepared owned local DB when stopped, then API/Worker/reaper/media maintenance under loopback HTTP with paid flags off. New default: `http://127.0.0.1:3100`. Startup waits for actual HTTP plus all role readiness. Exit/Ctrl+C stops owned services and only a DB it started, retaining data; an already-running cluster remains running. Health/privacy gates remain. `local:start --once` exercises startup/exit; doctor reports a stopped DB as not connected rather than rebuilding configuration.

真实服务使用小程序宿主登录、支付合同、视觉/生成服务、Codex服务凭证及原生受限启动器。默认开关关闭；启动基础服务不会自动启售。配置说明见[快速启动](../guides/QUICKSTART.md)与[环境示例](../../.env.example)。

Live operation requires host login/payment contracts, vision/generation providers, dedicated Codex credentials and the native restricted launcher. Default switches remain off; starting local infrastructure does not enable sales. See [quick start](../guides/QUICKSTART.en.md) and the [environment catalog](../../.env.example).

## 3. 构建与打包 / Build and package

```powershell
# C01宿主协议与HTTP-only载体决策未完成；这里只编译检查，不启用HTTPS。
# C01 remains open; compilation is not device connectivity or HTTPS admission.
.\scripts\run.ps1 delivery:build --smoke
.\scripts\run.ps1 delivery:package
```

当前小程序构建仍保留既有HTTPS回环占位地址，**不是本轮HTTP API地址，也不是可连接真机的配置**；C01宿主协议/载体决策未完成。不擅自增设HTTPS、放宽任意明文宿主或用编译冒称实机。成功产物可在官方工具检查，应用/域名/支付与相册权限及抖音原已核验交易合同仍需独立准入。

Mini-program compilation retains its existing HTTPS loopback placeholder, **not this HTTP API and not device connectivity**. C01’s transport/carrier decision remains open. Do not enable HTTPS or loosen arbitrary cleartext host transport. Successful builds can be inspected in official tools; application/domain/payment/album permissions and Douyin’s admitted contract still need separate acceptance.

`delivery:build --server-only`仅进行类型与服务端构建，其他目标记为NOT_RUN；适用于后端专项收口。该模式的成功只代表所选服务端构建，完整构建状态仍单独保留。The server-only mode explicitly leaves other build targets NOT_RUN.

`delivery:build --skip-mini`执行类型、服务端和网页构建，小程序目标记为NOT_RUN。这是可选缩减模式；本轮实际采用完整构建，四个目标产物均在包内，未混入旧编译物。初版支付宝TIMEOUT、抖音PASS见[原构建记录](../verification/support-desk-initial-build.json)，不升级为最终快照通过。需要小程序产物可做编译检查，但正式宿主连接先等待C01已确认方案。

`delivery:build --skip-mini` builds the server and web pages, explicitly leaving both mini-program outputs NOT_RUN. This is an optional reduced mode. The current delivery actually builds all four targets and includes both current mini-program outputs. Earlier Alipay TIMEOUT and Douyin PASS remain tied to their original snapshot. Host connectivity awaits an explicitly accepted C01 transport/carrier decision; full compilation alone is not that decision.

`delivery:build`直接调用已安装的固定工具，输出到新的独立目录。执行类型检查、服务端、共享页面、支付宝和抖音构建，类型/服务端/网页各180秒、双原生编译各360秒；一个目标失败后仍记录其他目标。`--smoke`仅选照片上传/恢复及原图素材完整双复核交付相关文件，最多180秒；不运行全套。所有状态和日志摘要写入[current.json](current.json)，完整日志留在忽略目录。打包不要求全部检查通过，包清单会显示实际缺项。

`delivery:build` directly invokes installed pinned tools into a fresh isolated directory. Type/server/web commands have a 180-second cap and each native mini-program compiler has a 360-second cap, and failures do not hide other targets. Optional `--smoke` selects photo upload/recovery and photo-pack review/delivery cases, with its own 180-second cap; it does not run the full suite. [current.json](current.json) records exact results and local log hashes. Packaging does not require all checks to pass, and missing components remain explicit.

打包后终端输出ZIP路径、SHA-256、文件数量和各目标状态，产物位于`runtime/releases/`。ZIP包含自身之外每份文件的摘要清单。源码或运行契约变更后必须重新构建；打包时逐项校验成功构建的字节，拒绝悄悄混入新源码或旧产物。

The packager prints the ZIP path, SHA-256, file counts and component statuses under `runtime/releases/`. Its embedded manifest lists every payload file except the manifest itself. Source/contract changes require a new build, and packaged build bytes are checked against the actual build inventory.

## 4. 主流程与剩余工作 / Main flow and remaining work

核心目标仍为：拍照→多模态商品档案→社区预设/规格→冻结清单与费用→内容/制作/后期→文件QC与两个独立复核→交付/相册→实例释放。三路线、官方十套/最少十四变体、交付前修复和社区/售后要求继续保留。

The intended main flow remains photos → multimodal product profile → community preset/specification → frozen pack/budget → content/production/POST → QC and independent dual review → delivery/album → instance release. All three routes, ten official styles/at least fourteen variants, repair, community and aftercare remain required.

| 编号 / No. | 交付后的剩余工作 / Remaining work |
| --- | --- |
| 01 | 原生有声失败修复及保留原声售后已有源码；真实口播质量和各资源完整准入待验 / Native repair/retained-audio aftercare source exists; real voice/resource admission remains pending |
| 02 | 真实Codex原生隔离/清理、模型质量/计费、语音授权及连续多镜变体 / Real runtime, providers, speech and official variants |
| 03 | 支付宝/抖音真机登录、支付/退款、下载/相册和服务域名配置 / Native device and host integrations |
| 04 | 静音/有声社区买家源码和生成式售后已接通；完整商业准入、Plus及云部署待完 / Community buyer/aftercare source is connected; complete admission, Plus and cloud remain pending |
| 05 | 已记录的原生数据库超时与完整验收；不阻断当前源码候选打包 / Historical timeout investigation and comprehensive acceptance |

历史全量失败和单项证据保留在[验证索引](../verification/README.md)；它们不被本轮快速构建改写为全通过。[当前状态](../guides/STATUS.md)继续记录功能缺口。每轮同步双语README、更新说明和远端仓库。

Historical failures remain in the [verification index](../verification/README.md); focused delivery builds never turn them into a complete pass. The [status guide](../guides/STATUS.md) retains functional gaps. Bilingual README, changelog and the remote repository continue to be synchronized.
