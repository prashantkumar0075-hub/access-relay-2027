import { get, post } from '../api.js'
import { confirm, date, dateTime, endOfDay, field, form, h, localDay, notice } from '../dom.js'
import { track } from '../track.js'
import { ACTION, standing } from '../words.js'
import { loginUrl } from './welcome.js'

export async function handover({ ws, me, base, id, redraw }) {
  const url = `/workspaces/${ws.id}/handovers/${id}`
  const { handover: x, events } = await get(url)
  const names = { agency: `${x.agencyName}, the agency`, client: `${x.clientName}, the client` }

  return h('div', { class: 'detail' },
    h('p', null, h('a', { href: `${base}/board` }, 'Back to the board')),
    h('h1', { tabindex: -1 }, `${x.personName} in ${x.system}`),
    h('p', { class: x.overdue ? 'alert' : 'lead' }, standing(x)),
    track(x, { labels: true, names }),
    h('div', { class: 'handover' },
      h('div', { class: 'steps' }, next({ x, me, url, redraw })),
      h('section', { class: 'record' }, h('h2', null, 'What happened'), h('ol', null, events.map(event)),
        h('p', null, h('a', { href: `/api${url}/evidence`, download: '' }, 'Download as a signed file')),
        h('p', { class: 'hint' }, `The file shows if any line is changed later. It proves what was recorded here, not what happened inside ${x.system}.`)),
      h('dl', null,
        fact('Access', x.accessLevel), fact('Reason', x.reason), fact('Agency', x.agencyName), fact('Client', x.clientName),
        fact('Ends', date(x.dueOn)), fact('Risk', x.risk === 'high' ? 'High, approval needs a fresh sign-in' : 'Standard'),
        x.grantRef ? fact('Switched on', x.grantRef) : null, x.removalRef ? fact('Removed', x.removalRef) : null)))
}

const fact = (name, value) => [h('dt', null, name), h('dd', null, value)]

function event(e) {
  return h('li', { class: e.side }, h('p', null, h('b', { title: e.actorEmail }, e.actor), ` from ${e.company} ${ACTION[e.action].done}.`), h('p', { class: 'note' }, e.note), h('p', { class: 'quiet' }, dateTime(e.at)))
}

function dayInput(dueOn) {
  const from = new Date(Math.max(Date.now(), Date.parse(dueOn)))
  return h('input', { type: 'date', name: 'day', required: true, min: localDay(from, 1), max: localDay(new Date(), 364), value: localDay(from, 14) })
}

/** The steps this person can take now. One is open, and the rest are a choice away. */
const FORWARD = ['approve', 'grant', 'return']

function next({ x, me, url, redraw }) {
  const parts = []
  if (x.samplePartner && x.holder && x.holder !== x.side) {
    parts.push(
      h('section', { class: 'panel sample' }, h('h2', null, `${x.partner} is sample data`), h('p', null, 'Nobody works there, so you can play their turn and carry on.'),
        form({ fields: [], kind: 'plain', submit: `Play ${x.partner}’s turn`, send: async (_v, key) => { await post(`${url}/sample-turn`, {}, key); notice(`${x.partner} took its turn.`); await redraw() } })),
    )
  }
  if (!x.actions.length) return parts
  if (x.needsStepUp && ['approve', 'extend'].some((a) => x.actions.includes(a))) {
    parts.push(
      h('section', { class: 'panel' }, h('h2', null, 'Confirm it is you'),
        h('p', null, 'This is high-risk access. To approve it or give more time, sign in once more with SSOJet. That then counts for 15 minutes.'),
        h('a', { class: 'button primary', href: loginUrl({ email: me.user.email, again: true }) }, 'Sign in again')),
    )
  }
  // The step that moves the handover on comes first, so nobody declines by pressing the button they are given.
  const open = x.actions.filter((a) => !((a === 'approve' || a === 'extend') && x.needsStepUp)).sort((a, b) => FORWARD.includes(b) - FORWARD.includes(a))
  const choice = h('div', { class: 'chosen' })
  const choose = (action) => {
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.action === action))
    const words = ACTION[action]
    choice.replaceChildren(
      form({
        kind: words.kind,
        fields: [action === 'extend' ? field('New last day', dayInput(x.dueOn)) : null, field(words.note, h('input', { name: 'note', required: true, maxlength: 240, autocomplete: 'off' }), 'Both companies can read this. Never put a password here.')],
        submit: words.button,
        send: async ({ note, day }, key) => {
          if (action === 'recall' && !(await confirm({ title: `Recall ${x.personName}’s access?`, body: `${x.agencyName} will be asked to hand back ${x.system} now.`, yes: 'Recall access' }))) return
          try {
            await post(`${url}/steps`, { action, note, revision: x.revision, ...(day ? { dueOn: endOfDay(day) } : {}) }, key)
          } catch (e) {
            if (e.code === 'stale' || e.code === 'wrong_step' || e.code === 'step_up') { notice(e.message); return redraw() }
            throw e
          }
          notice(`${words.said}.`)
          await redraw()
        },
      }),
    )
  }
  const tabs = h('div', { class: 'picker', role: 'group', 'aria-label': 'Choose a step' }, open.map((a) => h('button', { type: 'button', 'data-action': a, onclick: () => { choose(a); choice.querySelector('input').focus() } }, ACTION[a].button)))
  if (open.length) {
    parts.push(h('section', { class: 'panel' }, h('h2', null, x.holder === x.side ? 'Your turn' : 'You can also'), open.length > 1 ? tabs : null, choice))
    choose(open[0])
  }
  return parts
}
