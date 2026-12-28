/** @param {unknown} saved @param {number} completedRounds */
export function restorePractice(saved, completedRounds) {
  return typeof saved === 'number' && Number.isFinite(saved) && saved >= 0 ? saved : completedRounds * 60_000
}

/** @param {number} initialMs */
export function createPracticeClock(initialMs) {
  let totalMs = initialMs
  let position = 0
  let timestamp = 0
  let running = false

  /** @param {number} next @param {number} now */
  function sample(next, now) {
    if (!running) return totalMs
    next = Math.min(60, Math.max(0, next))
    const played = (next - position) * 1000
    const elapsed = Math.max(0, now - timestamp)
    // Track media progress, not time spent paused, loading, or seeking forward.
    if (played > 0 && played <= elapsed + 250) totalMs += played
    position = next
    timestamp = now
    return totalMs
  }

  return {
    /** @param {number} next @param {number} now */
    resume(next, now) {
      if (running) return
      position = next
      timestamp = now
      running = true
    },
    sample,
    /** @param {number} next @param {number} now */
    stop(next, now) {
      sample(next, now)
      running = false
      return totalMs
    },
  }
}

/** @param {number} seconds */
export function splitPractice(seconds) {
  return { minutes: Math.floor(seconds / 60), seconds: String(seconds % 60).padStart(2, '0') }
}
