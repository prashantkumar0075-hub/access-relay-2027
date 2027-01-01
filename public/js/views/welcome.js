import { post } from '../api.js'
import { field, form, h } from '../dom.js'
import { track } from '../track.js'

const PROBLEMS = {
  'sign-in': 'That sign-in did not go through. Nothing was changed. Try again, and use the same browser tab until it finishes.',
  cancelled: 'You stopped the sign-in before it finished.',
  unavailable: 'SSOJet cannot be reached right now. Try again in a minute.',
}

export function loginUrl({ email, returnTo = location.pathname, again = false } = {}) {
  const params = new URLSearchParams({ returnTo })
  if (email) params.set('login_hint', email)
  if (again) params.set('prompt', 'login')
  return `/auth/login?${params}`
}

/** What a signed-out visitor sees: the problem, a finished example, and the way in. */
export function landing({ setup, invited }) {
  const problem = PROBLEMS[new URLSearchParams(location.search).get('problem')]
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'email', maxlength: 254, placeholder: 'you@company.com' })
  const signIn = setup.ready
    ? form({
        fields: field('Work email', email, 'Optional. It takes you straight to your company’s sign-in.'),
        submit: 'Sign in with SSOJet',
        send: ({ email: typed }) => location.assign(loginUrl({ email: typed, returnTo: invited ? location.pathname : '/' })),
      })
    : h('div', { class: 'panel' }, h('h2', null, 'Sign-in is not set up yet'), h('p', null, 'Whoever runs this server still has to add these settings:'), h('ul', null, setup.problems.map((p) => h('li', null, p))))

  return h('div', { class: 'landing' },
    h('section', { class: 'pitch' },
      h('h1', { tabindex: -1 }, invited ? 'You have been invited to a workspace.' : 'The project ended. Who can still log in?'),
      h('p', { class: 'lead' }, invited
        ? 'Sign in with the email address the invite was sent to, and you are in.'
        : 'Agencies get into their clients’ Salesforce, Marketo and ad accounts. Access Relay keeps both companies on one record until that access is confirmed as gone.'),
      problem ? h('p', { class: 'problem', role: 'alert' }, problem) : null,
      signIn),
    h('section', { class: 'example', 'aria-labelledby': 'example' },
      h('h2', { id: 'example' }, 'One handover, from both sides'),
      track({ status: 'returned' }, { labels: true, names: { agency: 'Brightlane, the agency', client: 'Kestrel Foods, the client' } }),
      h('p', null, 'Kavya from Brightlane has finished in Marketo and handed the access back. The yellow mark has passed to Kestrel Foods: only they can confirm that the login is gone.')),
    h('section', { class: 'facts' },
      h('div', null, h('h2', null, 'Neither side can skip a step'), h('p', null, 'The client approves and removes. The agency asks and hands back. Nobody can act for both.')),
      h('div', null, h('h2', null, 'One leaver, every client'), h('p', null, 'When somebody leaves the agency, one button recalls their access at every client at once.')),
      h('div', null, h('h2', null, 'A record you can hand over'), h('p', null, 'Each handover exports as a signed file that shows if anything in it was changed.'))))
}

/** First sign-in: make a company. */
export function firstWorkspace({ me, go, more = false }) {
  const radio = (value, title, text, checked) =>
    h('label', { class: 'choice' }, h('input', { type: 'radio', name: 'side', value, checked }), h('span', null, h('b', null, title), h('br'), text))
  return h('div', { class: 'narrow' },
    h('h1', { tabindex: -1 }, more ? 'Add another company' : `Welcome, ${me.user.name.split(' ')[0]}. Set up your company.`),
    form({
      fields: [
        field('Company name', h('input', { name: 'name', required: true, maxlength: 80, autocomplete: 'organization', value: more ? '' : (me.organisation ?? '') })),
        h('fieldset', null, h('legend', null, 'Which side are you on?'),
          radio('agency', 'We are the agency', 'Our people log in to clients’ systems.', true),
          radio('client', 'We are the client', 'Outside people log in to our systems.')),
        h('label', { class: 'choice' }, h('input', { type: 'checkbox', name: 'sample', value: 'yes', checked: !more }), h('span', null, h('b', null, 'Start with sample data'), h('br'), 'A made-up partner company and five handovers, so you can try every step alone. You can end it at any time.')),
      ],
      submit: 'Create workspace',
      send: async ({ name, side, sample }, key) => {
        const { id } = await post('/workspaces', { name, sample: sample ? side : null }, key)
        await go(`/w/${id}/${sample ? 'board' : 'companies'}`, { refresh: true })
      },
    }))
}
