import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import { questionIn } from './record'
import { settle, startSession } from './testkit'
import type { On, Record_ } from './testkit'

// Some chats the app gives no closing box (no mcp__ccd_turn__wrap_up). Then the
// app itself puts one up after the answer, when the answer ends on a question:
// its `answerBox` in its own file on the chat, bound by `afterUuid` to the
// answer it closes. Such a chat waited on the person and went green
// (30.11.2026).

const APP = '~/Claude-Data/claude_x/claude-code-sessions'
const tail = (path: string) => path.replace(/\\/g, '/').replace(/^.*\/Users\/test\//, '~/')
const dir = (name: string) => ({ name, kind: 'dir' as const, size: 0, mtimeMs: 0, isLink: false })

// The app's file on this chat, as the test changes it: each change is a new
// write of the file.
const appFile = () => {
  let text = '{"sessionId":"local_test","title":"x"}'
  let mtimeMs = 1

  return {
    set: (fields: Record_) => {
      text = JSON.stringify({ sessionId: 'local_test', title: 'x', ...fields })
      mtimeMs++
    },
    readFile: (path: string) => (tail(path) === `${APP}/acc/org/local_test.json` ? text : undefined),
    listDir: (raw: string) => {
      const path = tail(raw)
      if (path === '~/Claude-Data') return [dir('claude_x')]
      if (path === APP) return [dir('acc')]
      if (path === `${APP}/acc`) return [dir('org')]
      if (path === `${APP}/acc/org`) return [{ name: 'local_test.json', kind: 'file' as const, size: 100, mtimeMs, isLink: false }]

      return undefined
    },
  }
}

const session = async ($: Engine, on: On, answer: string, held: Record_ = { status: 'done', at: 1, seenAt: 1 }) => {
  const app = appFile()
  const { records, tick } = await startSession($, on, {
    held,
    answer,
    readFile: app.readFile,
    listDir: app.listDir,
    isClockHeld: true,
  })

  return { records, app, tick }
}

const start = async ($: Engine) => {
  await $.prompt.submit({ text: 'Разбери конференцию', wait: false, origin: { kind: 'composer' } as never })
  await $.turn.start({ text: 'Разбери конференцию', turnId: 't1' })
  await settle($)
}
const complete = async ($: Engine) => {
  await $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId: 't1' })
  await settle($)
}

const SUMMIT =
  'Привет! Разобрал конференцию.\n\n' +
  '1. Гарантия замены за сутки\n2. Отзывы на главной\n\n' +
  'Вписать приёмы в «Дела — Сайт», чтобы чат сайта учёл их до запуска? ' +
  'Варианты: да, все пять / только гарантию замены за сутки / нет.'
const SUMMIT_ASKS = 'Вписать приёмы в «Дела — Сайт», чтобы чат сайта учёл их до запуска?'

const BOX = {
  afterUuid: 'u2',
  recap: 'Конференция разобрана: пять приёмов для сайта.',
  ask: 'Вписать приёмы с конференции в «Дела — Сайт»?',
  actions: [{ label: 'Да, все пять' }, { label: 'Только замену' }, { label: 'Открыть PR', action: 'create_pr' }],
}
const BOX_ASKS = { question: BOX.ask, answers: ['Да, все пять', 'Только замену'] }

test('questionIn finds the question an answer ends on, as the app does', () => {
  expect(questionIn(SUMMIT)).toBe(SUMMIT_ASKS)
  expect(questionIn('Отчёт готов.')).toBeUndefined()
  expect(questionIn('')).toBeUndefined()
  // The last line that is not a list item, though the list comes after it.
  expect(questionIn('Какой вариант берём?\n1. Первый\n2. Второй')).toBe('Какой вариант берём?')
  // One of the last two lines.
  expect(questionIn('Вписать в дела?\nЕсли да, впишу сам.')).toBe('Вписать в дела?')
  // Further up is not the end.
  expect(questionIn('Что дальше?\n\nВсё готово.\nОтчёт лежит в папке.')).toBeUndefined()
  // A question mark inside a word or a link asks nothing.
  expect(questionIn('Ссылка: https://example.com/?q=1')).toBeUndefined()
  expect(questionIn('**Публикуем?**')).toBe('Публикуем?')
  expect(questionIn('- [Отправить письмо](mailto:x)?')).toBe('Отправить письмо?')
})

test('an answer that ends on a question, with no closing box, is orange', async ($, on) => {
  const { records } = await session($, on, SUMMIT)

  await start($)
  await complete($)

  expect(records.at(-1)).toMatchObject({ status: 'waiting', question: SUMMIT_ASKS })
})

test("the app's own box gives the question its words and buttons", async ($, on) => {
  const { records, app } = await session($, on, SUMMIT)
  app.set({ lastAssistantUuid: 'u1' })

  await start($)
  app.set({ lastAssistantUuid: 'u2', answerBox: BOX })
  await complete($)

  expect(records.at(-1)).toMatchObject({ status: 'waiting', summary: BOX.recap, ...BOX_ASKS })
})

test("the app's box coming seconds after the turn's end is taken then", async ($, on) => {
  const { records, app, tick } = await session($, on, SUMMIT)
  app.set({ lastAssistantUuid: 'u1' })

  await start($)
  await complete($)
  expect(records.at(-1)?.answers).toEqual([])
  app.set({ lastAssistantUuid: 'u2', answerBox: BOX })
  tick()
  await settle($)

  expect(records.at(-1)).toMatchObject({ status: 'waiting', ...BOX_ASKS })
})

