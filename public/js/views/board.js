import { get } from '../api.js'
import { date, h, plural } from '../dom.js'
import { track } from '../track.js'
import { isLive, isOver, standing } from '../words.js'

export async function board({ ws, base }) {
  const { handovers, asks, older } = await get(`/workspaces/${ws.id}/board`)
  const live = handovers.filter(isLive)
  const overdue = live.filter((x) => x.overdue)
  const people = new Set(live.map((x) => `${x.personName}|${x.agencyName}`)).size
  const mine = handovers.filter((x) => !isOver(x) && x.holder === x.side)
  const late = overdue.filter((x) => x.holder !== x.side)
  const current = handovers.filter((x) => !isOver(x) && !x.overdue)
  const inUse = current.filter((x) => !x.holder)
  const theirs = current.filter((x) => x.holder && x.holder !== x.side)
  const over = handovers.filter(isOver)

  const rows = (list) => h('ul', { class: 'rows' }, list.map((x) => row(x, base)))
  const group = (title, list, empty) =>
    h('section', { class: 'group' }, h('h2', null, title, list.length ? h('span', { class: 'count' }, String(list.length)) : null), list.length ? rows(list) : h('p', { class: 'quiet' }, empty))

  return h('div', null,
    h('div', { class: 'headline' },
      h('h1', { tabindex: -1 }, whoCanLogIn(live, people)),
      overdue.length ? h('p', { class: 'alert' }, `${plural(overdue.length, 'login')} should have ended already.`) : live.length ? h('p', { class: 'quiet' }, 'Every login is still inside its end date.') : null,
      h('div', { class: 'buttons' },
        asks && ws.role !== 'auditor' ? h('a', { class: 'button primary', href: `${base}/request` }, 'Ask for access') : null,
        handovers.length ? h('a', { class: 'button plain', href: `/api/workspaces/${ws.id}/register.csv`, download: '' }, 'Download register') : null)),
    handovers.length
      ? [
          late.length ? group('Should have ended', late) : null,
          group('Waiting for you', mine, 'Nothing needs you.'),
          theirs.length ? group('Waiting for the other company', theirs) : null,
          inUse.length ? group('In use', inUse) : null,
          over.length ? h('details', { class: 'group' }, h('summary', null, h('h2', null, 'Finished', h('span', { class: 'count' }, String(over.length + older)))), rows(over), older ? h('p', { class: 'hint' }, `The newest ${over.length} are shown. The register holds all of them.`) : null) : null,
        ]
      : h('div', { class: 'panel' }, h('h2', null, 'No handovers yet'),
          h('ol', null,
            h('li', null, h('a', { href: `${base}/companies` }, 'Connect with the other company'), ' using a one-time code.'),
            h('li', null, 'The agency ', h('a', { href: `${base}/people` }, 'adds its people'), '.'),
            h('li', null, 'The agency asks for access. It shows up on both boards.'))))
}

function whoCanLogIn(live, people) {
  if (!live.length) return 'Nobody has live access right now'
  if (live.every((x) => x.side === 'client')) return `${plural(people, 'outside person', 'outside people')} can log in right now`
  if (live.every((x) => x.side === 'agency')) return `${people} of your people can log in at clients right now`
  return `${plural(people, 'person', 'people')} can log in right now`
}

function row(x, base) {
  return h('li', null,
    h('a', { class: `row${x.overdue ? ' overdue' : ''}`, href: `${base}/handover/${x.id}` },
      h('span', { class: 'who' }, h('b', null, x.personName), h('span', null, `${x.system}, ${x.accessLevel}`)),
      h('span', { class: 'where' }, standing(x), h('span', { class: 'quiet' }, x.partner)),
      track(x),
      h('span', { class: 'ends' }, x.risk === 'high' ? h('span', { class: 'tag' }, 'High risk') : null, isOver(x) ? null : h('span', null, x.overdue || x.lapsed ? 'Ended ' : 'Ends ', date(x.dueOn)))))
}
