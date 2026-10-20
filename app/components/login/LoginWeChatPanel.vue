<template>
	<div class="card relative overflow-hidden border border-gray-200 bg-white p-6 sm:p-8 shadow-lg">
		<UButton v-if="isDev" :disabled="!agree" @click="testLogin">测试登录</UButton>
		<div class="flex items-center justify-between gap-4">
			<div>
				<h2 class="text-xl font-semibold text-neutral-900">微信登录</h2>
				<p class="mt-1 text-sm text-neutral-500">
					{{ isCodeMode ? '关注公众号，发送口令登录面试汪' : '使用微信扫码登录面试汪' }}
				</p>
			</div>
			<div class="rounded-full bg-emerald-500/10 p-2 text-emerald-600 leading-0">
				<UIcon name="i-simple-icons-wechat" class="h-6 w-6" />
			</div>
		</div>

		<div class="mt-5 rounded-xl bg-emerald-50 px-4 py-3 text-sm leading-relaxed text-emerald-800">
			请使用与简历汪相同的微信登录，即可使用该账号已有的简历。
		</div>

		<div class="mt-6 text-center" aria-live="polite">
			<div v-if="loginState.status === 'loading'" class="flex h-52 flex-col items-center justify-center gap-3 text-neutral-500">
				<UIcon name="i-heroicons-arrow-path" class="h-8 w-8 animate-spin" />
				<p class="text-sm">{{ isCodeMode ? '正在生成登录口令…' : '正在生成登录二维码…' }}</p>
			</div>
			<div v-else-if="loginState.status === 'waiting'">
				<img
					:src="loginState.qrCodeUrl"
					:alt="isCodeMode ? '公众号二维码' : '微信扫码登录二维码'"
					class="mx-auto h-48 w-48 rounded-2xl border border-neutral-200 bg-white object-contain p-3 sm:h-52 sm:w-52"
				/>
				<template v-if="isCodeMode">
					<p class="mt-4 text-sm text-neutral-600">关注后，在公众号内发送此口令</p>
					<div class="mt-3 flex justify-center gap-2" aria-label="登录口令">
						<span
							v-for="(digit, index) in loginState.loginCode"
							:key="index"
							class="flex h-12 w-10 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-2xl font-semibold text-emerald-700 select-all"
						>{{ digit }}</span>
					</div>
					<p class="mt-3 text-xs leading-relaxed text-neutral-500">
						打开微信扫一扫，或保存二维码后在微信中识别。<br />
						已关注公众号可直接发送口令，随后返回本页面。
					</p>
				</template>
				<p v-else class="mt-4 text-sm text-neutral-600">打开微信扫一扫，关注公众号完成登录</p>
				<div class="mt-4 flex items-center justify-center gap-3 text-xs text-neutral-500">
					<span>{{ loginState.remainingSeconds }} 秒后{{ isCodeMode ? '口令' : '二维码' }}过期</span>
					<UButton variant="link" size="xs" @click="refreshQr">{{ isCodeMode ? '更换口令' : '刷新二维码' }}</UButton>
				</div>
			</div>
			<div v-else-if="loginState.status === 'success'" class="flex min-h-52 flex-col items-center justify-center">
				<UIcon name="i-heroicons-check-circle" class="h-16 w-16 text-emerald-600" />
				<p class="mt-3 text-sm text-neutral-800">{{ pendingLogin ? '请先同意下方协议以完成登录' : '登录成功' }}</p>
				<p v-if="!pendingLogin" class="mt-1 text-xs text-neutral-500">正在返回刚才浏览的页面…</p>
			</div>
			<div v-else class="flex min-h-52 flex-col items-center justify-center gap-4">
				<p class="text-sm text-neutral-600">
					{{ loginState.status === 'error' ? '登录凭证加载失败，请重试' : (isCodeMode ? '登录口令已过期' : '二维码已过期') }}
				</p>
				<UButton class="text-white" @click="refreshQr">重新获取</UButton>
			</div>
		</div>

		<div class="mt-6 flex items-start gap-2 text-xs text-neutral-500">
			<UCheckbox v-model="agree" name="agreement" color="success" aria-label="同意协议" />
			<p class="leading-5">
				继续登录即表示你已阅读并同意
				<NuxtLink to="/agreement" target="_blank" rel="noopener noreferrer" class="text-primary hover:underline">《服务协议》</NuxtLink>
				和
				<NuxtLink to="/policy" target="_blank" rel="noopener noreferrer" class="text-primary hover:underline">《隐私政策》</NuxtLink>
			</p>
		</div>
	</div>
</template>

<script setup>
import { onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { useNuxtApp, useRuntimeConfig } from '#imports'
import {
	generateWechatQRCodeAPI,
	generateWechatLoginCodeAPI,
	checkWechatQRCodeStatusAPI,
	testLogin as testLoginAPI
} from '@/api/login'
import { useUserStore } from '@/stores/user'
import { useInterviewStore } from '@/stores/interview'
import { handleLoginSuccess } from '@/permission'
import { createWechatLoginSession } from '@/utils/wechat-login'

const isDev = import.meta.dev
const emit = defineEmits(['refreshQr'])
const { $api } = useNuxtApp()
const userStore = useUserStore()
const interviewStore = useInterviewStore()
const isCodeMode = useRuntimeConfig().public.loginMode !== 'qrcode'
const agree = ref(true)
const pendingLogin = ref(null)
const loginState = ref({ status: 'loading', loginCode: '', qrCodeUrl: '', remainingSeconds: 0 })
let redirectTimer

const completeLogin = (response) => {
	if (!agree.value) {
		pendingLogin.value = response
		return
	}
	pendingLogin.value = null
	// 不复用旧会话缓存，返回面试页后按新凭证重新获取简历。
	userStore.$patch((state) => {
		state.isLogin = true
		state.userInfo = response.user
		state.token = response.token
		state.resumes = []
	})
	interviewStore.resumeId = null
	interviewStore.resumeText = ''
	redirectTimer = window.setTimeout(() => handleLoginSuccess(), 1000)
}

const session = createWechatLoginSession({
	mode: isCodeMode ? 'code' : 'qrcode',
	createTicket: () => isCodeMode ? generateWechatLoginCodeAPI($api) : generateWechatQRCodeAPI($api),
	checkTicket: (id) => checkWechatQRCodeStatusAPI($api, id),
	onChange: (state) => { loginState.value = state },
	onSuccess: completeLogin,
	canPoll: () => agree.value
})

const refreshQr = async () => {
	await session.refresh()
	if (loginState.value.status === 'waiting') emit('refreshQr')
}
const checkOnReturn = () => {
	if (!document.hidden) session.check()
}
watch(agree, (value) => {
	if (!value) return
	if (pendingLogin.value) completeLogin(pendingLogin.value)
	else session.check()
})

onMounted(() => {
	document.addEventListener('visibilitychange', checkOnReturn)
	window.addEventListener('focus', checkOnReturn)
	session.refresh()
})
onBeforeUnmount(() => {
	session.dispose()
	window.clearTimeout(redirectTimer)
	document.removeEventListener('visibilitychange', checkOnReturn)
	window.removeEventListener('focus', checkOnReturn)
})

const testLogin = async () => {
	const response = await testLoginAPI($api)
	session.dispose()
	loginState.value = { ...loginState.value, status: 'success' }
	completeLogin(response)
}
</script>