test("the app's box with nothing to ask says the chat is done", async ($, on) => {
  const { records, app } = await session($, on, 'Готово? Да, всё сделано.')
  app.set({ lastAssistantUuid: 'u1' })

  await start($)
  app.set({ lastAssistantUuid: 'u2', answerBox: { afterUuid: 'u2', recap: 'Всё сделано.' } })
  await complete($)

  expect(records.at(-1)).toMatchObject({ status: 'done', summary: 'Всё сделано.' })
  expect(records.at(-1)?.question).toBeUndefined()
})

test('the box left from the turn before is not this turn’s', async ($, on) => {
  const { records, app } = await session($, on, 'Отчёт готов.')
  app.set({ lastAssistantUuid: 'u1', answerBox: { ...BOX, afterUuid: 'u1', ask: 'Старый вопрос?' } })

  await start($)
  await complete($)

  expect(records.at(-1)).toMatchObject({ status: 'done' })
  expect(records.at(-1)?.question).toBeUndefined()
})

test('a box the app made for another answer is not taken', async ($, on) => {
  const { records, app } = await session($, on, 'Отчёт готов.')
  app.set({ lastAssistantUuid: 'u1' })

  await start($)
  app.set({ lastAssistantUuid: 'u3', answerBox: BOX })
  await complete($)

  expect(records.at(-1)).toMatchObject({ status: 'done' })
})

test('a closing box of its own decides, whatever the answer ends on', async ($, on) => {
  const { records, app } = await session($, on, SUMMIT)
  app.set({ lastAssistantUuid: 'u1' })

  await start($)
  await $.tool.call({ tool: 'mcp__ccd_turn__wrap_up', recap: 'Саммит разобран.' })
  app.set({ lastAssistantUuid: 'u2', answerBox: BOX })
  await complete($)

  expect(records.at(-1)).toMatchObject({ status: 'done', summary: 'Саммит разобран.' })
  expect(records.at(-1)?.question).toBeUndefined()
})

test('an answer with no question and no box ends green, as before', async ($, on) => {
  const { records } = await session($, on, 'Отчёт готов.')

  await start($)
  await complete($)

  expect(records.at(-1)).toMatchObject({ status: 'done' })
})

test('the person writing again before the box comes leaves the new turn blue', async ($, on) => {
  const { records, app } = await session($, on, SUMMIT)
  app.set({ lastAssistantUuid: 'u1' })

  await start($)
  await complete($)
  await $.prompt.submit({ text: 'Да', wait: false, origin: { kind: 'composer' } as never })
  await $.turn.start({ text: 'Да', turnId: 't2' })
  app.set({ lastAssistantUuid: 'u2', answerBox: BOX })
  await settle($)

  expect(records.at(-1)).toMatchObject({ status: 'working' })
})

// At load: a reload of the mod can come between the turn's end and its rename,
// or its box; an older version did not read the boxes at all (30.11.2026).
const HOUR = 60 * 60 * 1000
const loaded = async ($: Engine, on: On, held: Record_, title: string, box?: Record_) => {
  const app = appFile()
  if (box) app.set({ lastAssistantUuid: 'u2', answerBox: box })
  const run = await startSession($, on, { held, title, readFile: app.readFile, listDir: app.listDir })
  await settle($)

  return run
}

test('a chat that asks gets its orange mark back at load', async ($, on) => {
  const { titles } = await loaded($, on, { status: 'waiting', at: Date.now(), question: 'Публикуем?', answers: [] }, '🔵 Отчёт')

  expect(titles.at(-1)).toBe('🟠 Отчёт')
})

test('a chat just finished gets its green mark back at load', async ($, on) => {
  const { titles } = await loaded($, on, { status: 'done', at: Date.now(), unseen: true }, '🔵 Отчёт')

  expect(titles.at(-1)).toBe('🟢 Отчёт')
})

test("at load, the app's box the mod missed asks the person", async ($, on) => {
  const held = { status: 'done', at: Date.now() - HOUR, seenAt: Date.now() - HOUR }
  const { records, titles } = await loaded($, on, held, 'Отчёт', BOX)

  expect(records.at(-1)).toMatchObject({ status: 'waiting', summary: BOX.recap, ...BOX_ASKS })
  expect(titles.at(-1)).toBe('🟠 Отчёт')
})

test("at load, the app's box with nothing to ask changes nothing", async ($, on) => {
  const held = { status: 'done', at: Date.now() - HOUR, seenAt: Date.now() - HOUR, summary: 'Отчёт готов.' }
  const { records } = await loaded($, on, held, 'Отчёт', { afterUuid: 'u2', recap: 'Всё сделано.' })

  expect(records.every(one => one.status === 'done' && one.summary === 'Отчёт готов.')).toBe(true)
})

test("at load, the box of an answer more than a day old is left", async ($, on) => {
  const held = { status: 'done', at: Date.now() - 25 * HOUR, seenAt: Date.now() - 25 * HOUR }
  const { records } = await loaded($, on, held, 'Отчёт', BOX)

  expect(records.some(one => one.status === 'waiting')).toBe(false)
})
