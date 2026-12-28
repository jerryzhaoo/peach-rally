const leadIn = 4
const approach = 3.8
const line = 86
const mixVersion = 'settings-bed-4'
const difficultyLabels = { low: '低难度', medium: '中难度', high: '高难度' }
const tracks = [
  { name: '霓虹律动', bpm: 96, level: '轻快入门', difficulty: 'low' },
  { name: '海盐微风', bpm: 80, level: '舒缓节奏', difficulty: 'low' },
  { name: '落日飞驰', bpm: 112, level: '动感进阶', difficulty: 'medium' },
  { name: '闪电派对', bpm: 128, level: '快速挑战', difficulty: 'high' },
].map((track, i) => ({ ...track, difficultyLabel: difficultyLabels[track.difficulty], art: `/assets/song${i}.jpg` }))
const actions = [
  { label: '短夹', symbol: '▲', color: 'tight' },
  { label: '长夹', symbol: '━', color: 'hold' },
]

// Offsets are in beats. Each group is followed by space to release before the next one.
const warmup = { groups: [[0], [3], [7, 8, 9, 10]], holdAt: 13, bars: 5 }
const recovery = { groups: [[0], [3], [7]], holdAt: 10, bars: 5 }
const fourBeat = { groups: [[0, 1, 2, 3], [7]], holdAt: 11, bars: 5 }
const syncopated = { groups: [[0], [3.5, 4.5, 5.5, 6.5], [10]], holdAt: 13, bars: 5 }
const finale = { groups: [[0], [4, 5, 6, 7, 8.5, 9.5]], holdAt: 13, bars: 5 }
const arrangements = {
  low: [warmup, recovery, fourBeat, recovery, recovery],
  medium: [warmup, recovery, syncopated, fourBeat, recovery, fourBeat],
  high: [warmup, syncopated, recovery, finale, fourBeat, recovery],
}

const previewNotes = [
  { ...actions[0], id: 0, lane: 0, symbol: '1', y: 67, tail: 67, length: 0, sustained: false },
  { ...actions[0], id: 1, lane: 0, symbol: '2', y: 50, tail: 50, length: 0, sustained: false },
  { ...actions[1], id: 2, lane: 1, y: 31, tail: 8, length: 23, sustained: true },
]

/** @typedef {{id:number, time:number, end:number, lane:number, label:string, hint:string, symbol:string, color:string, sustained:boolean}} Note */
/** @param {number} bpm */
function chart(bpm) {
  /** @type {Note[]} */
  const notes = []
  const beatSeconds = 60 / bpm
  const hold = Math.round(3 / beatSeconds)
  const difficulty = tracks.find(t => t.bpm === bpm)?.difficulty
  const phrases = difficulty === 'high' ? arrangements.high : difficulty === 'medium' ? arrangements.medium : arrangements.low
  function add(beat, length, lane, hint, symbol = actions[lane].symbol) {
    notes.push({
      ...actions[lane], id: beat, lane, hint, symbol,
      time: beat * beatSeconds, end: (beat + length) * beatSeconds,
      sustained: lane !== 0,
    })
  }
  let start = leadIn
  for (const phrase of phrases) {
    for (const group of phrase.groups) {
      // Skip a group as a whole if the song is about to end; never cut a four-hit run short.
      if (start + group[group.length - 1] + 1 > bpm - 2) continue
      group.forEach((beat, i) => {
        const hint = group.length === 1 ? '轻夹一下，马上放松' : `第 ${i + 1} / ${group.length} 下 · 夹完马上放松`
        add(start + beat, 0.72, 0, hint, group.length === 1 ? '▲' : String(i + 1))
      })
    }
    if (start + phrase.holdAt + hold <= bpm - 2) {
      add(start + phrase.holdAt, hold, 1, '轻夹保持，尾巴过环就放松')
    }
    start += phrase.bars * 4
  }
  return notes
}

/** @param {Note[]} notes @param {number} time */
function visibleNotes(notes, time) {
  const position = at => line * (1 - (at - time) / approach)
  return notes.filter(note => note.time - time <= approach &&
    (note.sustained ? note.end > time : note.time >= time)
  ).map(note => {
    const y = note.sustained ? Math.min(line, position(note.time)) : position(note.time)
    const tail = note.sustained ? Math.max(0, Math.min(y, position(note.end))) : y
    return { ...note, y: y.toFixed(2), tail: tail.toFixed(2), length: (y - tail).toFixed(2) }
  })
}

/** @param {Note[]} notes @param {number} bpm @param {number} time */
function cue(notes, bpm, time) {
  const elapsedBeats = Math.floor((time + 0.000001) * bpm / 60)
  if (elapsedBeats < leadIn) {
    return { lane: -1, phase: `预备 ${leadIn - elapsedBeats}`, hint: '看准光环，准备开始', remaining: '', actionProgress: 0 }
  }
  const active = notes.find(note => time >= note.time && time < note.end)
  if (!active) return { lane: -1, phase: '放松', hint: '完全放松，等下一颗音符', remaining: '', actionProgress: 0 }
  const left = active.end - time
  return {
    lane: active.lane, phase: active.label, hint: active.hint,
    remaining: active.sustained ? `${(Math.ceil(left * 10) / 10).toFixed(1)} 秒` : '',
    actionProgress: active.sustained ? (1 - left / (active.end - active.time)) * 100 : 0,
  }
}

/** @param {Note[]} notes @param {number} time */
function cuePulse(notes, time) { return notes.find(note => time >= note.time && time - note.time < .27) }

/** @param {Note} note @param {number} time */
function holdProgress(note, time) {
  return Math.round(100 * Math.max(0, Math.min(1, (time - note.time) / (note.end - note.time))))
}

const sparkAngles = [-135, -106, -82, -57, -30, -8, 18, 46, 73, 106]

export { actions, tracks, chart, cue, cuePulse, visibleNotes, holdProgress, sparkAngles, mixVersion, previewNotes }
