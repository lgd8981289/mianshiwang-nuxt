import test from 'node:test'
import assert from 'node:assert/strict'
import { createWechatLoginSession } from '../app/utils/wechat-login.js'

const tick = () => new Promise(resolve => setImmediate(resolve))
const deferred = () => {
	let resolve, reject
	const promise = new Promise((yes, no) => { resolve = yes; reject = no })
	return { promise, resolve, reject }
}

function fixture(t, overrides = {}) {
	t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 100_000 })
	const states = [], successes = [], checked = []
	const session = createWechatLoginSession({
		mode: 'code',
		createTicket: async () => ({ loginCode: '1234', qrCodeUrl: '/oa.png', expireTime: Date.now() + 5000 }),
		checkTicket: async id => { checked.push(id); return {} },
		onChange: state => states.push(state),
		onSuccess: response => successes.push(response),
		...overrides
	})
	t.after(() => session.dispose())
	return { session, states, successes, checked, state: () => states.at(-1) }
}

test('公众号口令用于轮询，成功后停止并仅登录一次', async t => {
	const response = { user: { _id: 'resume-user' }, token: 'new-session' }
	const ids = []
	const f = fixture(t, { checkTicket: async id => { ids.push(id); return response } })
	await f.session.refresh()
	assert.equal(f.state().loginCode, '1234')
	assert.equal(f.state().remainingSeconds, 5)
	t.mock.timers.tick(2000)
	await tick()
	await f.session.check()
	t.mock.timers.tick(10_000)
	assert.deepEqual(ids, ['1234'])
	assert.deepEqual(f.successes, [response])
	assert.equal(f.state().status, 'success')
})

test('兼容服务号扫码模式，使用二维码 ID 而非口令', async t => {
	const f = fixture(t, {
		mode: 'qrcode',
		createTicket: async () => ({ qrCodeId: 'qr-id', qrCodeUrl: '/scan.png', expireTime: Date.now() + 3000 })
	})
	await f.session.refresh()
	await f.session.check()
	assert.equal(f.state().loginCode, '')
	assert.equal(f.state().qrCodeUrl, '/scan.png')
	assert.deepEqual(f.checked, ['qr-id'])
})

test('按服务端时间过期，清除口令并停止轮询', async t => {
	const f = fixture(t)
	await f.session.refresh()
	t.mock.timers.tick(5000)
	await tick()
	assert.equal(f.state().status, 'expired')
	assert.equal(f.state().loginCode, '')
	assert.equal(f.state().remainingSeconds, 0)
	const calls = f.checked.length
	t.mock.timers.tick(20_000)
	await f.session.check()
	assert.equal(f.checked.length, calls)
	assert.equal(f.successes.length, 0)
})

test('刷新时忽略旧口令的延迟登录响应', async t => {
	const oldCheck = deferred()
	let generated = 0
	const f = fixture(t, {
		createTicket: async () => ({ loginCode: String(++generated), qrCodeUrl: '/oa.png', expireTime: Date.now() + 5000 }),
		checkTicket: async () => oldCheck.promise
	})
	await f.session.refresh()
	const checking = f.session.check()
	await f.session.refresh()
	oldCheck.resolve({ user: { _id: 'old-user' }, token: 'stale' })
	await checking
	assert.equal(f.state().loginCode, '2')
	assert.equal(f.state().status, 'waiting')
	assert.equal(f.successes.length, 0)
})

test('两次刷新乱序返回，只显示最后一次生成的口令', async t => {
	const first = deferred(), second = deferred()
	let calls = 0
	const f = fixture(t, { createTicket: () => ++calls === 1 ? first.promise : second.promise })
	const a = f.session.refresh(), b = f.session.refresh()
	second.resolve({ loginCode: '2222', qrCodeUrl: '/new.png' })
	await b
	first.resolve({ loginCode: '1111', qrCodeUrl: '/old.png' })
	await a
	assert.equal(f.state().loginCode, '2222')
	assert.equal(f.state().qrCodeUrl, '/new.png')
})

test('焦点事件与轮询重叠，不并发消费同一登录凭证', async t => {
	const pending = deferred()
	let calls = 0
	const f = fixture(t, { checkTicket: () => { calls++; return pending.promise } })
	await f.session.refresh()
	const checking = f.session.check()
	await f.session.check()
	t.mock.timers.tick(2000)
	assert.equal(calls, 1)
	pending.resolve({ user: { _id: 'user' }, token: 'session' })
	await checking
	assert.equal(f.successes.length, 1)
})

test('卸载后忽略延迟成功响应，不恢复会话', async t => {
	const pending = deferred()
	const f = fixture(t, { checkTicket: () => pending.promise })
	await f.session.refresh()
	const checking = f.session.check()
	f.session.dispose()
	pending.resolve({ user: { _id: 'user' }, token: 'session' })
	await checking
	t.mock.timers.tick(10_000)
	assert.equal(f.successes.length, 0)
})

test('卸载后忽略延迟生成结果，不重启定时器', async t => {
	const pending = deferred()
	const f = fixture(t, { createTicket: () => pending.promise })
	const generating = f.session.refresh()
	f.session.dispose()
	pending.resolve({ loginCode: '1234', qrCodeUrl: '/oa.png' })
	await generating
	t.mock.timers.tick(10_000)
	assert.equal(f.state().status, 'loading')
	assert.deepEqual(f.checked, [])
})

test('凭证生成失败可重试，已到期凭证不能继续登录', async t => {
	let attempts = 0
	const f = fixture(t, {
		createTicket: async () => {
			if (++attempts === 1) throw new Error('network')
			return { loginCode: '1234', qrCodeUrl: '/oa.png', expireTime: Date.now() - 1000 }
		}
	})
	await f.session.refresh()
	assert.equal(f.state().status, 'error')
	await f.session.refresh()
	assert.equal(f.state().status, 'expired')
	assert.deepEqual(f.checked, [])
})

test('等待状态或网络失败后继续轮询，成功后停止', async t => {
	let attempts = 0
	const f = fixture(t, { checkTicket: async () => {
		if (++attempts === 1) throw new Error('等待扫码 202')
		return { user: { _id: 'user' }, token: 'session' }
	} })
	await f.session.refresh()
	await f.session.check()
	assert.equal(f.state().status, 'waiting')
	t.mock.timers.tick(2000)
	await tick()
	assert.equal(f.state().status, 'success')
	assert.equal(f.successes.length, 1)
})

test('未同意协议不轮询，同意后可继续', async t => {
	let agreed = false
	const f = fixture(t, { canPoll: () => agreed })
	await f.session.refresh()
	t.mock.timers.tick(2000)
	await tick()
	assert.deepEqual(f.checked, [])
	agreed = true
	await f.session.check()
	assert.deepEqual(f.checked, ['1234'])
})
