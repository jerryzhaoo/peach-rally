import { playlist, charts } from './playlist'

const leadIn = 4
const approach = 3.8
const line = 86
const mixVersion = 'settings-bed-4'
const difficultyLabels = { low: '低难度', medium: '中难度', high: '高难度' }
// 曲库来自 playlist.js（音频在云存储，这里只有元数据与谱面）
const tracks = playlist.map(track => ({ ...track, difficultyLabel: difficultyLabels[track.difficulty] }))
const actions = [
  { label: '短夹', symbol: '▲', color: 'tight' },
  { label: '长夹', symbol: '━', color: 'hold' },
]

const previewNotes = [
  { ...actions[0], id: 0, lane: 0, symbol: '1', y: 67, tail: 67, length: 0, sustained: false },
  { ...actions[0], id: 1, lane: 0, symbol: '2', y: 50, tail: 50, length: 0, sustained: false },
  { ...actions[1], id: 2, lane: 1, y: 31, tail: 8, length: 23, sustained: true },
]

/** @typedef {{id:number, time:number, end:number, lane:number, label:string, hint:string, symbol:string, color:string, sustained:boolean, section:string, prep:string, holdSec:number}} Note */
/** @param {object} track */
function chart(track) {
  const bpm = track?.bpm || tracks[0].bpm
  const duration = track?.duration || 60
  const beatSeconds = 60 / bpm
  // 谱面由 tools/gen-playlist.py 从各曲真实鼓点导出，随曲库一起进主包
  const data = charts[track?.num] || { notes: [], sections: [], rests: [] }
  /** @type {Note[]} */
  const notes = data.notes.map((n, i) => ({
    ...actions[n.lane], id: Math.round(n.beat * 1000) + i, lane: n.lane,
    symbol: n.lane === 0 ? '▲' : '━',
    time: n.beat * beatSeconds, end: (n.beat + n.length) * beatSeconds,
    sustained: n.lane !== 0, label: n.label, hint: n.hint,
    prep: n.prep || '', section: n.section || '', holdSec: n.holdSec || 0,
  }))
  return { notes, sections: data.sections, rests: data.rests, bpm, duration, beatSeconds }
}

/** @param {Note[]} notes @param {number} time */
function visibleNotes(notes, time) {
  const position = at => line * (1 - (at - time) / approach)
  return notes.filter(note => note.time - time <= approach &&
    (note.sustained ? note.end > time : note.time >= time)
  ).map(note => {
    const y = note.sustained ? Math.min(line, position(note.time)) : position(note.time)
    const tail = note.sustained ? Math.max(0, Math.min(y, position(note.end))) : y
    return { ...note, y: y.toFixed(2), tail: tail.toFixed(2), length: (y - tail).toFixed(2), near: y >= 72 }
  })
}

// 统一动作口径为「短夹 / 长夹」，不用「快夹/轻夹/夹紧」等叫法
const say = text => String(text || '')
  .replace(/快夹/g, '短夹')
  .replace(/稳住夹紧/g, '长夹保持')
  .replace(/轻夹保持/g, '长夹保持')
  .replace(/准备夹紧/g, '准备开夹')
  .replace(/漂亮!/g, '好样的!')

/** @param {{notes:Note[],sections:object[],rests:object[],beatSeconds:number}} data @param {number} bpm @param {number} time */
function cue(data, bpm, time) {
  const notes = Array.isArray(data) ? data : data.notes
  const sections = Array.isArray(data) ? [] : data.sections
  const rests = Array.isArray(data) ? [] : data.rests
  const beatSeconds = 60 / bpm
  const section = sections.find(s => time >= s.startTime && time < s.endTime)?.name || ''
  const base = { section, prep: '', feedback: '', remaining: '', actionProgress: 0 }
  const elapsedBeats = Math.floor((time + 0.000001) / beatSeconds)
  if (elapsedBeats < leadIn) {
    return { ...base, lane: -1, phase: `预备 ${leadIn - elapsedBeats}`, hint: '看准桃子，准备开始' }
  }
  const active = notes.find(note => time >= note.time && time < note.end)
  if (!active) {
    const rest = rests.find(r => time >= r.time && time < r.end)
    const next = notes.find(note => note.time > time && note.time - time <= beatSeconds * 1.2)
    let done = null
    for (let i = notes.length - 1; i >= 0; i--) {
      if (notes[i].end <= time && time - notes[i].end < .45) { done = notes[i]; break }
      if (notes[i].end < time - .45) break
    }
    return {
      ...base, lane: -1,
      phase: say(rest ? rest.label : next ? '准备夹紧!' : '放松'),
      hint: rest ? '完全放松，等下一段鼓点进来' : next ? '吸口气，下一拍跟着鼓点夹' : '完全放松，等下一颗音符',
      prep: say(next?.prep || ''), feedback: done ? '好样的!' : '',
    }
  }
  const left = active.end - time
  return {
    ...base, lane: active.lane, phase: say(active.label), hint: say(active.hint),
    remaining: active.sustained ? `${(Math.ceil(left * 10) / 10).toFixed(1)} 秒` : '',
    actionProgress: active.sustained ? (1 - left / (active.end - active.time)) * 100 : 0,
  }
}

/**
 * 当前时刻应触发的夹拍脉冲。
 * 短夹只在起始触发一次；长夹按节拍切成若干「积分拍」，每个积分拍算一次夹拍
 * —— 一直夹紧 = 连续多次短夹，combo 持续 +1，同时带动火花/音效/震动。
 * @param {Note[]} notes @param {number} time @param {number} beatSeconds
 */
function cuePulse(notes, time, beatSeconds = 0.5) {
  const step = Math.max(0.28, Math.min(0.45, beatSeconds * 0.75))
  for (const note of notes) {
    if (time < note.time) continue
    if (!note.sustained) {
      if (time - note.time < .27) return { ...note, pulseId: note.id, holdStep: 0 }
      continue
    }
    if (time >= note.end) continue
    const k = Math.floor((time - note.time) / step)
    const slotStart = note.time + k * step
    if (slotStart < note.end && time - slotStart < .27) {
      return { ...note, pulseId: `${note.id}-h${k}`, holdStep: k }
    }
  }
  return null
}

/** @param {Note} note @param {number} time */
function holdProgress(note, time) {
  return Math.round(100 * Math.max(0, Math.min(1, (time - note.time) / (note.end - note.time))))
}

const sparkAngles = [-135, -106, -82, -57, -30, -8, 18, 46, 73, 106]

export { actions, tracks, chart, cue, cuePulse, visibleNotes, holdProgress, sparkAngles, mixVersion, previewNotes }
