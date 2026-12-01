# 原生快速启动

当前入口见[START-HERE](../../START-HERE.md)。快速出包可运行`.\scripts\run.ps1 delivery:final`；本轮启动会验证并选择当前记录的独立/解压产物。全面测试不作为打包前提；具体状态和未完成项见[STATUS](STATUS.md)与[本轮交付](../实施/最终交付入口与构建收口-v1.0.md)。


2026-10-31快速功能收口：Plus原片视频选段、裁切、定时字幕、原声保留/静音、独立手机授权与确认付款、新MP4/真实首帧封面/文案交付已接通。有声选段封存完整原选段与成片WAV，通过原声技术比对、独立听音及事实/风格双复核；手填字幕不冒充ASR。有声视频的免费受限售后仅修改文案并保留原音视频。4项原生关键链路检查、4项真实浏览器流程及类型/server/Plus/支付宝/抖音构建通过，未执行全面测试。543源码、38迁移、106业务/38管理接口、316schema/82实体；新增10份截图/MP4/WebM/GIF，原180媒体及方案C保持。原生数据库/HTTPS/MCP/FFmpeg实际运行，账户、付款、模型/听音判定及隔离身份为合成；真实服务和销售默认关闭。双端真机、真实服务/隔离准入、云端部署、多轨与视频批量/自动转写/复杂作者工具、长期身份绑定及58项完整验收仍待。

[视频剪辑需求、协议与配置](../实施/Plus原片视频剪辑与定时字幕-v1.0.md) · [截图与录屏](../media/plus-video/README.md) · [准确证据](../verification/plus-video-source.json) · [编号完成与待办](STATUS.md)。下文保留此前方案和历史验证来源；当前新增范围以上述视频剪辑说明及本轮证据为准。

## 1. 依赖与浏览器回放

准备Git、PowerShell和网络；文档契约核验另需本机Python 3。原生开发验证使用Node 24.22.1、pnpm 10.13.1；初始化脚本从Node官方源获取24 LTS并核对官方摘要，PostgreSQL使用EDB 17.6-1原生二进制（记录下载摘要，不宣称已有独立发布方摘要）。

```powershell
.\scripts\bootstrap-native.ps1
.\scripts\run.ps1 install --frozen-lockfile
.\scripts\run.ps1 dev:preview
```

浏览器访问`http://127.0.0.1:4173/`。回放复用共享页面，数据全部来自`src/preview/fixtures.ts`；不调用业务API、供应商或支付，不需要`.env.local`。顶部场景选择器可直接进入订单/领取等后续状态，不代表已经完成真实制作。用完关闭标签并在服务终端按`Ctrl+C`。

## 2. 原生数据库与API

本机需要原生FFmpeg与ffprobe可执行文件；可放在项目的`runtime/tools/`，脚本不会借助WSL或自动调用其他项目里的容器。提供可用的Windows二进制并核对来源，随后配置路径。

```powershell
.\scripts\bootstrap-native.ps1 -Postgres
.\scripts\run.ps1 exec tsx scripts/dev-setup.ts
```

首次执行仅在配置不存在时一次性发布回环HTTP配置与随机凭证，不创建`runtime/tls/`或证书。可用`--phase=configure`单独准备Web配置、`--phase=database`单独准备原生库，默认all。新库SCRAM认证、回环55432、UTF-8应用库/迁移/种子；本轮启动的集群完成后正常停止、原数据保留。旧配置只读校验、原字节保留；HTTPS/TLS、付费开关、远程库、不完整/重复字段或不匹配目录拒绝。没有配置但已有库也拒绝重生密码；先核对/备份旧集群，再显式`--allow-existing-database`接纳，绝不重置密码/库或清锁。不要先复制空模板，不输出或提交凭证。

在生成文件中配置以下非凭证示例，替换为项目内实际路径：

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

新配置API默认`http://127.0.0.1:3100`。推荐`setup-local.ps1`构建后使用`run.ps1 local:start`统一启动；它对准备好的所属本机库按需启动，验证实际HTTP就绪，退出时只停止自己启动的集群并保留数据。数据库已停止时，单独`dev:api`并不会自动启动数据库；`doctor`如实报告未连通，不应据此重置配置。付费/生成/发布/听音全部关闭，不是可售服务。业务/管理契约在`assets/development/v1.1/contracts/`，生成客户端位于`src/shared/contracts/`。

## 3. 独立Worker与维护

每个命令放在独立的项目根目录终端：

```powershell
.\scripts\run.ps1 dev:worker
.\scripts\run.ps1 dev:reaper
.\scripts\run.ps1 dev:media-maintenance
```

开发Worker在付费开关关闭时可运行恢复/维护基础，不注册未获准制作能力，不能假装消费所有生产任务。生产模式缺少必需阶段时拒绝启动生成服务。`start:api`、`start:worker`、`start:reaper`、`start:media-maintenance`运行`build:server`生成的编译入口。

独立签名删除日志的管理入口为：

```powershell
.\scripts\run.ps1 privacy:journal initialize
.\scripts\run.ps1 privacy:journal status
```

只有配置独立日志目录、来源和签名密钥后才初始化；目录不得随数据库旧备份一起回滚。恢复使用`block/replay/finish --expected-head-sha256=<外部固定摘要>`，须先阅读[原生备份恢复协议](../实施/数据库外删除日志与原生备份恢复-v1.0.md)。财务恢复未准入时保持付费关闭；不要重建空日志、删锁或伪造检查点来绕过门禁。

## 4. 双小程序构建与真实联调

```powershell
# C01协议/载体决策未完成：此处只编译检查，不能据此启用HTTPS或连接真机。
.\scripts\run.ps1 build:alipay
.\scripts\run.ps1 build:douyin
```

成功产物可在官方开发者工具导入，但C01仍阻断正式宿主：宿主的HTTPS传输要求与本项目对外HTTP-only尚无已确认兼容方案。不擅自增加HTTPS、放宽任意HTTP地址或将编译当真机通过。应用/商户、登录/上传/支付/相册权限及抖音已核验交易合同仍须独立准入。不要把私密值写入`TARO_APP_*`。

回环HTTP不是手机可用正式后端，既有LAN HTTP不因本轮初始化变更。实际Plus及管理页面由API同源`/plus/`、`/ops/`提供；`dev:preview`是独立的合成共享页面回放，不发起真实付款或模型调用。

## 5. 检查与录制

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

`verify:implementation`集中顺序运行类型、单元、原生集成、服务端和双小程序六项，并刷新源码/契约/资源摘要；其他逐项命令用于有针对性的检查，不必无变化重复全套。集成测试需要上述数据库与原生FFmpeg/ffprobe，角色/供应商/宿主为显式合成夹具。日志在忽略的`runtime/test-results/`，公开摘要在`docs/verification/`。

回放录屏需先启动`dev:preview`，再按[演示指南](DEMO.md)执行`docs:media`。源码变化要刷新实现证据；UI变化要更新对应截图、录屏、GIF及清单，文档变化要核对链接。发布时正常提交推送并核对远端，遵循[贡献约束](../../CONTRIBUTING.md)。

可见标识可独立复录：`.\scripts\run.ps1 docs:disclosure`。它使用自绘素材和原生静帧视频，不调用外部模型；检查实际图片及完整450帧，关闭连接并回收目录。见[标识媒体与范围](../media/ai-disclosure/README.md)。
