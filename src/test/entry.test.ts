import { expect, it } from 'vitest'
import { entryFor, inviteCode } from '../ui/entry'

it('offers playback before a direct broadcast and never auto-connects an invite', () => {
  expect(entryFor('#decider')).toEqual({ page: 'showmatch', preview: 'decider' })
  expect(entryFor('#showmatch')).toEqual({ page: 'showmatch', preview: 'showmatch' })
  expect(entryFor('#room=abjz2')).toEqual({ page: 'squad' })
  expect(inviteCode('#room=abjz2')).toBe('ABJZ2')
  expect(entryFor('#room=BAD')).toEqual({ page: 'home' })
})

it('only opens known exhibits and setup pages', () => {
  for (const [name, page] of Object.entries({ lab: 'lab', rendering: 'graphics', simulation: 'compute',
    armory: 'armory', mist: 'network', sound: 'sound', range: 'range', replays: 'results', credits: 'credits', guide: 'guide' })) {
    expect(entryFor('#' + name)).toEqual({ page })
  }
  for (const hash of ['', '#', '#__proto__', '#constructor', '#play', '#room=', '#decider&run=1']) {
    expect(entryFor(hash)).toEqual({ page: 'home' })
  }
})
