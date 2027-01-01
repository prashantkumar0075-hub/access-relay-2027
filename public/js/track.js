import { h, svg } from './dom.js'

/** The five legs of a handover, and the company that runs each one. */
const LEGS = [
  { action: 'request', side: 'agency', label: 'Asked for' },
  { action: 'approve', side: 'client', label: 'Approved' },
  { action: 'grant', side: 'client', label: 'Switched on' },
  { action: 'return', side: 'agency', label: 'Handed back' },
  { action: 'remove', side: 'client', label: 'Removed' },
]

/** How many legs are behind us for each status. */
const DONE = { requested: 1, approved: 2, active: 3, recalled: 3, returned: 4, closed: 5, declined: 1, withdrawn: 1 }

/**
 * Two lanes, one per company. The line crosses between them as the handover passes
 * from one to the other, and the baton marks the leg that is next.
 */
export function track(handover, { labels = false, names } = {}) {
  const done = DONE[handover.status]
  const stopped = handover.status === 'declined' || handover.status === 'withdrawn'
  const running = handover.status !== 'closed' && !stopped
  const points = LEGS.map((leg, i) => ({ ...leg, x: 10 + i * 20, y: leg.side === 'agency' ? (labels ? 32 : 25) : labels ? 68 : 75 }))
  const path = (list) => list.map((p, i) => `${i ? 'L' : 'M'}${p.x} ${p.y}`).join('')
  const line = (d, name) => svg('path', { d, class: name, 'vector-effect': 'non-scaling-stroke' })

  const skipped = (p) => p.action === 'return' && handover.status === 'closed' && handover.handedBack === false
  const marks = points.map((p, i) => {
    const state = skipped(p) ? 'skipped' : i < done ? 'done' : running && i === done ? 'next' : 'ahead'
    return h('li', { class: `mark ${p.side} ${state}` }, h('span', { class: 'dot' }), labels ? h('span', { class: 'mark-label' }, skipped(p) ? 'Not handed back' : p.label) : null)
  })
  const described = running ? `${done} of 5 steps done. Next: ${LEGS[done].label.toLowerCase()}, by the ${LEGS[done].side}.` : handover.status === 'closed' ? (handover.handedBack === false ? 'Removed by the client without a hand-back.' : 'All 5 steps done.') : `Stopped: ${handover.status}.`

  return h(
    'div',
    { class: `track${labels ? ' labelled' : ''}${stopped ? ' stopped' : ''}`, role: 'img', 'aria-label': described },
    names ? [h('span', { class: 'lane-name agency' }, names.agency), h('span', { class: 'lane-name client' }, names.client)] : null,
    h('div', { class: 'lanes', 'aria-hidden': 'true' },
      svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none' }, line(path(points), 'course'), line(path(points.slice(0, done).filter((p) => !skipped(p))), 'run')),
      h('ol', null, marks)),
  )
}
