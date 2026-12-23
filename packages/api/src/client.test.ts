import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApiClient } from './client'
import { ApiError } from './errors'

const jwt = (sub: string, session = 'one') => `e30.${btoa(JSON.stringify({ sub, session_uuid: session }))}.sig`
const response = (status: number, data: unknown = null) =>
  Response.json({ code: status, msg: status === 200 ? 'ok' : 'expired', data }, { status })
type TestPaths = {
  '/save': { put: { requestBody: { content: { 'application/json': Record<string, unknown> } }; responses: { 200: { content: { 'application/json': { saved: boolean } } } } } }
  '/read': { get: { responses: { 200: { content: { 'application/json': unknown } } } } }
}

afterEach(() => vi.unstubAllGlobals())

describe('refresh identity boundary (#324)', () => {
  function setup(nextUser: string) {
    let token: string | null = jwt('2048601263834267648')
    const sent: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
      sent.push(request.headers.get('Authorization') ?? '')
      return response(sent.length === 1 ? 401 : 200, { saved: true })
    }))
    const expired = vi.fn()
    const refresh = vi.fn(async () => ({ kind: 'ok' as const, token: jwt(nextUser, 'two') }))
    const client = createApiClient<TestPaths>({
      getBaseUrl: () => 'http://localhost', getLanguage: () => 'en-US',
      getToken: () => token, setToken: (value) => { token = value },
      clearToken: () => { token = null }, onSessionExpired: expired, refresh,
    })
    return { client, sent, expired, refresh, token: () => token, setToken: (value: string | null) => { token = value } }
  }

  it('never replays a write under a different account', async () => {
    const s = setup('2048601263834267649')
    await expect(s.client.PUT('/save', { body: { name: 'A data' } })).rejects.toBeInstanceOf(ApiError)
    expect(s.sent).toHaveLength(1)
    expect(s.token()).toBeNull()
    expect(s.expired).toHaveBeenCalledWith({ reason: 'replaced', message: null })
  })

  it('permits the same account to rotate sessions and replay once', async () => {
    const s = setup('2048601263834267648')
    await expect(s.client.PUT('/save', { body: {} })).resolves.toEqual({ saved: true })
    expect(s.sent).toHaveLength(2)
    expect(s.expired).not.toHaveBeenCalled()
  })

  it('retains the session on a transient refresh failure', async () => {
    const s = setup('2048601263834267648')
    const before = s.token()
    s.refresh.mockResolvedValueOnce({ kind: 'transient', error: new ApiError(503, 503, 'offline') } as never)
    await expect(s.client.GET('/read')).rejects.toMatchObject({ httpStatus: 503 })
    expect(s.token()).toBe(before)
    expect(s.sent).toHaveLength(1)
    expect(s.expired).not.toHaveBeenCalled()
  })

  it('does not install a stale refresh after local logout', async () => {
    const s = setup('2048601263834267648')
    s.refresh.mockImplementationOnce(async () => {
      s.setToken(null)
      return { kind: 'ok', token: jwt('2048601263834267648') }
    })
    await expect(s.client.PUT('/save', { body: {} })).rejects.toBeInstanceOf(ApiError)
    expect(s.token()).toBeNull()
    expect(s.sent).toHaveLength(1)
  })

  it('shares a refresh between concurrent 401 responses', async () => {
    const s = setup('2048601263834267648')
    const sends: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
      const auth = request.headers.get('Authorization') ?? ''
      sends.push(auth)
      return response(auth === `Bearer ${jwt('2048601263834267648')}` ? 401 : 200, {})
    }))
    // Recreate after changing fetch: openapi-fetch captures it at construction.
    const client = createApiClient<TestPaths>({
      getBaseUrl: () => 'http://localhost', getLanguage: () => 'en-US',
      getToken: s.token, setToken: s.setToken, clearToken: () => s.setToken(null),
      refresh: s.refresh, onSessionExpired: s.expired,
    })
    await Promise.all([client.GET('/read'), client.GET('/read')])
    expect(s.refresh).toHaveBeenCalledTimes(1)
    expect(sends).toHaveLength(4)
  })

  it('does not expire a newer explicit login while an old refresh completes', async () => {
    const s = setup('2048601263834267648')
    const newer = jwt('2048601263834267648', 'explicit-login')
    s.refresh.mockImplementationOnce(async () => {
      s.setToken(newer)
      return { kind: 'ok', token: jwt('2048601263834267648', 'stale-refresh') }
    })
    await expect(s.client.PUT('/save', { body: {} })).rejects.toBeInstanceOf(ApiError)
    expect(s.token()).toBe(newer)
    expect(s.expired).not.toHaveBeenCalled()
    expect(s.sent).toHaveLength(1)
  })
})

