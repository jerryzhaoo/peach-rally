// 云开发环境 ID。在微信开发者工具「云开发」面板或腾讯云 CloudBase 控制台复制，形如 'cloud1-xxxxxxxx'。
// 留空 = 离线模式（数据仅存本机）。
module.exports = {
  envId: 'net-cod-d2g84lgaf8d936382',
  // 云存储桶名：PG 环境的对象 key 必须以桶名开头（如 default/avatars/x.png）
  storageBucket: 'default',
  // COS 存储桶名称（云开发控制台「设置 → 存储桶管理」可复制），用于拼 cloud:// fileID
  bucketId: '6e65-net-cod-d2g84lgaf8d936382-1579262449',
  // 激励视频广告位 ID（公众平台 → 流量主 → 广告位）。填入后点「看视频解锁」即弹真实激励视频；
  // 留空或广告拉取失败时静默走本地解锁兜底，不向玩家暴露调试信息
  rewardedAdUnitId: 'adunit-f259a9d5126ef799',
  // 微信订阅消息模板 ID（公众平台 → 功能 → 订阅消息 → 我的模板）
  reminderTemplateId: 'hU4CvfH4_4nj0rOvc6QzFkljH1BoFM52mlOn8sYVvqU',
}
