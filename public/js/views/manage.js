import { get, post } from '../api.js'
import { confirm, date, field, form, h, notice, plural } from '../dom.js'
import { ROLE } from '../words.js'

const button = (text, kind, act) =>
  h('button', { type: 'button', class: kind, onclick: async (e) => {
    e.target.disabled = true
    try { await act() } catch (error) { notice(error.message) } finally { e.target.disabled = false }
  } }, text)

const outcome = ({ recalled, stopped }) => [recalled ? `${plural(recalled, 'login')} recalled` : null, stopped ? `${plural(stopped, 'request')} stopped` : null].filter(Boolean).join(' and ') || 'Nothing was open'

/** The agency's own people. They need no login here; they are who the access is for. */
export async function people({ ws, redraw }) {
  const { people: list } = await get(`/workspaces/${ws.id}/people`)
  const may = ws.role !== 'auditor'
  return h('div', null,
    h('h1', { tabindex: -1 }, 'Your people at clients'),
    h('p', { class: 'lead' }, 'When somebody leaves, recall all of their client access in one step.'),
    list.length
      ? h('ul', { class: 'rows list' }, list.map((p) =>
          h('li', { class: p.left ? 'gone' : '' },
            h('span', { class: 'who' }, h('b', null, p.name), h('span', null, p.title)),
            h('span', { class: 'where' }, p.live ? `${plural(p.live, 'live login')} at ${plural(p.clients, 'client')}` : 'No live access'),
            p.left ? h('span', { class: 'quiet' }, 'Has left')
              : may ? button('They are leaving', 'plain', async () => {
                  const body = p.live ? `This recalls ${plural(p.live, 'live login')} at ${plural(p.clients, 'client')} and withdraws anything still pending. Every client is asked to remove the login.` : 'They have no live access. Anything still pending is withdrawn, and they cannot be given access again.'
                  if (!(await confirm({ title: `Is ${p.name} leaving?`, body, yes: p.live ? 'Recall everything' : 'Mark as left' }))) return
                  notice(`${outcome(await post(`/workspaces/${ws.id}/people/${p.id}/left`))}.`)
                  await redraw()
                }) : null)))
      : h('p', { class: 'quiet' }, 'Nobody yet. Only agencies need this page.'),
    may ? h('section', { class: 'panel narrow' }, h('h2', null, 'Add a person'),
      form({
        fields: [field('Name', h('input', { name: 'name', required: true, maxlength: 80, autocomplete: 'off' })), field('Job title', h('input', { name: 'title', required: true, maxlength: 80, autocomplete: 'off' }))],
        submit: 'Add person',
        send: async (v, key) => { await post(`/workspaces/${ws.id}/people`, v, key); notice(`${v.name} was added.`); await redraw() },
      })) : null)
}

