/**
 * Builds elements without ever parsing HTML, so nothing a person typed can become markup.
 * h('p', { class: 'x', onclick: fn }, 'text', child, null)
 */
export function h(tag, props, ...children) {
  return fill(document.createElement(tag), props, children)
}

export function svg(tag, props, ...children) {
  return fill(document.createElementNS('http://www.w3.org/2000/svg', tag), props, children)
}

function fill(el, props, children) {
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue
    if (name.startsWith('on')) el.addEventListener(name.slice(2), value)
    else if (name === 'value') el.value = value
    else el.setAttribute(name, value === true ? '' : value)
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false))
  return el
}

const day = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const moment = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
export const date = (iso) => h('time', { datetime: iso }, day.format(new Date(iso)))
export const dateTime = (iso) => h('time', { datetime: iso }, moment.format(new Date(iso)))

/** A day on this person's own calendar, as a date field wants it. */
export function localDay(from, plusDays = 0) {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + plusDays)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** The last second of that day, where this person is. */
export function endOfDay(day) {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d, 23, 59, 59).toISOString()
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

let ids = 0
/** A labelled field. The error line is tied to it, so screen readers announce it. */
export function field(label, control, hint) {
  const id = `f${++ids}`
  control.id = id
  const hintEl = hint ? h('p', { class: 'hint', id: `${id}-hint` }, hint) : null
  if (hint) control.setAttribute('aria-describedby', `${id}-hint`)
  return h('div', { class: 'field' }, h('label', { for: id }, label), control, hintEl)
}

/**
 * A form that sends once at a time, keeps what was typed when something fails, and
 * uses one key per attempt so a retry after a lost connection cannot act twice.
 */
export function form({ fields, submit, secondary = [], send, kind = 'primary' }) {
  const problem = h('p', { class: 'problem', role: 'alert', hidden: true })
  const button = h('button', { type: 'submit', class: kind }, submit)
  let key = crypto.randomUUID()
  const el = h(
    'form',
    {
      novalidate: true,
      oninput: () => (key = crypto.randomUUID()),
      onsubmit: async (e) => {
        e.preventDefault()
        problem.hidden = true
        const empty = [...el.elements].find((c) => !c.checkValidity())
        if (empty) {
          show(`${el.querySelector(`label[for="${empty.id}"]`)?.textContent ?? 'This field'}: ${empty.validationMessage}`)
          empty.focus()
          return
        }
        for (const b of el.querySelectorAll('button')) b.disabled = true
        try {
          await send(Object.fromEntries(new FormData(el)), key)
        } catch (error) {
          if (!error.offline) key = crypto.randomUUID()
          show(error.message)
        } finally {
          for (const b of el.querySelectorAll('button')) b.disabled = false
        }
      },
    },
    fields,
    problem,
    h('div', { class: 'buttons' }, button, secondary),
  )
  function show(text) {
    problem.textContent = text
    problem.hidden = false
  }
  return el
}

/** Asks before something that is hard to undo. Resolves to true only on the named button. */
export function confirm({ title, body, yes }) {
  return new Promise((resolve) => {
    const box = h(
      'dialog',
      { 'aria-labelledby': 'ask', onclose: () => { resolve(box.returnValue === 'yes'); box.remove() } },
      h('form', { method: 'dialog' }, h('h2', { id: 'ask' }, title), h('p', null, body),
        h('div', { class: 'buttons' }, h('button', { value: 'yes', class: 'danger' }, yes), h('button', { value: 'no', class: 'plain', autofocus: true }, 'Keep things as they are'))),
    )
    document.body.append(box)
    box.showModal()
  })
}

export function notice(text) {
  const place = document.getElementById('notice')
  place.replaceChildren(h('p', null, text))
  clearTimeout(notice.timer)
  notice.timer = setTimeout(() => place.replaceChildren(), 7000)
}
