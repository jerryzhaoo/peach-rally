export const nicknameLimit = 12
// 未登录：nickname 为空；登录后由微信头像 + 昵称构成
export const defaultProfile = { nickname: '', avatarUrl: '' }

export function readProfile(value) {
  const nickname = typeof value?.nickname === 'string'
    ? value.nickname.trim().slice(0, nicknameLimit).replace(/[\uD800-\uDBFF]$/, '')
    : ''
  // 缓存里存的是云存储的临时 http 链接（图片本体，秒开）；
  // fileID 只保存在云端 users 表，缓存过期时再向云端换取新链接
  const avatarUrl = typeof value?.avatarUrl === 'string' ? value.avatarUrl : ''
  return { nickname, avatarUrl }
}

export const isLoggedIn = profile => Boolean(profile && profile.nickname)
