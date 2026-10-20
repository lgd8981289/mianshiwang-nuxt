import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

// 所有 API 都在隔离浏览器中模拟，不生成真实口令或修改线上账号。
export default async function checkSharedLogin(browser, base = 'http://127.0.0.1:3108') {
	assert.ok(['localhost', '127.0.0.1'].includes(new URL(base).hostname))
	const output = '/tmp/wwmianshi-shared-login-checks'
	await mkdir(output, { recursive: true })
	const results = []
	const qrCodeUrl = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><rect width="200" height="200" fill="#ecfdf5"/><text x="60" y="100" fill="#065f46">TEST QR</text></svg>')
	const newUser = { _id: 'resume-user', username: '简历汪账号', subscribeOpenid: 'subscribe-user' }
	const oldUser = { isLogin: true, token: 'old-session', userInfo: { _id: 'old-user', oldProfileOnly: true }, resumes: [{ resumeId: 'old-resume', resumeName: '旧会话缓存' }] }

	async function fixture({ mobile = false, empty = false, failList = false, failTicket = false, expiry = 300_000 } = {}) {
		const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 } })
		const page = await context.newPage()
		const errors = [], requests = []
		const control = { confirmed: false, failList, failTicket, generated: 0, listCalls: 0 }
		page.on('pageerror', error => errors.push(error.message))
		await context.addCookies([{ name: 'user', value: encodeURIComponent(JSON.stringify(oldUser)), url: base }])
		await context.route('**/*', async route => {
			const request = route.request(), url = new URL(request.url())
			if (url.origin !== new URL(base).origin) return route.abort()
			if (!/^\/(prod|dev)-api\//.test(url.pathname)) return route.continue()
			requests.push({ path: url.pathname, method: request.method(), id: url.searchParams.get('id'), authorization: request.headers().authorization })
			if (url.pathname.endsWith('/wechat/qrcode')) throw new Error('默认模式不应请求旧服务号登录')
			if (url.pathname.endsWith('/wechat/login-code')) {
				if (control.failTicket) return route.fulfill({ json: { code: 500, message: '模拟口令生成失败' } })
				control.generated++
				return route.fulfill({ json: { code: 200, data: { loginCode: control.generated === 1 ? '1234' : '5678', qrCodeUrl, expireTime: Date.now() + expiry } } })
			}
			if (url.pathname.endsWith('/wechat/check-qr-status')) {
				return route.fulfill({ json: control.confirmed ? { code: 200, data: { user: newUser, token: 'resume-session' } } : { code: 202, message: '等待扫码' } })
			}
			if (url.pathname.endsWith('/resume/getInterviewResumeList')) {
				control.listCalls++
				assert.equal(request.headers().authorization, 'Bearer resume-session')
				if (control.failList) return route.fulfill({ json: { code: 500, message: '模拟简历加载失败' } })
				return route.fulfill({ json: { code: 200, data: empty ? [] : [
					{ resumeId: 'resume-from-jianliwang', resumeName: '简历汪原有简历', isJianLiWang: true, createTime: '2026-10-01' },
					{ resumeId: 'uploaded-resume', resumeName: '自行上传的简历', isJianLiWang: false, resumeUrl: '/test.pdf', createTime: '2026-10-02' }
				] } })
			}
			if (url.pathname.endsWith('/user/info')) return route.fulfill({ json: { code: 200, data: newUser } })
			return route.fulfill({ json: { code: 200, data: [] } })
		})
		return { context, page, errors, requests, control }
	}

	const f = await fixture()
	try {
		await f.page.goto(base + '/login?redirect=' + encodeURIComponent('/interview/start?source=login-check'))
		await f.page.getByLabel('登录口令').waitFor()
		assert.equal(await f.page.getByLabel('登录口令').innerText(), '1\n2\n3\n4')
		await f.page.getByRole('button', { name: '更换口令', exact: true }).click()
		await f.page.waitForFunction(() => document.querySelector('[aria-label="登录口令"]')?.textContent.replace(/\s/g, '') === '5678')
		await f.page.screenshot({ path: output + '/desktop-login.png', fullPage: true })
		f.control.confirmed = true
		await f.page.waitForURL(url => url.pathname === '/interview/start' && url.searchParams.get('source') === 'login-check')
		await f.page.getByText('简历汪原有简历', { exact: true }).waitFor()
		await f.page.getByText('自行上传的简历', { exact: true }).waitFor()
		assert.equal(await f.page.getByText('旧会话缓存', { exact: true }).count(), 0)
		const userCookie = (await f.context.cookies()).find(cookie => cookie.name === 'user')
		const user = JSON.parse(decodeURIComponent(userCookie.value))
		assert.equal(user.userInfo._id, newUser._id)
		assert.equal(user.userInfo.oldProfileOnly, undefined)
		assert.equal(user.token, 'resume-session')
		assert.equal(user.resumes.length, 2)
		await f.page.getByText('简历汪原有简历', { exact: true }).click()
		await f.page.screenshot({ path: output + '/resume-list.png', fullPage: true })
		assert.ok(f.requests.some(request => request.id === '5678'))
		assert.deepEqual(f.errors, [])
		results.push({ scenario: '口令刷新、登录回跳、新凭证读取两类简历、旧账号缓存清空', passed: true })
	} finally { await f.context.close() }

	const mobile = await fixture({ mobile: true })
	try {
		await mobile.context.clearCookies()
		await mobile.page.goto(base + '/interview/start')
		await mobile.page.waitForURL(url => url.pathname === '/login' && url.searchParams.get('redirect') === '/interview/start')
		await mobile.page.getByLabel('登录口令').waitFor()
		const codeBounds = await mobile.page.getByLabel('登录口令').boundingBox()
		assert.ok(codeBounds.x >= 0 && codeBounds.x + codeBounds.width <= 390)
		assert.ok(codeBounds.y < 844)
		await mobile.page.getByRole('checkbox', { name: '同意协议' }).scrollIntoViewIfNeeded()
		assert.equal(await mobile.page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false)
		await mobile.page.screenshot({ path: output + '/mobile-login.png', fullPage: true })
		assert.deepEqual(mobile.errors, [])
		results.push({ scenario: '未登录自动跳转；390px 手机首屏显示口令、协议可达、无水平溢出', passed: true })
	} finally { await mobile.context.close() }

	const failure = await fixture({ failList: true })
	try {
		failure.control.confirmed = true
		await failure.page.goto(base + '/login?redirect=/interview/start')
		await failure.page.waitForURL('**/interview/start')
		await failure.page.getByText('简历加载失败，请重试', { exact: true }).waitFor()
		assert.equal(await failure.page.getByText('暂无简历', { exact: true }).count(), 0)
		failure.control.failList = false
		await failure.page.getByRole('button', { name: '重新加载', exact: true }).click()
		await failure.page.getByText('简历汪原有简历', { exact: true }).waitFor()
		assert.deepEqual(failure.errors, [])
		results.push({ scenario: '简历失败显示错误，重试后恢复列表', passed: true })
	} finally { await failure.context.close() }

	const empty = await fixture({ empty: true })
	try {
		empty.control.confirmed = true
		await empty.page.goto(base + '/login?redirect=/interview/start')
		await empty.page.waitForURL('**/interview/start')
		await empty.page.getByText('暂无简历', { exact: true }).waitFor()
		await empty.page.getByRole('link', { name: '使用简历汪账号登录', exact: true }).click()
		await empty.page.waitForURL(url => url.pathname === '/login' && url.searchParams.get('redirect') === '/interview/start')
		assert.deepEqual(empty.errors, [])
		results.push({ scenario: '空列表提供同账号登录入口，保留回跳路径', passed: true })
	} finally { await empty.context.close() }

	const retry = await fixture({ failTicket: true })
	try {
		await retry.page.goto(base + '/login')
		await retry.page.getByText('登录凭证加载失败，请重试', { exact: true }).waitFor()
		retry.control.failTicket = false
		await retry.page.getByRole('button', { name: '重新获取', exact: true }).click()
		await retry.page.getByLabel('登录口令').waitFor()
		assert.deepEqual(retry.errors, [])
		results.push({ scenario: '口令生成失败可重新获取', passed: true })
	} finally { await retry.context.close() }

	const agreement = await fixture()
	try {
		await agreement.page.goto(base + '/login?redirect=/interview/start')
		await agreement.page.getByLabel('登录口令').waitFor()
		await agreement.page.getByRole('checkbox', { name: '同意协议' }).uncheck()
		agreement.control.confirmed = true
		await agreement.page.waitForTimeout(2200)
		assert.equal(new URL(agreement.page.url()).pathname, '/login')
		assert.equal(agreement.requests.filter(request => request.path.endsWith('/wechat/check-qr-status')).length, 0)
		await agreement.page.getByRole('checkbox', { name: '同意协议' }).check()
		await agreement.page.waitForURL('**/interview/start')
		await agreement.page.getByText('简历汪原有简历', { exact: true }).waitFor()
		assert.deepEqual(agreement.errors, [])
		results.push({ scenario: '取消同意协议暂停登录，同意后继续并加载简历', passed: true })
	} finally { await agreement.context.close() }

	return { results, screenshots: output }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const { chromium } = await import(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright')
	const browser = await chromium.launch({ headless: true, channel: 'chrome' })
	try { console.log(JSON.stringify(await checkSharedLogin(browser, process.env.LOGIN_CHECK_URL), null, 2)) }
	finally { await browser.close() }
}
