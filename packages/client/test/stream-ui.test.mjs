import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { createServer as createVite } from 'vite'

const client = fileURLToPath(new URL('../', import.meta.url))
const tmp = fileURLToPath(new URL('../../../tmp/', import.meta.url))
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAWJVMogAAAAASUVORK5CYII=', 'base64')

function chromePath() {
  const { CHROME_PATH, ProgramFiles, 'ProgramFiles(x86)': programFilesX86 } = process.env
  const candidates = [
    ProgramFiles && join(ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
    programFilesX86 && join(programFilesX86, 'Microsoft/Edge/Application/msedge.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]
  return CHROME_PATH || candidates.find((candidate) => candidate && existsSync(candidate))
}

function devtools(child) {
  let id = 0
  let partial = ''
  const pending = new Map()
  child.stdio[4].setEncoding('utf8').on('data', (text) => {
    const packets = (partial + text).split('\0')
    partial = packets.pop()
    for (const packet of packets) {
      const { id, result, error } = JSON.parse(packet)
      const request = pending.get(id)
      if (!request) continue
      pending.delete(id)
      if (error) request.reject(new Error(error.message))
      else request.resolve(result)
    }
  })
  const fail = (error) => {
    for (const request of pending.values()) request.reject(error)
    pending.clear()
  }
  child.on('error', fail)
  child.on('exit', (code) => fail(new Error(`Chrome завершился (${code})`)))
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject })
    child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`, (error) => {
      if (error) reject(error)
    })
  })
}

test('Оператор запускает и останавливает эфир через Vite proxy', { timeout: 45_000 }, async (t) => {
  const executable = chromePath()
  assert.ok(executable, 'Задайте CHROME_PATH до установленного Chromium/Chrome')
  await mkdir(tmp, { recursive: true })
  const profile = await mkdtemp(join(tmp, 'stream-ui-chrome-'))
  t.after(() => rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }))

  let phase = 'idle'
  let coverUploaded = false
  let coverReads = 0
  let connection
  let start
  let stop
  let starts = 0
  let prepared = null
  let oauthOpened = false
  let imported = false
  let youtubeSaved = {}
  let youtubeValues = {}
  let origin
  const api = createServer(async (req, res) => {
    const buffers = []
    for await (const chunk of req) buffers.push(chunk)
    const body = Buffer.concat(buffers)
    const reply = (data, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    switch (`${req.method} ${req.url}`) {
      case 'GET /api/streaming/status':
        return reply({
          phase,
          prepared,
          obs: { horizontal: phase === 'live', vertical: false },
          readiness: {
            youtube: {
              exists: imported || Boolean(connection) || Boolean(youtubeSaved.key),
              needsCreate: !(imported || Boolean(connection) || Boolean(youtubeSaved.key)),
              canCreate: oauthOpened,
              canStart: Boolean(prepared?.youtubeStudio) && (imported || Boolean(connection) || Boolean(youtubeSaved.key)),
              message: prepared?.youtubeStudio && (imported || connection || youtubeSaved.key)
                ? 'На YouTube уже есть подготовленный эфир'
                : imported || connection || youtubeSaved.key
                  ? 'Сначала откройте эфир в YouTube Studio и включите вертикальный Encoder Dual Stream'
                  : 'Вход не выполнен',
              url: imported || connection || youtubeSaved.key
                ? 'https://studio.youtube.com/video/exampleYT11/livestreaming'
                : undefined,
            },
            twitch: { exists: false, needsCreate: false, canCreate: false, canStart: false, message: 'Вход не выполнен' },
            vk: { exists: false, needsCreate: false, canCreate: false, canStart: false, message: 'Вход не выполнен' },
          },
          destinations: phase === 'live' ? {
            youtube: { state: 'live', url: 'https://studio.youtube.com/' },
            twitch: { state: 'sending' },
            vk: { state: 'error', message: 'Не удалось подключиться', url: 'javascript:alert(1)' },
          } : {},
        })
      case 'GET /api/streaming/chat':
        return reply({ messages: phase === 'live' ? [{
          id: 'm1', platform: 'youtube', author: 'Зритель', text: 'Привет из чата!', timestamp: '2026-01-01T10:00:00Z',
        }] : [] })
      case 'GET /api/streaming/connections':
        return reply({
          destinations: {
            youtube: { configured: Boolean(connection) || imported, authorized: oauthOpened, imported, saved: youtubeSaved },
            twitch: { configured: false, authorized: false, imported: false },
            vk: { configured: false, authorized: false, imported: false },
          },
          oauth: { youtube: true, twitch: true, vk: true },
        })
      case 'GET /api/streaming/connections/youtube':
        return reply(youtubeValues)
      case 'GET /api/streaming/oauth/youtube':
        oauthOpened = true
        return res.writeHead(302, { Location: `${origin}/stream?oauth=youtube&ingest=error` }).end()
      case 'POST /api/streaming/connections/youtube/sync':
        imported = true
        youtubeSaved = { url: true, key: true, verticalUrl: true, verticalKey: true, videoId: true }
        youtubeValues = {
          url: 'rtmps://youtube.test/live2',
          key: 'imported-horizontal',
          verticalUrl: 'rtmps://youtube.test/live2',
          verticalKey: 'imported-vertical',
          videoId: 'exampleYT11',
        }
        return reply({ ok: true })
      case 'POST /api/streaming/connections/youtube/broadcasts/end':
        return reply({ completed: 0, deleted: 2, remaining: 0 })
      case 'POST /api/streaming/connections':
        connection = JSON.parse(body)
        if (connection.key || connection.url) imported = false
        youtubeSaved = {
          ...youtubeSaved,
          ...(connection.url ? { url: true } : {}),
          ...(connection.key ? { key: true } : {}),
          ...(connection.verticalUrl ? { verticalUrl: true } : {}),
          ...(connection.verticalKey ? { verticalKey: true } : {}),
          ...(connection.videoId ? { videoId: true } : {}),
        }
        youtubeValues = { ...youtubeValues, ...connection }
        delete youtubeValues.platform
        return reply({ ok: true })
      case 'POST /api/streaming/cover':
        coverUploaded = /multipart\/form-data; boundary=/.test(req.headers['content-type'])
          && body.includes('name="file"; filename="cover.png"') && body.includes(png)
        return reply({ id: 'test-cover' })
      case 'GET /api/streaming/cover/test-cover':
        coverReads += 1
        return res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }).end(png)
      case 'POST /api/streaming/prepare': {
        const payload = JSON.parse(body)
        prepared = {
          ready: false,
          title: payload.title,
          description: payload.description,
          tags: payload.tags,
          category: payload.category,
          coverId: payload.coverId ?? '',
          destinations: payload.destinations,
          youtubeStudio: false,
          platforms: {
            youtube: { state: 'manual', message: 'Нужно ручное действие' },
          },
        }
        return reply({ phase: 'idle', prepared })
      }
      case 'POST /api/streaming/prepare/youtube-vertical':
      case 'POST /api/streaming/prepare/youtube-vertical/manual':
        prepared = { ...prepared, ready: true, youtubeStudio: true, platforms: {
          ...prepared.platforms,
          youtube: { state: 'ready', message: 'Эфир создан' },
        } }
        return reply({ phase: 'idle', prepared })
      case 'POST /api/streaming/start':
        if (++starts === 1) return reply({ message: ['OBS недоступен', 'Попробуйте ещё раз'] }, 409)
        start = JSON.parse(body)
        phase = 'starting'
        return reply({ ok: true })
      case 'POST /api/streaming/stop':
        stop = JSON.parse(body)
        phase = 'stopping'
        return reply({ ok: true })
      default:
        return reply({}, 404)
    }
  })
  await once(api.listen(0, '127.0.0.1'), 'listening')
  t.after(() => new Promise((resolve) => api.close(resolve)))
  const vite = await createVite({
    root: client,
    logLevel: 'error',
    server: { port: 15173, strictPort: false, proxy: { '/api/streaming': `http://127.0.0.1:${api.address().port}` } },
  })
  t.after(() => vite.close())
  await vite.listen()
  origin = `http://localhost:${vite.httpServer.address().port}`

  const chrome = spawn(executable, [
    '--headless', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--remote-debugging-pipe',
    `--user-data-dir=${profile}`, ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []),
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const exited = once(chrome, 'exit').catch(() => undefined)
  const send = devtools(chrome)
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
    const evaluate = async (expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, userGesture: true }, sessionId)
      if (exceptionDetails) throw new Error(result.description || exceptionDetails.text)
      return result.value
    }
    const waitFor = async (expression) => {
      for (let attempt = 0; attempt < 75; attempt++) {
        if (await evaluate(expression)) return
        await delay(100)
      }
      assert.fail(`Не дождались в браузере: ${expression}\n${await evaluate('document.body?.innerText')}`)
    }
    const text = (value) => `document.body?.innerText.includes(${JSON.stringify(value)})`
    const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
    const fill = (selector, value, element = 'HTMLInputElement') => evaluate(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)})
      Object.getOwnPropertyDescriptor(${element}.prototype, 'value').set.call(input, ${JSON.stringify(value)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)

    await send('Page.navigate', { url: origin }, sessionId)
    await waitFor('Boolean(document.querySelector(\'nav a[href="/stream"]\'))')
    await click('nav a[href="/stream"]')
    await waitFor(text('Не в эфире'))
    assert.equal(await evaluate('location.pathname'), '/stream')
    await fill('.stream-settings input[required]', 'Тестовый эфир')
    await fill('.stream-settings textarea', 'Описание эфира', 'HTMLTextAreaElement')
    await fill('.stream-settings .stream-form-grid label:nth-child(1) input', 'игры, общение, игры')
    await fill('.stream-settings .stream-form-grid label:nth-child(2) input', 'Игры')
    await waitFor(`document.querySelector('.stream-platform-row[data-platform="youtube"] .stream-create')?.disabled === true`)
    await waitFor(`document.querySelector('.stream-platform-row[data-platform="twitch"] .stream-create')?.disabled === true`)
    await waitFor(`document.querySelector('.stream-platform-row[data-platform="vk"] .stream-create')?.disabled === true`)
    assert.equal(await evaluate('document.querySelectorAll(".stream-settings input[type=checkbox]").length'), 0)

    await evaluate(`(() => {
      const input = document.querySelector('input[type=file]')
      const transfer = new DataTransfer()
      transfer.items.add(new File([Uint8Array.from(atob('${png.toString('base64')}'), (c) => c.charCodeAt(0))],
        'cover.png', { type: 'image/png' }))
      input.files = transfer.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await waitFor('document.querySelector(".stream-cover-preview img")?.naturalWidth > 0')
    assert.ok(coverUploaded)

    await click('.stream-connection summary')
    const oauth = '.stream-connection:first-of-type .stream-oauth'
    await waitFor(`document.querySelector('${oauth}')?.getAttribute('href') === '/api/streaming/oauth/youtube'`)
    await click(oauth)
    await waitFor(text('Вход через YouTube выполнен.'))
    await waitFor(text('Не удалось получить адрес и ключ YouTube'))
    assert.ok(oauthOpened)
    await waitFor(`document.querySelector('.stream-platform-row[data-platform="youtube"] .stream-create')?.disabled === false`)
    await click('.stream-connection summary')
    await evaluate('window.confirm = () => true')
    await evaluate(`[...document.querySelectorAll('.stream-connection button')].find((button) => button.textContent.includes('Завершить старые эфиры')).click()`)
    await waitFor(text('Завершено эфиров: 0. Удалено: 2.'))
    await click('.stream-connection button[type=button]')
    await waitFor(text('Основной и вертикальный ключи сохранены на сервере'))
    await waitFor(text('Ключ трансляции: сохранён на сервере'))
    await waitFor(text('Ключ (вертикальный эфир): сохранён на сервере'))
    await waitFor(text('ID видео: сохранён на сервере'))
    assert.ok(imported)
    assert.equal(await evaluate(`document.querySelector('input[name=key]')?.value ?? ''`), '')
    assert.ok(!String(await evaluate('document.body.innerText')).includes('imported-horizontal'))
    await click('.stream-manual summary')
    await waitFor(`document.querySelector('input[name=url]')?.value === 'rtmps://youtube.test/live2'`)
    assert.equal(await evaluate(`document.querySelector('input[name=key]').value`), 'imported-horizontal')
    assert.equal(await evaluate(`document.querySelector('input[name=verticalUrl]').value`), 'rtmps://youtube.test/live2')
    assert.equal(await evaluate(`document.querySelector('input[name=verticalKey]').value`), 'imported-vertical')
    assert.equal(await evaluate(`document.querySelector('input[name=videoId]').value`), 'exampleYT11')
    await fill('.stream-connection input[name=url]', 'rtmp://example.test/live')
    await fill('.stream-connection input[name=key]', 'test-secret')
    await fill('.stream-connection input[name=verticalKey]', 'vertical-secret')
    await click('.stream-connection button[type=submit]')
    await waitFor(text('Ручные значения сохранены на сервере'))
    assert.deepEqual(connection, {
      platform: 'youtube', url: 'rtmp://example.test/live', key: 'test-secret', verticalKey: 'vertical-secret',
    })
    await waitFor(`document.querySelector('input[name=key]')?.value === 'test-secret'`)
    assert.equal(await evaluate(`document.querySelector('input[name=url]').value`), 'rtmp://example.test/live')
    assert.ok(!String(await evaluate('JSON.stringify(localStorage)')).includes('secret'))

    const coverReadsBeforeReload = coverReads
    await evaluate('window.beforeTestReload = true')
    await send('Page.reload', { ignoreCache: true }, sessionId)
    await waitFor('!window.beforeTestReload && document.querySelector(".stream-cover-preview img")?.naturalWidth > 0')
    assert.ok(coverReads > coverReadsBeforeReload)
    assert.equal(await evaluate('document.querySelector(".stream-settings input[required]").value'), 'Тестовый эфир')
    const createButton = '.stream-platform-row[data-platform="youtube"] .stream-create'
    const startButton = '.stream-platform-row[data-platform="youtube"] .stream-start'
    await waitFor(`document.querySelector('${createButton}')?.disabled === false`)
    await waitFor(`document.querySelector('${startButton}')?.disabled === true`)
    await waitFor(text('Сначала откройте эфир в YouTube Studio и включите вертикальный Encoder Dual Stream'))
    assert.equal(await evaluate(`document.querySelector('.stream-platform-row[data-platform="youtube"] .stream-warning')?.textContent.includes('Encoder')`), true)
    assert.equal(await evaluate(`document.querySelector('.stream-platform-row[data-platform="youtube"] a.stream-warning')?.href`), 'https://studio.youtube.com/video/exampleYT11/livestreaming')
    assert.equal(await evaluate(`[...document.querySelectorAll('.stream-settings button')].some((button) => /Настроить Dual Stream|Войти в YouTube Studio/.test(button.textContent))`), false)
    await click(createButton)
    await waitFor(text('Dual Stream уже включён вручную'))
    await waitFor(`document.querySelector('.stream-platform-row[data-platform="youtube"] a.stream-warning')?.href === 'https://studio.youtube.com/video/exampleYT11/livestreaming'`)
    await waitFor(`document.querySelector('${startButton}')?.disabled === true`)
    await evaluate(`[...document.querySelectorAll('.stream-actions button')].find((button) => button.textContent.includes('Dual Stream уже включён вручную')).click()`)
    await waitFor(`document.querySelector('${startButton}')?.disabled === false`)
    await waitFor(text('На YouTube уже есть подготовленный эфир'))
    await click(startButton)
    await waitFor(text('OBS недоступен; Попробуйте ещё раз'))
    await waitFor(`document.querySelector('${startButton}')?.disabled === false`)
    await click(startButton)
    await waitFor(`document.querySelector('.stream-phase')?.innerText === 'Запуск…'`)
    assert.deepEqual(start, {
      title: 'Тестовый эфир', description: 'Описание эфира', tags: ['игры', 'общение'], category: 'Игры',
      coverId: 'test-cover', destinations: ['youtube'], platform: 'youtube',
    })
    phase = 'live'
    await waitFor(text('Не удалось подключиться'))
    assert.equal(await evaluate('document.querySelectorAll(".stream-status-panel .stream-destination-list a").length'), 1)
    assert.ok(await evaluate(text('Медиапоток активен')))
    assert.ok(await evaluate(text('Не удалось подключиться')))
    await waitFor(text('Привет из чата!'))
    assert.equal(await evaluate('document.querySelector("[aria-labelledby=stream-chat] input, [aria-labelledby=stream-chat] textarea")'), null)

    await evaluate(`[...document.querySelectorAll('.stream-actions button')].find((button) => button.textContent.includes('Остановить эфир')).click()`)
    await waitFor(`document.querySelector('.stream-phase')?.innerText === 'Остановка…'`)
    assert.deepEqual(stop, {})
    phase = 'idle'
    await waitFor(`document.querySelector('.stream-phase')?.innerText === 'Не в эфире'`)
    await send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId)
    assert.ok(await evaluate('innerWidth === 360 && document.documentElement.scrollWidth === document.documentElement.clientWidth'))
  } finally {
    await Promise.race([send('Browser.close').catch(() => {}), delay(1000)])
    if (chrome.exitCode === null) chrome.kill()
    await exited
  }
})
