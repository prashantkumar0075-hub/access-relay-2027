import { get, post } from '../api.js'
import { field, form, h, notice } from '../dom.js'

const LEVEL_HINT = { Salesforce: 'For example, Campaign edit permission set', 'Marketo Engage': 'For example, Marketing User role', 'Google Ads': 'For example, Standard access to one account' }

export async function request({ ws, base, me, go }) {
  const { companies } = await get(`/workspaces/${ws.id}/companies`)
  const { people } = await get(`/workspaces/${ws.id}/people`)
  const clients = companies.filter((c) => c.side === 'agency' && !c.pending && !c.ended)
  const staff = people.filter((p) => !p.left)
  const title = h('h1', { tabindex: -1 }, 'Ask a client for access')
  if (!clients.length || !staff.length) {
    return h('div', { class: 'narrow' }, title,
      h('div', { class: 'panel' }, h('h2', null, 'Two things come first'),
        h('ul', null,
          clients.length ? null : h('li', null, h('a', { href: `${base}/companies` }, 'Connect a client'), '. If you are the client, the agency asks and you approve.'),
          staff.length ? null : h('li', null, h('a', { href: `${base}/people` }, 'Add the person'), ' who needs to get in.'))))
  }
  const option = (value, text = value) => h('option', { value }, text)
  const level = h('input', { name: 'accessLevel', required: true, maxlength: 240, autocomplete: 'off' })
  const levelField = field('Access needed', level, 'The smallest role that does the job.')
  const today = new Date()
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const inDays = (n) => ymd(new Date(today.getFullYear(), today.getMonth(), today.getDate() + n))
  return h('div', { class: 'narrow' }, title,
    form({
      fields: [
        field('Client', h('select', { name: 'connectionId', required: true }, clients.map((c) => option(c.id, c.partner)))),
        field('Who needs to get in', h('select', { name: 'personId', required: true }, staff.map((p) => option(p.id, `${p.name}, ${p.title}`)))),
        field('System', h('select', { name: 'system', required: true, onchange: (e) => (levelField.querySelector('.hint').textContent = LEVEL_HINT[e.target.value] ?? 'The smallest role that does the job.') }, me.systems.map((s) => option(s)))),
        levelField,
        field('Reason', h('input', { name: 'reason', required: true, maxlength: 240, autocomplete: 'off' }), 'The work this is for. Both companies can read it.'),
        field('Last day', h('input', { type: 'date', name: 'day', required: true, min: inDays(0), max: inDays(364), value: inDays(30) }), 'From the next day on it shows as overdue on both boards.'),
        h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'high', value: 'yes' }), h('span', null, h('b', null, 'This is high-risk access'), h('br'), 'Admin rights, exports or billing. The client has to sign in again before they can approve it.')),
      ],
      submit: 'Send request',
      send: async ({ day, high, ...rest }, key) => {
        const [y, m, d] = day.split('-').map(Number)
        const dueOn = new Date(y, m - 1, d, 23, 59, 59).toISOString()
        const { id } = await post(`/workspaces/${ws.id}/handovers`, { ...rest, dueOn, risk: high ? 'high' : 'standard' }, key)
        notice('Request sent. It is on your client’s board now.')
        await go(`${base}/handover/${id}`)
      },
    }))
}
