/** 管理一次微信登录，防止刷新、切页或慢请求造成旧账号登录及重复跳转。 */
export function createWechatLoginSession({
	mode,
	createTicket,
	checkTicket,
	onChange,
	onSuccess,
	canPoll = () => true,
	now = Date.now,
	timers = globalThis
}) {
	let version = 0
	let disposed = false
	let countdownTimer
	let pollTimer
	let checkingVersion
	let ticketId = ''
	let expiresAt = 0
	let state = { status: 'loading', qrCodeUrl: '', loginCode: '', remainingSeconds: 0 }

	const update = (patch) => {
		state = { ...state, ...patch }
		onChange(state)
	}
	const clearTimers = () => {
		timers.clearInterval(countdownTimer)
		timers.clearTimeout(pollTimer)
	}
	const isCurrent = (id) => !disposed && version === id
	const expire = () => {
		clearTimers()
		update({ status: 'expired', loginCode: '', qrCodeUrl: '', remainingSeconds: 0 })
	}
	const updateCountdown = () => {
		const remainingSeconds = Math.max(0, Math.ceil((expiresAt - now()) / 1000))
		if (!remainingSeconds) expire()
		else update({ remainingSeconds })
	}

	async function check() {
		const id = version
		if (disposed || state.status !== 'waiting' || checkingVersion === id) return
		if (now() >= expiresAt) return expire()
		if (!canPoll()) return
		timers.clearTimeout(pollTimer)
		checkingVersion = id
		try {
			const response = await checkTicket(ticketId)
			if (!isCurrent(id) || state.status !== 'waiting') return
			if (now() >= expiresAt) return expire()
			if (response?.user && response?.token) {
				clearTimers()
				update({ status: 'success', loginCode: '', qrCodeUrl: '' })
				onSuccess(response)
			}
		} catch {
			// 等待扫码的业务码 202 和短暂网络失败都不结束登录，直到凭证过期。
		} finally {
			if (checkingVersion === id) checkingVersion = undefined
			if (isCurrent(id) && state.status === 'waiting') {
				pollTimer = timers.setTimeout(check, 2000)
			}
		}
	}

	async function refresh() {
		if (disposed || state.status === 'success') return
		const id = ++version
		clearTimers()
		update({ status: 'loading', qrCodeUrl: '', loginCode: '', remainingSeconds: 0 })
		try {
			const response = await createTicket()
			if (!isCurrent(id)) return
			ticketId = mode === 'code' ? response.loginCode : response.qrCodeId
			if (!ticketId || !response.qrCodeUrl) throw new Error('缺少登录凭证')
			expiresAt = Number(response.expireTime) || now() + 300_000
			update({
				status: 'waiting',
				qrCodeUrl: response.qrCodeUrl,
				loginCode: mode === 'code' ? String(ticketId) : ''
			})
			updateCountdown()
			if (state.status !== 'waiting') return
			countdownTimer = timers.setInterval(updateCountdown, 1000)
			pollTimer = timers.setTimeout(check, 2000)
		} catch {
			if (isCurrent(id)) update({ status: 'error' })
		}
	}

	return {
		refresh,
		check,
		dispose() {
			disposed = true
			version++
			clearTimers()
		}
	}
}
