import { get, post } from './api.js'
import { h, notice } from './dom.js'
import { board } from './views/board.js'
import { handover } from './views/handover.js'
import { companies, people, team } from './views/manage.js'
import { request } from './views/request.js'
import { firstWorkspace, landing } from './views/welcome.js'

const PAGES = { board, handover, request, people, companies, team }
const TABS = [['board', 'Board'], ['people', 'People'], ['companies', 'Companies'], ['team', 'Team']]
const TITLES = { board: 'Board', handover: 'Handover', request: 'Ask for access', people: 'People', companies: 'Companies', team: 'Team' }

const main = document.getElementById('main')
const top = document.getElementById('top')
let me = null
let setup = null
let drawing = 0
let shown = ''

const isPath = (path) => path.startsWith('/') && !path.startsWith('//')

/** Moves to a page inside the app. `refresh` also re-reads which workspaces you have. */
async function go(path, { refresh = false, replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path)
  if (refresh) me = await get('/me')
  await draw()
}

async function draw({ keepFocus = false } = {}) {
  const turn = ++drawing
  shown = location.pathname
  const [, first, second, page = 'board', id] = location.pathname.split('/')
  let view
  let title
  let ws = null
  try {
    if (!me) {
      view = landing({ setup, invited: first === 'join' })
      title = 'Sign in'
    } else if (first === 'join') {
      const joined = await post('/invites/accept', { token: second })
      notice('You are in.')
      return go(`/w/${joined.id}/board`, { refresh: true, replace: true })
    } else if (first === 'w' && second === 'new') {
      view = firstWorkspace({ me, go, more: true })
      title = 'Add a company'
    } else if (first === 'w') {
      ws = me.workspaces.find((w) => w.id === second) ?? null
      if (!ws || !PAGES[page]) view = missing()
      else view = await PAGES[page]({ ws, me, id, go, base: `/w/${ws.id}`, redraw: () => draw({ keepFocus: true }) })
      title = ws ? TITLES[page] : 'Not found'
    } else if (me.workspaces.length) {
      return go(`/w/${me.workspaces[0].id}/board`, { replace: true })
    } else {
      view = firstWorkspace({ me, go })
      title = 'Set up'
    }
  } catch (error) {
    if (error.status === 401) return
    view = failed(error)
    title = 'Problem'
  }
  if (turn !== drawing) return
  document.title = `${title}, Access Relay`
  drawTop(ws, page)
  main.replaceChildren(view)
  if (!draw.first) main.querySelector('h1')?.focus({ preventScroll: keepFocus })
  if (!keepFocus && !draw.first) scrollTo(0, 0)
  draw.first = false
}
draw.first = true

function drawTop(ws, page) {
  const home = h('a', { class: 'brand', href: ws ? `/w/${ws.id}/board` : '/' }, h('img', { src: '/icon.svg', alt: '', width: 28, height: 28 }), 'Access Relay')
  if (!me) return top.replaceChildren(home)
  const pick = h('select', { 'aria-label': 'Company', onchange: (e) => go(`/w/${e.target.value}${e.target.value === 'new' ? '' : '/board'}`) },
    !ws && h('option', { value: '', disabled: true, selected: true }, 'Choose a company'),
    me.workspaces.map((w) => h('option', { value: w.id, selected: w.id === ws?.id }, w.name)), h('option', { value: 'new' }, 'Add another company'))
  top.replaceChildren(...[home,
    me.workspaces.length ? pick : h('span'),
    ws ? h('nav', { 'aria-label': 'Main' }, TABS.map(([key, text]) => h('a', { href: `/w/${ws.id}/${key}`, 'aria-current': key === page ? 'page' : null }, text))) : null,
    h('form', { method: 'post', action: '/auth/logout', class: 'me' }, h('span', { title: me.user.email }, me.user.name), h('button', { class: 'link' }, 'Sign out'))].filter(Boolean))
}

const missing = () => h('div', { class: 'narrow' }, h('h1', { tabindex: -1 }, 'That page is not in your workspaces'), h('p', null, 'It may belong to another company, or the address is wrong.'), h('a', { class: 'button primary', href: '/' }, 'Go to your board'))

const failed = (error) => h('div', { class: 'narrow' }, h('h1', { tabindex: -1 }, error.status === 404 || error.status === 410 ? 'That did not work' : 'This page could not be loaded'), h('p', null, error.message),
  h('div', { class: 'buttons' }, h('button', { class: 'primary', onclick: () => draw() }, 'Try again'), h('a', { class: 'button plain', href: '/' }, 'Go to your board')))

document.addEventListener('click', (e) => {
  const link = e.target.closest('a')
  if (!link || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || link.hasAttribute('download') || link.origin !== location.origin) return
  if (!isPath(link.pathname) || /^\/(auth|api)\//.test(link.pathname) || link.hash) return
  e.preventDefault()
  go(link.pathname)
})
addEventListener('popstate', () => {
  // Jumping to a part of this page, as the skip link does, must not redraw it and lose what was typed.
  if (location.pathname !== shown) draw()
})
addEventListener('signed-out', () => {
  if (!me) return
  me = null
  notice('Your sign-in has ended. Sign in again to continue.')
  draw()
})

async function start() {
  try {
    setup = await (await fetch('/api/setup')).json()
    if (setup.practice) {
      const banner = document.getElementById('banner')
      banner.append(h('p', null, 'Practice mode. Sign-in here is a stand-in for SSOJet, and nothing is saved.'))
      banner.hidden = false
    }
    if (setup.ready && (await (await fetch('/auth/session')).json()).isAuthenticated) me = await get('/me')
  } catch (error) {
    if (error.status !== 401) {
      main.replaceChildren(failed(error.status === undefined ? { message: 'Access Relay could not be reached. Check your connection and try again.' } : error))
      main.querySelector('button').onclick = () => location.reload()
      return
    }
  }
  if (me?.joined) notice(`You joined ${me.joined} as an auditor.`)
  await draw()
}
start()
