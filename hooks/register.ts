import type { EngineInterface, Register, SessionRateLimit } from 'claude-code'

const DAY_MS = 86_400_000
const WEEK_MS = 7 * DAY_MS
const WEEK_KEY = 'week'
const BYPASS_KEY = 'bypassUntil'

export type Week = { percentUsed: number; resetsAt: string }

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const
export const DEFAULT_RESET_DAY = 'Monday'

/**
 * Moves the reset to the chosen weekday (local time), keeping the real reset's
 * time of day, and picks the next such moment after `now`.
 */
export const onResetDay = (week: Week, resetDay: string, now: number): Week => {
  const target = WEEKDAYS.indexOf(resetDay as (typeof WEEKDAYS)[number])
  const real = new Date(week.resetsAt)

  if (target < 0 || Number.isNaN(real.getTime())) {
    return week
  }

  const shifted = new Date(real)
  shifted.setDate(real.getDate() + ((target - real.getDay() + 7) % 7))

  while (shifted.getTime() - WEEK_MS > now) shifted.setDate(shifted.getDate() - 7)
  while (shifted.getTime() <= now) shifted.setDate(shifted.getDate() + 7)

  return { ...week, resetsAt: shifted.toISOString() }
}

/** Which day of the 7-day window it is, and how much of the week it may have used by its end. */
export const budget = (week: Week, now: number) => {
  const startedAt = Date.parse(week.resetsAt) - WEEK_MS
  const elapsedDays = Math.floor((now - startedAt) / DAY_MS)
  const day = Math.min(7, Math.max(1, elapsedDays + 1))

  return {
    day,
    ceiling: Math.round((day * 1000) / 7) / 10,
    nextDayAt: startedAt + day * DAY_MS,
  }
}

const toWeek = (limits: readonly SessionRateLimit[]): Week | null => {
  const week = limits.find(limit => limit.kind === 'seven_day')

  return week?.resetsAt
    ? { percentUsed: week.percentUsed, resetsAt: week.resetsAt }
    : null
}

/** The week as the plugin counts it: the real window, its reset moved to the chosen day. */
const currentWeek = async ($: EngineInterface, now: number, resetDay: string) => {
  const week = await realWeek($, now)

  return week ? onResetDay(week, resetDay, now) : null
}

/** Runs `work`, answering `fallback` when it fails, so one bad call never silences a hook. */
const attempt = async <T>(work: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await work()
  } catch {
    return fallback
  }
}

/**
 * The live window, else the last one this PC saw while it has not reset.
 * Reading the usage or the store can fail (several sessions open, the usage
 * not reachable for a moment): each step then falls back instead of throwing.
 */
const realWeek = async ($: EngineInterface, now: number) => {
  const live = await attempt(async () => toWeek((await $.session.usage()).rateLimits), null)

  if (live) {
    await attempt(() => $.store.set(WEEK_KEY, live), undefined)

    return live
  }

  const saved = await attempt(async () => (await $.store.get(WEEK_KEY)) as Week | undefined, undefined)

  return saved && Date.parse(saved.resetsAt) > now ? saved : null
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

const percent = (value: number) => `${value.toLocaleString('pt-BR')}%`

const time = (at: number) =>
  new Date(at).toLocaleString('pt-BR', {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })

const describe = (week: Week, now: number) => {
  const { day, ceiling, nextDayAt } = budget(week, now)

  return `${percent(week.percentUsed)} da semana usados, teto de ${percent(ceiling)} no dia ${day} de 7. O teto sobe em ${time(nextDayAt)}.`
}

export const register: Register = (on, options) => {
  const resetDay = String(options.resetDay ?? DEFAULT_RESET_DAY)

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'limite',
      description: 'Mostra o uso da semana e o teto de hoje',
    })
    await $.command.register({
      name: 'liberar-hoje',
      description: 'Desliga o bloqueio do limite diario ate o proximo dia da semana',
    })

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    const week = toWeek(e.rateLimits)

    if (week) {
      await attempt(() => $.store.set(WEEK_KEY, week), undefined)
    }

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    // The desktop app delivers what the person types as `sdk`. Scheduled tasks,
    // notifications and peer sessions finish their work unblocked.
    const isTyped = ['composer', 'bridge', 'sdk'].includes(e.origin.kind)

    if (e.isMeta || e.command || !isTyped) {
      return next(e)
    }

    const now = await $.clock.now()
    const week = await currentWeek($, now, resetDay)

    if (!week || week.percentUsed < budget(week, now).ceiling) {
      return next(e)
    }

    const bypassUntil = Number((await $.store.get(BYPASS_KEY)) ?? 0)

    if (now < bypassUntil) {
      return next(e)
    }

    return {
      drop: `Limite de hoje atingido: ${describe(week, now)} Para usar mesmo assim, rode /liberar-hoje.`,
    }
  })

  // A registered command has no answer of its own: a hook that throws would
  // leave it silent, so each one answers with the error instead.
  on('command.run', { command: 'limite' }, async $ => {
    try {
      const now = await $.clock.now()
      const week = await currentWeek($, now, resetDay)

      return {
        text: week
          ? describe(week, now)
          : 'Ainda sem dados de uso. Eles chegam depois da primeira resposta da sessao.',
      }
    } catch (error) {
      return { text: `Nao foi possivel ler o uso agora: ${errorText(error)}` }
    }
  })

  on('command.run', { command: 'liberar-hoje' }, async $ => {
    try {
      const now = await $.clock.now()
      const week = await currentWeek($, now, resetDay)

      if (!week) {
        return { text: 'Ainda sem dados de uso, entao nada foi bloqueado.' }
      }

      const { nextDayAt } = budget(week, now)
      await $.store.set(BYPASS_KEY, nextDayAt)

      return { text: `Bloqueio desligado ate ${time(nextDayAt)}.` }
    } catch (error) {
      return { text: `Nao foi possivel liberar o dia: ${errorText(error)}` }
    }
  })
}
