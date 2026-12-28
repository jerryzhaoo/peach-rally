# 提肛大作战 · Peach Rally

跟着音乐节拍做盆底肌训练的微信小程序。一屏单轨、音符随节奏下落，短夹轻点、长夹按住，花朵随收缩向花心合拢；支持每日打卡、日历记录、连续天数与每日排行榜（榜单入口当前隐藏，预留中）。

## 技术栈

- 前端：微信原生小程序（WXML / WXSS / JavaScript），无第三方框架
- 音频：内置 4 首节拍配乐（40 kbps，合计约 1.1 MB），本地播放，无需音频域名
- 后端：微信云开发 CloudBase
  - 云函数 `mini-rhythm`：用户资料、打卡日聚合、头像临时链接
  - 数据库集合：`users`（用户）、`daily`（按天聚合的打卡记录）
  - 云存储：`default` 桶（头像文件）

## 目录结构

```
miniprogram/                小程序主包
  app.js / app.json / app.wxss
  config.js                 云环境 ID 与存储桶名（本地填写）
  pages/home/
    index.js / index.wxml / index.wxss   主页面（训练/打卡/设置）
    rhythm.js / practice.js / calendar.js / leaderboard.js / profile.js / ...
  assets/                   配乐、花朵、图标、分享卡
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
5. 把 `miniprogram/config.js` 的 `envId` 改为你的环境 ID，`storageBucket` 填 `default`。
6. 编译即可离线预览；填好云环境后自动启用登录、头像与打卡同步。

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
| `trainMs` | 当天累计训练时长（毫秒）|
| `firstAt` / `lastAt` | 当天首次 / 最近完成时间 |
| `roundIds` | 已处理的本地记录 ID（幂等去重，保留最近 50 个）|
| `updatedAt` | 服务端接收时间（审计用）|

用户资料存 `users` 表（`openid`、`nickname`、`avatarUrl` 为 `cloud://` fileID）。本地缓存只存头像的临时 http 链接以实现秒开，缓存缺失时由云函数 `getAvatarUrl` 换取新链接。

## 榜单

排行榜入口当前隐藏（见 `miniprogram/pages/home/index.js` 的 `tabs` 中 `hidden: true`），云函数已预留 `board` action。开放前需补充按天聚合查询与防刷审计。

## License

MIT
