# 一品成片：交付使用入口 / Start here

**内网已部署 / LAN service is live:** [首页 / Home](http://192.168.31.20:38480/), [Plus](http://192.168.31.20:38480/plus/), [演示 / Replay](http://192.168.31.20:38480/preview/)。高位端口仅 HTTP 38480（38443 已关闭）；凭据见服务器 `/root/cfg/one-tap-assets/credentials.txt`。真实小程序身份、模型、商户和隔离准入仍待；先读[部署和使用边界](docs/deployment/HTTP内网部署与运维-2026-10-31.md)。 / LAN access is available; native identity, real providers/payments and production admission still require configuration.


主入口是**支付宝小程序、抖音小程序**；Plus网页承担图片深化、视频选段/裁切/定时字幕、原声保留/静音、图片批量和社区预设编排。普通用户拍照后由多模态识别商品，再选择社区方案，确认素材清单和费用，制作完成后领取并保存到相册。官方提供10套风格、14个执行变体。

The primary clients are the Alipay and Douyin mini-programs. Photograph a product, review multimodal recognition, choose a community preset, confirm the deliverables and fee, then collect the assets. Plus adds advanced image/video editing, image batches and community preset composition. The official catalog has 10 styles and 14 execution variants.

## 1. 先看交付范围 / Check the package

| 编号 / No. | 内容 / Contents | 入口 / Entry |
| --- | --- | --- |
| 01 | 双小程序及共享页面 / Native mini-programs and shared screens | `src/mini-alipay/`, `src/mini-douyin/`, `src/shared/` |
| 02 | API、持久队列、制作/复核/回收 / API, durable jobs, production, review and cleanup | `src/api/`, `src/worker/` |
| 03 | Plus / Advanced workspace | `src/web/`, API `/plus/` |
| 04 | 实际构建状态 / Actual build results | [current.json](docs/delivery/current.json) |
| 05 | ZIP、文件摘要与缺项 / Archive, hashes and omissions | [package.json](docs/delivery/package.json), archive `DELIVERY-MANIFEST.json` |
| 06 | 当前完成与待办 / Completed and pending work | [STATUS](docs/guides/STATUS.md) |
| 07 | C设计、截图、视频和GIF / Design, screenshots, recordings and GIFs | [视频工作台媒体](docs/media/plus-video/README.md), [设计定型](docs/设计/定型/C-柚子创作社-v1.0/README.md) |

包内`docs/delivery/package.json`是生成的交付描述，文件摘要见根目录`DELIVERY-MANIFEST.json`；ZIP整体SHA256保存在包外的`SHA256SUMS`和仓库交付指针中，避免自引用。 / The embedded descriptor and root manifest work after extraction; the ZIP digest is supplied outside the archive.

仓库构建使用新的独立目录；ZIP将本次成功的产物映射到`runtime/build/`。启动入口核对记录内的源码、契约、字体和所用产物摘要，再选择实际目录；当前构建损坏时会明确报错。显式设置`YPCC_BUILD_ROOT`表示开发者主动选择本地产物，该模式会标记为未校验。

Repository builds use fresh isolated output directories. The ZIP maps successful outputs to `runtime/build/`. Startup verifies the recorded source, contract, font and selected output hashes before choosing a directory. An explicit `YPCC_BUILD_ROOT` selects developer outputs and is reported as unverified.

## 2. 本人两端作品 / Link your two accounts

账户与隐私 → 绑定支付宝与抖音账号 → 本端发起；本人另一平台输入码并加入；发起端核对双方第二确认码完成。我的素材 → 查看已绑定端作品。Plus批准时可明确选择作品来源。任一端可解除，原订单、付款与退款继续由原平台负责。

Start from Account & privacy, join from your other mini-program, then verify matching second codes on the originating device. Open the bound source in My assets or select it during mobile Plus approval. Either end can revoke the link; payment and refund responsibility stay with the original platform. [Screens and recording](docs/media/account-bindings/README.md).

复杂预设创作：Plus首页单独申请预设编排权限，原账号手机核对并允许当前端来源；电脑编排保存后，从手机“社区 → 我的草稿”继续样例、授权与发布。已绑定来源只能共享作品，不能借用作者身份。[详细操作及截图](docs/实施/Plus社区预设编排与云端续编-v1.0.md)。

For advanced community creation, request authoring explicitly and approve it from the original native account. Compose and save on Plus, then continue samples, rights and publication from the same account's mobile draft list. Linked-source project access cannot author on behalf of that source.

## 3. Windows首次运行 / First run

进入仓库或解压后的`one-tap-assets`目录：

From the repository or extracted `one-tap-assets` directory:

```powershell
.\scripts\setup-local.ps1
.\scripts\run.ps1 doctor
.\scripts\run.ps1 local:start
```

初始化联网安装项目内原生工具和固定依赖；只有不存在配置时生成回环HTTP与随机凭证，不创建证书、不重置已有私密配置。原生数据库准备与Web配置分阶段，新建UTF-8应用库并迁移/种子化；本轮启动的数据库完成后正常停止、数据保留。旧HTTPS/不完整/付费配置或无所有权的旧集群明确拒绝，先人工核对，不自动改写。FFmpeg/ffprobe通过PATH或本地私密配置提供。`local:start`验证HTTP与当前构建，启动API、Worker、回收器和维护器；按`Ctrl+C`只停所属服务与本次启动的数据库，不停预先运行的集群。无Docker、WSL、虚拟机或自动浏览器。

Setup creates a loopback HTTP configuration and random credentials only when absent; it never issues certificates or overwrites private configuration. Configuration and native UTF-8 database preparation are separate phases. Setup-started PostgreSQL is normally stopped after migration/seed, retaining data. Legacy HTTPS, incomplete/paid configuration and unowned old clusters require explicit review rather than silent rewriting. `local:start` checks HTTP and the selected build, starts all four services and stops only owned services and a database it started; a previously running cluster remains running. No Docker, WSL, VMs or automatic browser launch.

新配置默认API：`http://127.0.0.1:3100`；实际Plus：`http://127.0.0.1:3100/plus/`，只供本机原生开发。既有HTTP LAN部署不被初始化改动。可分别运行`setup-local.ps1 -Phase configure`和`-Phase database`；只有核对并备份旧本机库后才使用`-AllowExistingDatabase`，该选项不是覆盖配置或清锁。浏览器页面回放可另运行：

New setup defaults to `http://127.0.0.1:3100` and `/plus/`, for loopback native development only. Existing HTTP LAN deployment is unchanged. Use `setup-local.ps1 -Phase configure` or `-Phase database` separately; `-AllowExistingDatabase` is explicit migration/adoption after reviewing/backing up the old local cluster, not permission to overwrite configuration or clear locks. To view the synthetic replay separately:

```powershell
.\scripts\run.ps1 preview:serve
```

访问`http://127.0.0.1:4173/`。回放使用合成数据；实际Plus在API同源地址运行，需要手机主动授权。浏览完关闭所属无用标签，终端按`Ctrl+C`结束回放。

Open `http://127.0.0.1:4173/`. The replay uses synthetic data. Actual Plus runs at the API origin and requires explicit phone authorization. Close unused tabs and stop the preview terminal when finished.

## 4. 双小程序与重新交付 / Mini-programs and rebuilding

小程序正式宿主目前仍要求其准入的HTTPS传输，而本项目对外HTTP-only约束不变，C01协议/载体决策尚未完成。不得将本机HTTP地址当真机可用API、擅自新增HTTPS或放宽任意明文宿主地址。现有成功编译仅供源码/官方开发者工具检查，ZIP内目录为`runtime/build/mini-alipay`与`runtime/build/mini-douyin`；AppID、宿主协议/域名、登录/支付/相册权限和真机须待C01明确后独立验收，抖音交易仍需原已核验合同。

C01 remains unresolved: host-approved mini-program transport requires HTTPS while this project must stay HTTP-only externally. Do not enable HTTPS or loosen host transport as part of setup. Successful compilation is not native-device connectivity; application IDs, approved transport/domain, login/payment/album permissions and device acceptance remain separately gated. Douyin trade still requires the admitted contract.

在Git仓库中快速生成新交付包：

To create another delivery from the Git repository:

```powershell
.\scripts\run.ps1 delivery:final
# Only server/web, with mini-program outputs explicitly NOT_RUN:
.\scripts\run.ps1 delivery:final --skip-mini
```

执行必要类型检查、所选构建并打包，不运行全面测试。失败目标保留实际状态，成功产物可随源码出包；源码/契约/产物摘要不一致则拒绝混包。终端及[交付清单](docs/delivery/package.json)给出ZIP路径和SHA256。包不含依赖目录、工具、密钥或数据库，并非离线安装器。

This runs type checking, selected builds and packaging without the full test suite. Failed targets remain explicit; a partial archive can still contain successful outputs and all source. Source/contract/output mismatches stop packaging. Dependencies, tools, credentials and databases are excluded; the archive is not an offline installer.

## 5. 上线前仍需完成 / Still required for live operation

| 编号 / No. | 待完成 / Required work |
| --- | --- |
| P01 | 专用原生隔离启动器、OS身份/权限/网络限制及真实清理证明 / Dedicated native isolation and cleanup admission |
| P02 | 真实Codex、视觉/生成/听音、用量费率、存储、登录支付和云环境 / Actual providers, billing, storage, host identity/payment and cloud configuration |
| P03 | 双平台官方工具与iOS/Android真机登录、付款、下载、相册验收 / Host-tool and device acceptance |
| P04 | 完整58项、官方变体质量/成本容量及长期运营验收 / Full acceptance, quality, cost, capacity and operations |

真实服务和销售默认关闭。当前源码、原生媒体/数据库链路及构建证据不等于真实模型质量、生产隔离或云端上线。本人双平台主动绑定见[绑定与共享作品](docs/实施/双平台本人账号绑定与共享作品-v1.0.md)，真实宿主实测仍待；ASR、多轨/视频批量等扩展范围见[当前状态](docs/guides/STATUS.md)。详细方案与使用逻辑见[中文README](README.md) / [English README](README.en.md)。

Live services and sales remain disabled by default. Source, native media/database execution and build evidence do not establish real model quality, production isolation or cloud deployment. See the status page for remaining extensions.
