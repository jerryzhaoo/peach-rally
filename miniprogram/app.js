const { envId } = require('./config')

App({
  onLaunch() {
    if (!wx.cloud) return
    wx.cloud.init({
      env: envId || undefined,
      traceUser: true,
    })
    this.cloudReady = Boolean(envId)
  },
  cloudReady: false,
})
