![alt text](image.png)# 提肛大作战 · Peach Rally

跟着音乐节拍做提肛训练的微信小程序。一屏单轨、音符随节奏下落，短夹轻夹、长夹保持，花朵随收缩向花心合拢；支持每日打卡、日历记录、连续天数与每日排行榜（榜单入口当前隐藏，预留中）。

## 技术栈

- 前端：微信原生小程序（WXML / WXSS / JavaScript），无第三方框架
- 音频：12 首原创电音改编曲目（48 kbps 单声道 mp3，共约 5 MB）存云存储 `default/tracks/`，首次播放按需下载并缓存到本机；主包只放曲库元数据与鼓点谱面
- 后端：微信云开发 CloudBase
  - 云函数 `mini-rhythm`：用户资料、打卡日聚合、头像临时链接、永久解锁曲目（`getUnlocks` / `claimTrack`）
  - 数据库集合：`users`（用户；`unlockedTracks` 永久解锁曲目、`streakCycleStart` 7 天活动起点、`lastClaimId` 幂等键）、`daily`（按天聚合的打卡记录）
  - 云存储：`default` 桶（`avatars/` 头像、`tracks/` 曲目）

## 目录结构

```
miniprogram/                小程序主包
  app.js / app.json / app.wxss
  config.js                 云环境 ID 与存储桶名（本地填写）
  pages/home/
    index.js / index.wxml / index.wxss   主页面（作战/打卡/设置）
    rhythm.js / playlist.js（曲库与鼓点谱面）/ practice.js / calendar.js / ...
  assets/                   封面、花朵、图标、分享卡
cloudfunctions/mini-rhythm/ 云函数
  index.js
  package.json
cloudbaserc.example.json    云函数部署配置示例
project.config.json         微信开发者工具项目配置
```

## 本地运行

1. 微信开发者工具 → 导入项目，目录选本仓库根目录（需替换 `project.config.json` 中的 `appid` 为你自己的小程序 AppID）。
2. 开通云开发，创建 `users`、`daily` 两个集合，权限选「仅创建者可读写」。
3. 创建云存储桶 `default`（公开读，5 MB 上限），并添加 RLS 策略：
   - `SELECT`：`USING (true)`
   - `INSERT` / `UPDATE`：`WITH CHECK (auth.uid() IS NOT NULL)`
4. 复制 `cloudbaserc.example.json` 为 `cloudbaserc.json`，填入你自己的环境 ID、腾讯云 SecretId / SecretKey，然后部署云函数：
   ```bash
   tcb fn deploy mini-rhythm --cwd . --force
   ```
   云函数代码有改动后需重新执行这条部署命令，否则新 action（如 `getUnlocks` / `claimTrack`）在云端不存在。
5. 把 `miniprogram/config.js` 的 `envId` 改为你的环境 ID，`storageBucket` 填 `default`。
6. 编译可预览界面与歌单；曲目音频走云存储，完成第 7 步后才能播放（离线模式仅本机数据，无法加载云曲目）。填好云环境后自动启用登录、头像与打卡同步。
7. 把曲目上传到云存储 `default/tracks/`（保持 `01.mp3`~`12.mp3` 文件名）。本环境是 PostgreSQL 模式，用 CloudBase CLI（需先 `tcb login`）：
   ```bash
   python tools/upload-tracks.py                 # 批量上传 12 首
   tcb storage objects list -b default          # 核对
   tcb storage policies list                    # 核对 RLS
   ```
   单文件等价命令：`tcb storage objects upload demo-tracks/mp3/01.mp3 tracks/01.mp3 -b default --content-type audio/mpeg --upsert`；CLI 会自动补桶名前缀，实际 Key 为 `default/tracks/01.mp3`。也可在云开发控制台「云存储 / default / 文件管理」里点「上传文件」。桶需 `public=true` 且 `objects` 表有 `SELECT USING(true)` 的 RLS 策略（第 3 步），否则 API 访问被拒绝。
8. 代码已用 `config.js` 里的 `bucketId`（云开发控制台「设置 → 存储桶管理」的存储桶名称）自动拼标准 fileID `cloud://<env>.<bucketId>/default/tracks/01.mp3`，并在失败时回退尝试简写格式。若仍提示「云曲目读取失败」，先确认桶的 RLS 策略（第 3、7 步），再在**微信开发者工具 → 云开发 → 存储**里查看文件的 `cloud://` 文件 ID（CloudBase 网页控制台的「文件管理」不显示该 ID），写入 `tools/track-fileids.json`（形如 `{"01":"cloud://...","02":"..."}`）后运行 `python tools/gen-playlist.py`。也可临时填网页控制台「生成临时链接」给出的 http 地址验证（链接有有效期，不宜长期依赖）。首次播放下载约 400 KB 并缓存到本机，之后可离线播放。

> `cloudbaserc.json` 已加入 `.gitignore`，密钥不会进仓库。请勿把真实 SecretId/SecretKey 提交到公开仓库。

## 关于 CBF 环境的凭证

如果你的云开发环境是腾讯云独立版（新 CBF 后端，`TENCENTCLOUD_RUNENV=CBF`），`wx-server-sdk` 不会自动注入凭证，需要在云函数 `cloud.init()` 中显式传入 `secretId` / `secretKey`（见 `cloudfunctions/mini-rhythm/index.js`）。环境变量名**不能**用 `TCB_` 前缀（腾讯云保留名），本例用 `APP_SECRET_ID` / `APP_SECRET_KEY`。

同时，云存储需使用 `@cloudbase/node-sdk`（4.x）以支持 PostgreSQL 环境，数据库用 `wx-server-sdk`（2.6.3）。

## 数据模型

`daily` 集合按天聚合，一天一条记录：

| 字段 | 说明 |
|---|---|
| `openid` | 微信用户标识 |
| `day` | 北京时间日序（`floor((ts+8h)/86400000)`）|
| `rounds` | 当天完成次数 |
| `trainMs` | 当天累计作战时长（毫秒）|
| `firstAt` / `lastAt` | 当天首次 / 最近完成时间 |
| `roundIds` | 已处理的本地记录 ID（幂等去重，保留最近 50 个）|
| `updatedAt` | 服务端接收时间（审计用）|

用户资料存 `users` 表（`openid`、`nickname`、`avatarUrl` 为 `cloud://` fileID）。本地缓存只存头像的临时 http 链接以实现秒开，缓存缺失时由云函数 `getAvatarUrl` 换取新链接。

## 榜单

排行榜入口当前隐藏（见 `miniprogram/pages/home/index.js` 的 `tabs` 中 `hidden: true`），云函数已预留 `board` action。开放前需补充按天聚合查询与防刷审计。

## License

MIT