export async function companies({ ws, redraw }) {
  const { companies: list } = await get(`/workspaces/${ws.id}/companies`)
  const owner = ws.role === 'owner'
  const code = h('div', { 'aria-live': 'polite' })
  return h('div', null,
    h('h1', { tabindex: -1 }, 'Companies you work with'),
    list.length
      ? h('ul', { class: 'rows list' }, list.map((c) =>
          h('li', { class: c.ended ? 'gone' : '' },
            h('span', { class: 'who' }, h('b', null, c.pending ? 'Waiting for your client' : c.partner), h('span', null, c.pending ? ['Code works until ', date(c.codeExpiresAt)] : `${c.side === 'agency' ? 'Your client' : 'Your agency'}${c.sample ? ', sample data' : ''}`)),
            h('span', { class: 'where' }, c.pending ? '' : c.live ? plural(c.live, 'live login') : 'No live access'),
            c.ended ? h('span', { class: 'quiet' }, 'Ended')
              : owner && !c.pending ? button('End the work', 'plain', async () => {
                  if (!(await confirm({ title: `End the work with ${c.partner}?`, body: `This recalls ${plural(c.live, 'live login')} and stops open requests. Finished records stay.`, yes: 'End and recall' }))) return
                  notice(`${outcome(await post(`/workspaces/${ws.id}/companies/${c.id}/end`, { reason: 'The project is over' }))}.`)
                  await redraw()
                }) : null)))
      : h('p', { class: 'quiet' }, 'You are not connected to anyone yet.'),
    owner ? h('div', { class: 'columns' },
      h('section', { class: 'panel' }, h('h2', null, 'You are the agency'), h('p', null, 'Make a code and give it to your client. It works once, for 7 days.'), code,
        button('Make a code', 'primary', async () => {
          const made = await post(`/workspaces/${ws.id}/companies/code`)
          code.replaceChildren(h('p', { class: 'code' }, made.code), h('p', { class: 'hint' }, 'Copy it now. It is not shown again.'))
        })),
      h('section', { class: 'panel' }, h('h2', null, 'You are the client'),
        form({
          fields: field('Code from your agency', h('input', { name: 'code', required: true, maxlength: 40, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' })),
          submit: 'Connect',
          send: async (v, key) => { const { partner } = await post(`/workspaces/${ws.id}/companies/join`, v, key); notice(`You are connected to ${partner}.`); await redraw() },
        }))) : null)
}

export async function team({ ws, me, redraw, go }) {
  const { members, invites } = await get(`/workspaces/${ws.id}/team`)
  const owner = ws.role === 'owner'
  const link = h('div', { 'aria-live': 'polite' })
  const roles = (name, chosen) => h('select', { name }, Object.entries(ROLE).map(([value, text]) => h('option', { value, selected: value === chosen }, text)))
  return h('div', null,
    h('h1', { tabindex: -1 }, `Who can use ${ws.name} here`),
    me.organisation ? h('p', { class: 'lead' }, `People who sign in through ${me.organisation} in SSOJet join by themselves as auditors.`) : null,
    h('ul', { class: 'rows list' }, members.map((m) => {
      const role = roles('role', m.role)
      role.setAttribute('aria-label', `Role for ${m.name}`)
      role.addEventListener('change', async () => {
        try {
          await post(`/workspaces/${ws.id}/members/${m.id}/role`, { role: role.value })
          notice(`${m.name} is now ${role.value === 'operator' || role.value === 'owner' || role.value === 'auditor' ? `an ${role.value}` : role.value}.`)
          await (m.you ? go(location.pathname, { refresh: true }) : redraw())
        } catch (e) { role.value = m.role; notice(e.message) }
      })
      return h('li', null, h('span', { class: 'who' }, h('b', null, m.name, m.you ? ' (you)' : ''), h('span', null, m.email)),
        h('span', { class: 'where' }, owner ? role : ROLE[m.role]),
        owner && !m.you ? button('Remove', 'plain', async () => {
          if (!(await confirm({ title: `Remove ${m.name}?`, body: 'They can no longer open this workspace. What they did stays in the record.', yes: 'Remove' }))) return
          await post(`/workspaces/${ws.id}/members/${m.id}/role`, { role: null })
          notice(`${m.name} was removed.`)
          await redraw()
        }) : null)
    }), invites.map((i) => h('li', null, h('span', { class: 'who' }, h('b', null, i.email), h('span', null, `Invited as ${i.role}`)), h('span', { class: 'where quiet' }, 'Link works until ', date(i.expiresAt)),
      button('Cancel invite', 'plain', async () => { await post(`/workspaces/${ws.id}/invites/${i.id}/cancel`); notice('The invite was cancelled.'); await redraw() })))),
    owner ? h('section', { class: 'panel narrow' }, h('h2', null, 'Invite a colleague'),
      form({
        fields: [field('Work email', h('input', { type: 'email', name: 'email', required: true, maxlength: 254, autocomplete: 'off' })), field('Role', roles('role', 'operator'))],
        submit: 'Make invite link',
        send: async (v, key) => {
          const { token } = await post(`/workspaces/${ws.id}/invites`, v, key)
          link.replaceChildren(h('p', { class: 'code small' }, `${location.origin}/join/${token}`), h('p', { class: 'hint' }, `Send this to ${v.email} yourself. Only that address can use it, once, within 7 days.`))
        },
      }), link) : null)
}
