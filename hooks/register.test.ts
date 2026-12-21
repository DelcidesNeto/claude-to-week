import { expect, test } from 'claude-code/testing'

import { budget, DEFAULT_RESET_DAY, onResetDay } from './register'

const week = { percentUsed: 14, resetsAt: '2026-11-12T10:00:00.000Z' }
const at = (iso: string) => Date.parse(iso)

test('the first day of the window allows one seventh of the week', () => {
  const { day, ceiling, nextDayAt } = budget(week, at('2026-11-05T19:00:00.000Z'))

  expect(day).toBe(1)
  expect(ceiling).toBe(14.3)
  expect(nextDayAt).toBe(at('2026-11-06T10:00:00.000Z'))
})

test('unused days roll over: day 4 allows four sevenths', () => {
  const { day, ceiling } = budget(week, at('2026-11-08T12:00:00.000Z'))

  expect(day).toBe(4)
  expect(ceiling).toBe(57.1)
})

test('the last day allows all of it, and the day never leaves 1 to 7', () => {
  expect(budget(week, at('2026-11-12T09:59:00.000Z')).ceiling).toBe(100)
  expect(budget(week, at('2026-11-13T00:00:00.000Z')).day).toBe(7)
  expect(budget(week, at('2026-11-01T00:00:00.000Z')).day).toBe(1)
})

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime()

test('the reset moves to the chosen weekday, keeping its time of day', () => {
  // 2026-11-12 is a Thursday.
  const real = { percentUsed: 14, resetsAt: new Date(local(2026, 11, 12, 7)).toISOString() }
  const moved = new Date(onResetDay(real, 'Monday', local(2026, 11, 10, 12)).resetsAt)

  expect(moved.getDay()).toBe(1)
  expect(moved.getHours()).toBe(7)
  expect(moved.getTime()).toBe(local(2026, 11, 16, 7))
})

test('the moved reset is always the next one, at most a week ahead', () => {
  const real = { percentUsed: 14, resetsAt: new Date(local(2026, 11, 12, 7)).toISOString() }

  expect(Date.parse(onResetDay(real, 'Monday', local(2026, 11, 16, 8)).resetsAt)).toBe(local(2026, 11, 23, 7))
  expect(Date.parse(onResetDay(real, 'Thursday', local(2026, 11, 10)).resetsAt)).toBe(local(2026, 11, 12, 7))
  expect(Date.parse(onResetDay(real, 'Sunday', local(2026, 11, 10)).resetsAt)).toBe(local(2026, 11, 15, 7))
})

test('an unknown day leaves the real reset alone', () => {
  const real = { percentUsed: 14, resetsAt: '2026-11-12T10:00:00.000Z' }

  expect(onResetDay(real, 'Funday', local(2026, 11, 10)).resetsAt).toBe(real.resetsAt)
})

test('the setting defaults to Monday', () => {
  expect(DEFAULT_RESET_DAY).toBe('Monday')
})

const NOW = Date.parse('2026-11-08T12:00:00.000Z')

const engine = (on: Parameters<Parameters<typeof test>[1]>[1], usage: () => unknown, saved: () => unknown = () => undefined) => {
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('clock.now', () => ({ value: NOW }))
  on('session.usage', () => ({ value: usage() }))
  on('store.get', () => ({ value: saved() }))
  on('store.set', () => ({ value: undefined }))
}

test('/limite answers with the saved week when reading the usage fails', async ($, on) => {
  engine(
    on,
    () => {
      throw new Error('usage unavailable')
    },
    () => week,
  )
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const { text } = await $.command.run({ command: 'limite' })

  expect(text).toContain('da semana usados')
})

test('/limite still answers when the usage and the store both fail', async ($, on) => {
  engine(
    on,
    () => {
      throw new Error('usage unavailable')
    },
    () => {
      throw new Error('store busy')
    },
  )
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const { text } = await $.command.run({ command: 'limite' })

  expect(text).toContain('Ainda sem dados de uso')
})
