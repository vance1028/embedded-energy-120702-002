// bench/board.mjs 的换行 JSON TCP 客户端，以及台架子进程托管。
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const BENCH_SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '../bench/board.mjs')

export class BoardError extends Error {
  constructor(message, reply = null) {
    super(message)
    this.name = 'BoardError'
    this.reply = reply
  }
}

export class BoardClient {
  constructor(socket) {
    this.socket = socket
    this.nextId = 0
    this.pending = new Map()
    this.boot = 1
    this.tick = 0
    const rl = createInterface({ input: socket, crlfDelay: Infinity })
    rl.on('line', line => {
      let reply
      try { reply = JSON.parse(line) } catch { return }
      if (Number.isInteger(reply.boot)) this.boot = reply.boot
      if (Number.isInteger(reply.tick)) this.tick = reply.tick
      const waiter = this.pending.get(reply.id)
      if (!waiter) return
      this.pending.delete(reply.id)
      if (reply.ok) waiter.resolve(reply)
      else waiter.reject(new BoardError(reply.error ?? 'board-error', reply))
    })
    socket.on('error', error => {
      for (const waiter of this.pending.values()) waiter.reject(error)
      this.pending.clear()
    })
  }

  static async connect(port, { timeoutMs = 5000 } = {}) {
    const socket = connect(port, '127.0.0.1')
    await once(socket, 'connect', { signal: AbortSignal.timeout(timeoutMs) })
    return new BoardClient(socket)
  }

  request(op, fields = {}) {
    const id = ++this.nextId
    const payload = JSON.stringify({ id, op, ...fields }) + '\n'
    return new Promise((resolvePromise, reject) => {
      this.pending.set(id, { resolve: resolvePromise, reject })
      this.socket.write(payload, error => {
        if (error) {
          this.pending.delete(id)
          reject(error)
        }
      })
    })
  }

  inspect() { return this.request('inspect') }
  advance(delta) { return this.request('advance', { delta }) }
  regRead(name) { return this.request('reg-read', { name }) }
  regWrite(name, value) { return this.request('reg-write', { name, value }) }
  inject(name, value) { return this.request('inject', { name, value }) }
  read(area, offset, count) { return this.request('read', { area, offset, count }) }
  write(area, offset, bytes, cutAfter = undefined) {
    const fields = { area, offset, bytes }
    if (cutAfter !== undefined) fields.cutAfter = cutAfter
    return this.request('write', fields)
  }
  erase(offset) { return this.request('erase', { offset }) }
  powerOff() { return this.request('power-off') }
  powerOn() { return this.request('power-on') }

  async readFlash(offset = 0, count = 64) {
    const reply = await this.read('flash', offset, count)
    return Buffer.from(reply.bytes)
  }

  close() {
    this.pending.clear()
    this.socket.destroy()
  }
}

// 启动一个独立台架进程。dataDir 传绝对路径；端口 0 由系统分配并从首行读取。
export async function startBoard({ dataDir, port = 0, timeoutMs = 8000, label = 'board' } = {}) {
  const stderrChunks = []
  const child = spawn(process.execPath, [BENCH_SCRIPT, String(port), dataDir], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stderr.on('data', chunk => {
    stderrChunks.push(chunk.toString())
  })
  const stdout = createInterface({ input: child.stdout })
  let portLine = null
  const portPromise = new Promise((resolvePromise, reject) => {
    const timer = setTimeout(() => reject(new Error(`台架 ${label} 启动超时`)), timeoutMs)
    stdout.on('line', line => {
      try {
        const message = JSON.parse(line)
        if (Number.isInteger(message.port)) {
          clearTimeout(timer)
          portLine = message
          resolvePromise(message.port)
        }
      } catch { /* 忽略非 JSON 行 */ }
    })
    child.on('exit', code => {
      clearTimeout(timer)
      if (!portLine) reject(new Error(`台架 ${label} 提前退出 code=${code} stderr=${stderrChunks.join('')}`))
    })
  })
  const actualPort = await portPromise
  const client = await BoardClient.connect(actualPort, { timeoutMs })
  return {
    child,
    client,
    port: actualPort,
    label,
    async stop() {
      client.close()
      stdout.close()
      if (child.exitCode === null) {
        const exited = once(child, 'exit', { signal: AbortSignal.timeout(5000) }).catch(() => {})
        child.kill('SIGTERM')
        await exited
        if (child.exitCode === null) child.kill('SIGKILL')
      }
    },
  }
}