describe('sendUpload network failure reason (#381)', () => {
  /** 只造 `sendUpload` 用到的那几样；`send()` 之后触发 onerror */
  function stubXhr(responseText: string) {
    class FakeXhr {
      upload = {} as { onprogress?: unknown }
      withCredentials = false
      responseText = ''
      onerror: (() => void) | null = null
      open() {}
      setRequestHeader() {}
      abort() {}
      send() {
        // RN 的 XHR 在网络失败时把原生层的错误原文放进 responseText（浏览器上是空串）
        this.responseText = responseText
        queueMicrotask(() => this.onerror?.())
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr)
  }
  const client = () =>
    createApiClient<TestPaths>({
      getBaseUrl: () => 'http://10.0.2.2:8001', getLanguage: () => 'en-US',
      getToken: () => null, setToken: () => {}, clearToken: () => {},
    })

  it('carries the native error text RN puts in responseText', async () => {
    stubXhr('Unable to resolve host "10.0.2.2"')
    await expect(client().sendUpload('/up', new FormData())).rejects.toMatchObject({
      isNetwork: true,
      message: expect.stringContaining('Unable to resolve host'),
    })
  })

  it('falls back to a generic reason when there is none (browsers)', async () => {
    stubXhr('')
    await expect(client().sendUpload('/up', new FormData())).rejects.toMatchObject({ isNetwork: true, message: 'upload failed' })
  })
})

describe('没有 fetch / XHR 的运行时（小程序，#447）', () => {
  const TOKEN = jwt('2048601263834267648')
  function setup(over: Partial<Parameters<typeof createApiClient>[0]>) {
    // 全局的一律不许碰：碰了就说明有一条路没走注入
    const forbidden = vi.fn(() => { throw new Error('用了全局的 fetch / XHR') })
    vi.stubGlobal('fetch', forbidden)
    vi.stubGlobal('XMLHttpRequest', forbidden)
    let token: string | null = TOKEN
    const client = createApiClient<TestPaths>({
      getBaseUrl: () => 'http://api', getLanguage: () => 'zh-CN',
      getToken: () => token, setToken: (v) => { token = v }, clearToken: () => { token = null },
      ...over,
    })
    return { client, forbidden, token: () => token }
  }

  it('GET、sendRaw 和默认的刷新都走注入的 fetch / Request', async () => {
    const urls: string[] = []
    class MyRequest extends Request {}
    const fetch = vi.fn(async (input: Request | string) => {
      urls.push(typeof input === 'string' ? input : input.url)
      if (typeof input !== 'string') expect(input).toBeInstanceOf(MyRequest)
      if (urls.at(-1)!.endsWith('/auth/refresh')) return response(200, { access_token: jwt('2048601263834267648', 'two') })
      return response(urls.length === 1 ? 401 : 200, { v: 1 })
    })
    const s = setup({ fetch, Request: MyRequest })
    await expect(s.client.GET('/read')).resolves.toEqual({ v: 1 })
    await s.client.sendRaw('GET', '/raw', undefined, '*/*')
    expect(urls).toEqual(['http://api/read', 'http://api/api/v1/auth/refresh', 'http://api/read', 'http://api/raw'])
    expect(s.forbidden).not.toHaveBeenCalled()
  })

  it('上传走注入的 upload：带鉴权头，401 刷新后重放，信封判定照旧', async () => {
    const body = { filePath: 'wxfile://tmp/a.png', name: 'file' }
    const next = jwt('2048601263834267648', 'two')
    const upload = vi.fn()
      .mockResolvedValueOnce({ status: 401, statusText: '', text: '{"code":401,"msg":"expired","data":null}' })
      .mockResolvedValueOnce({ status: 200, statusText: '', text: '{"code":200,"msg":"ok","data":{"id":"1"}}' })
      .mockResolvedValueOnce({ status: 200, statusText: '', text: '{"code":400,"msg":"太大","data":null}' })
    const s = setup({ upload, refresh: async () => ({ kind: 'ok', token: next }) })
    await expect(s.client.sendUpload('/up', body)).resolves.toEqual({ id: '1' })
    expect(upload.mock.calls.map((c) => c[0].headers.Authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${next}`])
    expect(upload.mock.calls[1]![0]).toMatchObject({ url: 'http://api/up', method: 'POST', body })
    await expect(s.client.sendUpload('/up', body)).rejects.toMatchObject({ message: '太大' })
  })

  it('没注入 upload 却传了文件路径：当场报错，不发请求', async () => {
    const s = setup({})
    await expect(s.client.sendUpload('/up', { filePath: 'x', name: 'file' })).rejects.toThrow('没有注入 upload')
    expect(s.forbidden).not.toHaveBeenCalled()
  })
})
