# 面试汪前端 SSE 渲染方案技术讲解逐字稿

## 开场白

大家好，欢迎回来。我是 Sunday。

这节课我们来讲一个非常实战的能力：当前项目里的 SSE 渲染方案。

先说清楚，这节课不是单纯讲 SSE 是什么，也不是把 MDN 文档念一遍。我们会直接打开面试汪这个项目，看它是怎么把后端持续推过来的数据，一点一点渲染到页面上的。

你想想看，一个 AI 面试产品，如果用户点了“开始面试”，页面卡住几十秒，最后一次性弹出一大段文字，这个体验是不是很差？

所以我们需要流式渲染。

后端一边生成，前端一边接收；前端一边接收，页面一边更新。用户看到的就是“AI 正在实时思考、实时输出”的效果。

这节课学完之后，你要能搞明白四件事：

1. 为什么这个项目的 SSE 不走普通的 `$api`
2. `app/api/interview.js` 里的 `ssePost` 是怎么读流、拆包、回调的
3. 简历押题进度条是怎么被 SSE 驱动起来的
4. 模拟面试对话气泡是怎么实现逐步更新、语音播报和状态切换的

好，我们开始。

---

## 第一部分：先看整体链路

我们先不要急着钻进代码。

先把项目里的 SSE 用在什么地方搞清楚。你打开项目根目录的 `README.md`，里面其实已经写得很明确了。

当前前端项目有三类流式接口：

```text
POST /interview/resume/quiz/stream
POST /interview/mock/start
POST /interview/mock/answer
```

你看这三个接口，刚好对应两个业务场景。

第一个，`/interview/resume/quiz/stream`，这是简历押题。

用户输入岗位、公司、薪资、JD，再选择简历之后，后端会开始分析简历、分析岗位、生成预测题、生成参考答案、生成总结。这个过程不是一下子完成的，所以前端要显示一个进度条。

第二个和第三个，`/interview/mock/start`、`/interview/mock/answer`，这是模拟面试。

用户开始面试时，后端流式返回面试官开场白；用户回答之后，后端再流式返回下一道问题，甚至还会返回参考答案和结束事件。

所以整个项目的 SSE 渲染链路，我们可以先记成一句话：

> 接口层负责读流，页面层负责分发事件，组件层负责把状态渲染出来，Pinia 负责保存面试过程。

这个链路非常重要。

你不要把 SSE 理解成“拿到字符串然后展示”。真实项目不是这样的。真实项目一定会有状态机，一定会有错误处理，一定会有页面步骤切换，也一定会有历史恢复。

在这个项目里，核心文件主要是这几个：

```text
app/api/interview.js
app/pages/interview/index.vue
app/components/interview/resume-quiz/StepProgress.vue
app/components/interview/special-quiz/StepInterview.vue
app/components/interview/AIDialogue.vue
app/stores/interview.js
app/composables/useSpeechSynthesis.js
```

好，链路有了，我们开始看第一层：接口封装。

---

## 第二部分：为什么 SSE 不走 `$api`

现在我们打开第一个文件。

文件位置是：

```text
app/api/interview.js
```

你会看到这个文件最上面定义了一个函数，叫 `ssePost`。

在讲它之前，我先问你一个问题：项目里不是已经有 `$api` 了吗？为什么还要单独写一个 `ssePost`？

我们打开：

```text
app/plugins/request.js
```

这里的 `$api` 本质上是一个 `$fetch.create()` 创建出来的请求实例。它做了几件很常规、也很有用的事情：

```js
const api = $fetch.create({
	baseURL: config.public.apiBase,
	timeout: 15_000,
	credentials: 'include',
	onRequest({ options }) {
		const userStore = useUserStore()
		const headers = new Headers(options.headers || {})
		if (userStore.isLogin && userStore.token) {
			headers.set('Authorization', `Bearer ${userStore.token}`)
		}
		options.headers = headers
	}
})
```

你看，它会自动加 `baseURL`，自动带 token，还会统一处理错误。

这个设计对于普通 HTTP 接口非常舒服。比如获取历史记录、获取报告、暂停面试，这些接口都是请求一次，返回一次。

但是 SSE 不一样。

SSE 的关键点是：响应不是一次性返回的，而是持续返回的。

普通 `$fetch` 更像是你点了一份外卖，等骑手把整袋东西送到你手上，你才开始吃。

SSE 更像是后厨做好一道菜就端一道菜出来，你边吃边等下一道。

所以，如果我们用 `$fetch` 去请求 SSE，它很可能会等整个响应结束之后才把结果交给你。那就失去了“流式”的意义。

这就是为什么 `app/api/interview.js` 里专门写了 `fetch + ReadableStream`。

划重点：

> 普通接口用 `$api`，流式接口用原生 `fetch` 读取 `response.body.getReader()`。

好，明白这个背景之后，我们开始拆 `ssePost`。

---

## 第三部分：第一步，搭建 SSE 请求封装

现在回到：

```text
app/api/interview.js
```

我们先看 `ssePost` 的入口部分。

```js
const ssePost = (path, params, options) => {
	if (typeof window === 'undefined') {
		return { close: () => {} }
	}

	const { token, baseURL = '', callbacks = {} } = options || {}
	const { onMessage, onError, onComplete } = callbacks

	const url = `${baseURL}${path.startsWith('/') ? path : `/${path}`}`
	let controller = null
}
```

代码不多，我们一点一点看。

首先这一行：

```js
if (typeof window === 'undefined') {
	return { close: () => {} }
}
```

这是为什么？

因为这是 Nuxt 项目。Nuxt 有服务端渲染，也有客户端运行。SSE 这种能力依赖浏览器里的 `fetch`、`ReadableStream` 和页面生命周期，不能在服务端乱跑。

所以这里做了一个保护：如果当前不是浏览器环境，就返回一个空的 `close` 方法。

你可以把它理解成“服务端先别管，真正的 SSE 只在浏览器里建立”。

接着看这里：

```js
const { token, baseURL = '', callbacks = {} } = options || {}
const { onMessage, onError, onComplete } = callbacks
```

这里把配置拆出来。

`token` 用来鉴权，`baseURL` 用来拼接口地址，`callbacks` 用来把流式数据交给页面层处理。

也就是说，`ssePost` 自己不关心业务。它不关心这是简历押题，还是模拟面试。它只关心一件事：把 SSE 数据读出来，然后通过回调扔出去。

这个设计就很关键。

如果把业务逻辑写进 `ssePost`，那这个函数很快就会变得又长又乱。现在这种写法，它就是一个底层工具，简历押题能用，模拟面试也能用。

继续看真正建立连接的部分。

```js
controller = new AbortController()
const headers = {
	'Content-Type': 'application/json',
	Accept: 'text/event-stream'
}
if (token) headers.Authorization = `Bearer ${token}`
```

这里有两个细节。

第一个，`AbortController`。

它是用来中断请求的。比如页面离开了，或者用户取消了，我们可以调用 `controller.abort()` 把连接断掉。

第二个，`Accept: 'text/event-stream'`。

这行很重要。

它相当于告诉后端：“我这次请求想要的是 SSE 流，不是普通 JSON。”

当然，最终后端也必须配合，响应头要返回 `Content-Type: text/event-stream`，并且不能等所有内容生成完再一次性返回。

接着看请求本身。

```js
const response = await fetch(url, {
	method: 'POST',
	headers,
	body: JSON.stringify(params),
	credentials: 'include',
	signal: controller.signal
})
```

这里用的是 `POST`，不是浏览器原生 `EventSource`。

你可能会问，SSE 不是可以用 `EventSource` 吗？

可以，但 `EventSource` 有一个明显限制：它主要适合 `GET` 请求。如果你要传复杂的 body，比如简历内容、岗位 JD、公司名称、薪资范围，用 `POST + fetch` 更合适。

所以这里没有用 `new EventSource()`，而是用 `fetch` 手动读流。

这就是这个项目 SSE 方案的第一层设计：

> 用 POST 提交复杂业务参数，用 ReadableStream 手动读取服务端持续返回的数据。

好，请求发出去了，下一步就是检查响应。

```js
if (!response.ok) {
	const errorText = await response.text()
	throw new Error(
		`HTTP ${response.status}: ${errorText || response.statusText}`
	)
}
```

如果后端直接返回 401、500、或者其他 HTTP 错误，这里会先读出错误文本，然后抛出去。

注意，这里还没有开始读流。只有 HTTP 层成功了，才会继续往下走。

---

## 第四部分：第二步，读取 ReadableStream

现在看最核心的一段。

还是在：

```text
app/api/interview.js
```

代码是这样的：

```js
const reader = response.body.getReader()
const decoder = new TextDecoder()
let buffer = ''

while (true) {
	const { done, value } = await reader.read()
	if (done) {
		onComplete?.()
		break
	}
	buffer += decoder.decode(value, { stream: true })
	const lines = buffer.split('\n')
	buffer = lines.pop() || ''
}
```

这一段是 SSE 渲染的地基。

`response.body.getReader()` 会拿到一个 reader。你可以把 reader 理解成水龙头。

后端每推一小段数据，前端就通过 `reader.read()` 接一小杯水。

`value` 是二进制数据，不是普通字符串。所以这里要用：

```js
const decoder = new TextDecoder()
```

然后通过：

```js
decoder.decode(value, { stream: true })
```

把二进制片段解码成文本。

这里的 `buffer` 是干嘛的呢？

这个地方很容易踩坑。

网络传输不会保证每次 `reader.read()` 都刚好读到一整行。可能第一次读到：

```text
data: {"type":"progress","pro
```

第二次才读到：

```text
gress":30}
```

如果你每次拿到片段就直接 `JSON.parse()`，肯定会炸。

所以这里用了 `buffer`。

它的作用就是把上一次没读完整的内容先存起来，等下一次数据到了再拼上。

你看这两行：

```js
const lines = buffer.split('\n')
buffer = lines.pop() || ''
```

这是什么意思？

先按换行拆成多行。最后一行可能是不完整的，所以先 `pop()` 出来，留到下一轮继续拼。

前面那些完整的行，才可以进入解析。

这个思路你一定要记住：

> 处理流式数据时，不要假设一次读取就是一个完整消息。一定要有 buffer。

好，接下来我们看每一行怎么解析。

```js
for (const line of lines) {
	if (line.startsWith('data: ')) {
		const data = line.slice(6).trim()
		if (data === '[DONE]') {
			onComplete?.()
			return
		}
		try {
			const parsed = JSON.parse(data)
			onMessage?.(parsed)
		} catch {
			onMessage?.({ content: data })
		}
	}
}
```

标准 SSE 的一行数据一般长这样：

```text
data: {"type":"progress","progress":30,"label":"正在分析简历..."}
```

所以这里先判断：

```js
line.startsWith('data: ')
```

如果不是 `data:` 开头，就先忽略。因为 SSE 里还可能有 `event:`、`id:`、注释行这些东西。

拿到 `data:` 后面的文本之后，有两种情况。

第一种，是结束标记：

```text
[DONE]
```

遇到这个就调用 `onComplete`，然后 return。

第二种，是 JSON 数据。

比如：

```json
{"type":"progress","progress":30,"label":"正在分析简历..."}
```

这里会 `JSON.parse(data)`，然后把解析后的对象交给 `onMessage`。

那如果后端推过来的不是 JSON 呢？

代码也兜底了：

```js
catch {
	onMessage?.({ content: data })
}
```

也就是说，即便后端推的是纯文本，页面层也能拿到 `{ content: data }`。

这就是一个比较稳的流式解析器。

最后看错误处理。

```js
} catch (error) {
	if (error.name !== 'AbortError') {
		onError?.(error)
	}
}
```

如果是主动 `abort`，就不要当成错误提示给用户。

为什么呢？

因为用户离开页面、主动关闭连接，这些都属于正常行为。你不能用户一跳转，就弹一个“网络错误”。

最后返回：

```js
connect()
return { close: () => controller?.abort() }
```

`connect()` 会立即开始建立连接。

返回的 `close` 方法，是给调用方保留的控制权。

到这里，`ssePost` 的底层逻辑就讲完了。

我们总结一下，它做了五件事：

1. 只在浏览器端运行
2. 用 POST + JSON body 发送复杂参数
3. 设置 `Accept: text/event-stream`
4. 用 `ReadableStream` 逐块读取响应
5. 按 `data:` 行解析事件，再通过回调交给业务层

好，底层打好了，接下来我们看业务接口怎么复用它。

---

## 第五部分：第三步，把业务接口接到 `ssePost`

继续看：

```text
app/api/interview.js
```

底部有三个和 SSE 相关的导出函数。

```js
export const generateResumeQuizSSE = (params, options) => {
	return ssePost('/interview/resume/quiz/stream', params, options)
}

export const startMockInterviewAPI = (params, options) => {
	return ssePost('/interview/mock/start', params, options)
}

export const answerInterviewQuestionAPI = (params, options) => {
	return ssePost('/interview/mock/answer', params, options)
}
```

你看，这里非常干净。

`ssePost` 负责通用流式请求。

业务函数只负责告诉它：我要请求哪个接口。

这就是接口层的职责边界。

如果以后后端新增一个“AI 简历优化流式接口”，前端不需要重新写一套 reader 逻辑，只要再加一个：

```js
export const optimizeResumeSSE = (params, options) => {
	return ssePost('/resume/optimize/stream', params, options)
}
```

就可以复用整套能力。

好，现在底层接口已经准备好了。

接下来我们进入第一条业务链路：简历押题进度条。

---

## 第六部分：简历押题 SSE 渲染链路

现在打开页面文件：

```text
app/pages/interview/index.vue
```

这个页面是面试流程的统一承载页。

你看它的模板，大概是这样：

```vue
<StepInput
	v-if="currentStep === 'input'"
	:service-type="currentServiceType"
	@submit="handleSubmit"
/>

<StepProgress
	v-if="currentStep === 'progress'"
	ref="stepProgressRef"
	:current-progress-step="currentProgressStep"
	:unique-progress-steps="uniqueProgressSteps"
/>

<StepInterview
	v-if="currentStep === 'interview'"
	:service-type="currentServiceType"
	@endInterview="handleEndInterview"
/>

<StepComplete
	v-if="currentStep === 'complete'"
	:service-type="currentServiceType"
	:prediction-results="predictionResults"
	:prediction-summary="predictionSummary"
/>
```

这段代码你要先理解它的页面状态。

这个页面不是一个固定页面，它是通过 query 参数控制当前步骤的。

比如：

```text
/interview?serviceType=resume&step=input
/interview?serviceType=resume&step=progress
/interview?serviceType=resume&step=complete
/interview?serviceType=special&step=interview
```

所以 `currentStep` 决定渲染哪个组件。

简历押题的链路是：

```text
input -> progress -> complete
```

也就是先填信息，再看进度，再看押题结果。

我们来看它的状态定义。

```js
const sseController = ref(null)

const currentProgressStep = ref({
	progress: 0,
	label: '正在解析岗位信息...',
	stage: 'prepare'
})

const progressSteps = ref([])
```

这里有三个核心状态。

`sseController` 保存 SSE 连接控制器。

`currentProgressStep` 表示当前正在执行的进度。

`progressSteps` 是所有已经收到的进度记录。

接着看去重逻辑：

```js
const uniqueProgressSteps = computed(() => {
	const unique = []
	const seenLabels = new Set()
	for (const step of progressSteps.value) {
		if (!seenLabels.has(step.label)) {
			seenLabels.add(step.label)
			unique.push(step)
		}
	}
	return unique
})
```

为什么要去重？

因为后端可能多次推送同一个阶段，比如“正在分析简历”可能从 20% 推到 30%，label 没变，只是 progress 变了。

页面右侧的步骤列表如果每次都加一条，就会出现很多重复文案，用户看起来很乱。

所以这里用 `label` 去重，让步骤列表更像一个清晰的任务清单。

注意啊，进度条本身用的是 `currentProgressStep.progress`，它仍然会实时变化；只是步骤列表去重。

继续看自动滚动。

```js
watch(uniqueProgressSteps, async () => {
	await nextTick()
	const container = progressStepsContainer.value
	if (container) {
		container.scrollTop = container.scrollHeight
	}
})
```

这个小细节很实用。

当进度步骤越来越多时，列表会自动滚到底部，让用户始终看到最新进展。

好，状态讲完了，我们看怎么开始请求。

---

## 第七部分：简历押题如何启动 SSE

还是在：

```text
app/pages/interview/index.vue
```

用户点击提交之后，会进入 `handleSubmit`，确认弹窗里点确认，如果服务类型是简历押题，就调用：

```js
startResumeQuiz(requestId)
```

我们看 `startResumeQuiz`。

```js
const startResumeQuiz = async (requestId) => {
	updateQuery({ step: 'progress' })
	resumeQuizComplete.value = false

	currentProgressStep.value = {
		progress: 0,
		label: '正在准备...',
		stage: 'prepare'
	}
	progressSteps.value = []
	predictionResults.value = []
	predictionSummary.value = ''
}
```

第一步先切路由：

```js
updateQuery({ step: 'progress' })
```

这行执行完，页面就从输入表单切到进度组件。

注意，这就是状态驱动 UI。

不是手动隐藏某个 div，也不是直接操作 DOM，而是改 URL query，让页面自然渲染到 `StepProgress`。

接着重置进度、结果、总结。

为什么要重置？

因为用户可能不是第一次生成。如果上一次的结果还留在内存里，新一次请求刚开始时页面就会展示旧数据，那就很危险。

继续看请求参数。

```js
const params = {
	resumeId: interviewStore.resumeId,
	resumeContent: interviewStore.resumeText,
	company: interviewStore.selectedPosition.company || '未指定公司',
	positionName: interviewStore.selectedPosition.positionName || '',
	minSalary: interviewStore.selectedPosition.minSalary || '',
	maxSalary: interviewStore.selectedPosition.maxSalary || '',
	jd: interviewStore.selectedPosition.jd || '',
	requestId
}
```

这里把简历来源、岗位信息、薪资范围、JD 和请求 ID 都传给后端。

`requestId` 是一个 UUID。

它有什么用？

在真实项目里，像 AI 生成这种长耗时任务，很容易出现重复点击、重试、网络抖动。`requestId` 可以帮助后端做幂等，或者至少帮助我们排查日志。

接着看真正的 SSE 调用。

```js
const config = useRuntimeConfig()

sseController.value = generateResumeQuizSSE(params, {
	token: userStore.token,
	baseURL: config.public.apiBase,
	callbacks: {
		onMessage: (data) => {
			// 根据 data.type 分发
		}
	}
})
```

这里有三个关键点。

第一，`baseURL` 来自 `runtimeConfig.public.apiBase`。

在 `nuxt.config.js` 里，它默认是：

```js
apiBase: process.env.VITE_API_BASE_URL || '/dev-api'
```

也就是说，本地开发时会请求 `/dev-api/interview/resume/quiz/stream`，再通过 Nitro devProxy 转发到后端。

第二，token 是手动传进去的。

你看，SSE 没走 `$api`，所以 `$api` 的自动 token 注入就用不上了。

因此这里必须显式传：

```js
token: userStore.token
```

第三，业务处理全在 `onMessage` 里。

我们继续拆。

---

## 第八部分：简历押题事件如何驱动页面

还是看 `startResumeQuiz` 里的 `onMessage`。

先看进度事件。

```js
if (data.type === 'progress') {
	currentProgressStep.value = {
		progress: data.progress || 0,
		label: data.label || data.message || '处理中...',
		stage: data.stage || 'processing'
	}
	progressSteps.value.push(currentProgressStep.value)
}
```

后端只要推：

```json
{
  "type": "progress",
  "progress": 35,
  "label": "正在分析候选人项目经验...",
  "stage": "analyzing"
}
```

前端就会更新当前进度。

`StepProgress` 组件拿到新的 `currentProgressStep`，进度条就动起来了；`progressSteps` 多一条记录，下面的步骤列表也会更新。

你看，这就是 Vue 响应式的好处。

我们没有写“更新进度条 DOM”这种代码，只是改了响应式状态，UI 自动变。

接着看押题完成事件。

```js
else if (data.type === 'yati-complete') {
	resultId = data.data.resultId
	if (data.data?.questions) {
		predictionResults.value = data.data.questions.map((item) => ({
			...item,
			isOpen: true
		}))
	}
	if (data.data?.summary) {
		predictionSummary.value = data.data.summary
	}
	updateQuery({ step: 'complete', resultId })
}
```

这里有一个很有意思的设计：`yati-complete` 和 `complete` 是分开的。

`yati-complete` 表示什么？

表示“押题题目和总结已经可以展示了”。

所以前端拿到问题列表之后，马上切到 `complete` 页面，让用户先看到结果。

那后面的 `complete` 呢？

```js
else if (data.type === 'complete') {
	resumeQuizComplete.value = true
}
```

它表示整个后端任务真正结束了。

比如报告生成、分析数据保存这些后续任务可能还在继续。

这就是一个真实产品里很常见的体验优化：

> 用户最关心的内容先展示，后台剩余工作继续跑。

如果我们非要等所有东西都完成，用户可能会多等一两分钟。

所以这里用两个事件把“可展示”和“完全完成”拆开。

最后看错误事件。

```js
else if (data.type === 'error') {
	updateQuery({ step: 'error' })
	toast.add({
		title: '押题失败',
		description: data.error.message || '网络错误，请稍后重试',
		color: 'error'
	})
}
```

如果 SSE 流里推了业务错误，页面切到错误步骤，并弹 toast。

这和 `onError` 不一样。

`data.type === 'error'` 是“后端正常用 SSE 推了一条错误事件”。

`onError` 是“网络、HTTP、解析流程出了问题”。

这两个都要处理。

好，事件分发讲完了，我们看进度组件怎么渲染。

---

## 第九部分：`StepProgress` 如何渲染进度

打开文件：

```text
app/components/interview/resume-quiz/StepProgress.vue
```

这个组件本身不负责请求，它只负责展示。

你先看 props。

```js
defineProps({
	currentProgressStep: {
		type: Object,
		required: true
	},
	uniqueProgressSteps: {
		type: Array,
		required: true
	}
})
```

这就是典型的展示组件。

父组件把当前进度和步骤列表传进来，它只负责渲染。

看模板里的标题：

```vue
<h2 class="text-xl font-bold text-neutral-900">
	{{ currentProgressStep.label }}
</h2>
```

后端推什么 label，页面就显示什么标题。

再看进度条：

```vue
<UProgress
	:value="currentProgressStep.progress"
	color="success"
	indicator
/>
```

这里直接把 `progress` 传给 `UProgress`。

所以 SSE 每推一次 `progress`，这里就会更新一次。

再看下面的步骤列表。

```vue
<div
	v-for="(s, index) in uniqueProgressSteps"
	:key="index"
	class="flex items-center gap-3 text-sm transition-colors duration-300"
>
	<span class="text-left">{{ s.label }}</span>
</div>
```

这里展示的是去重后的步骤。

完成过的步骤显示对勾，当前步骤显示旋转图标。

这就让用户知道：系统不是卡住了，而是真的在一步一步处理。

还有一个计时器：

```js
const elapsedSeconds = ref(0)
let timer = null

onMounted(() => {
	timer = setInterval(() => {
		elapsedSeconds.value++
	}, 1000)
})

onUnmounted(() => {
	if (timer) clearInterval(timer)
})
```

这个计时器只负责显示“已耗时”。

注意，它和 SSE 没有强绑定。

这也是一个很好的设计：进度来自后端，耗时来自前端。两者互不影响。

好，到这里，简历押题的渲染链路就完整了。

我们用一句话复盘：

> `generateResumeQuizSSE` 读取后端进度事件，`index.vue` 把事件转成响应式状态，`StepProgress` 根据状态渲染进度条和步骤列表。

接下来我们看第二条链路：模拟面试实时对话。

---

## 第十部分：模拟面试的整体链路

模拟面试比简历押题复杂一点。

因为它不是一个“生成任务”，而是一个多轮对话。

用户开始面试之后，系统要做这些事情：

1. 显示倒计时
2. 建立 SSE 连接，接收面试官开场白
3. 把开场白流式渲染成对话气泡
4. 等待用户输入
5. 用户发送回答
6. 再建立一次 SSE 连接，接收下一道问题
7. 继续多轮循环
8. 最后结束面试，生成报告

相关组件有两个：

```text
app/components/interview/special-quiz/StepInterview.vue
app/components/interview/AIDialogue.vue
```

`StepInterview` 更像外壳，它负责布局和倒计时。

`AIDialogue` 才是真正处理对话、发送、接收、渲染的核心组件。

先打开：

```text
app/components/interview/special-quiz/StepInterview.vue
```

你会看到模板里左侧是对话区，右侧是 3D 数字人。

```vue
<AIDialogue
	ref="AIDialogueRef"
	:service-type="serviceType"
	@endInterview="$emit('endInterview', $event)"
/>

<ThreeDDigitalPeople :service-type="serviceType" />
```

这个结构很清楚。

对话归 `AIDialogue`，数字人归 `ThreeDDigitalPeople`。

再看倒计时。

```js
const startCountdown = () => {
	showCountdown.value = true
	countdown.value = 5
	const timer = setInterval(() => {
		countdown.value--
		if (countdown.value <= 0) {
			clearInterval(timer)
			showCountdown.value = false
			AIDialogueRef.value.startInterview()
		}
	}, 1000)
}
```

用户确认开始面试后，先进入 `starting` 状态，然后这个组件显示 5 秒倒计时。

倒计时结束，调用：

```js
AIDialogueRef.value.startInterview()
```

注意，这里调用的是子组件暴露出来的方法。

在 `AIDialogue.vue` 末尾你能看到：

```js
defineExpose({
	startInterview
})
```

这就把 `startInterview` 暴露给父组件了。

所以模拟面试的启动顺序是：

```text
用户确认 -> interviewStatus = starting -> StepInterview 倒计时 -> 调用 AIDialogue.startInterview()
```

好，真正的流式对话在 `AIDialogue` 里，我们继续。

---

## 第十一部分：Pinia 状态机先讲清楚

在看 `AIDialogue` 之前，我们先打开 store。

文件位置：

```text
app/stores/interview.js
```

为什么先看 store？

因为对话渲染不是局部状态那么简单。它要跨组件、跨页面，甚至刷新后还能恢复一部分历史。

所以这个项目把面试过程放到了 Pinia。

先看面试状态：

```js
interviewStatus: 'idle'
```

注释里写得很清楚，它可能有这些值：

```text
idle        未进入面试
starting    已确认开始，倒计时中
in_progress 面试进行中
suspend     已暂停
ended       已结束
```

这个是“大状态”。

再看事件类型：

```js
interviewEventType: 'start'
```

它表示当前这轮对话处在什么阶段：

```text
start     面试开始，面试官开场
question  面试官提问
waiting   等待候选人回答
thinking  AI 正在思考
end       面试结束
error     发生错误
```

这里你要区分两个概念。

`interviewStatus` 是整场面试的生命周期。

`interviewEventType` 是当前对话事件的阶段。

打个比方。

`interviewStatus` 像火车的运行状态：没开、运行中、暂停、到站。

`interviewEventType` 像车厢广播：正在检票、正在行驶、即将到站、发生异常。

它们不是同一个维度。

继续看消息列表：

```js
messages: []
```

这里存的是所有对话消息，包括面试官和候选人。

项目里角色用的是：

```text
interviewer 面试官
candidate   候选人
```

再看标准答案：

```js
referenceAnswer: []
```

这个数组专门保存面试官问题对应的参考答案。

为什么不直接塞到消息里？

当前项目是把“对话展示”和“参考答案弹窗”分开处理。页面上先展示问题，用户点“参考答案”时，再从 `referenceAnswer` 里按问题下标找内容。

继续看两个 ID：

```js
resultId: null,
sessionId: null
```

`resultId` 更像业务结果 ID，用来查报告、查历史。

`sessionId` 是当前面试会话 ID，用来给 `/interview/mock/answer` 传参，让后端知道用户回答的是哪一场面试。

这两个 ID 不要混。

然后看消息更新方法。

```js
updateLastMessage(content, role = 'interviewer') {
	const lastMessage = this.messages[this.messages.length - 1]

	if (lastMessage && lastMessage.role === role) {
		lastMessage.content = content
	} else {
		this.addMessage(role, content)
	}
}
```

这段是流式渲染的核心。

为什么不是每次 SSE 来了都 `addMessage`？

因为后端流式返回时，可能是这样的：

```text
你好
你好，我是
你好，我是本次面试官
你好，我是本次面试官孙娜
```

如果每次都新增一条消息，页面会出现四个气泡。

正确做法是：同一个角色连续输出时，更新最后一条消息的内容。

所以这里判断最后一条消息是不是 `interviewer`。

如果是，就覆盖内容。

如果不是，比如上一条是候选人的回答，那就新增一条面试官消息。

这就是“流式更新一条气泡”的关键。

好，状态机讲清楚了，我们回到 `AIDialogue`。

---

## 第十二部分：`AIDialogue` 的页面渲染结构

打开文件：

```text
app/components/interview/AIDialogue.vue
```

先看模板，不要急着看逻辑。

消息列表这段很关键：

```vue
<div
	v-for="(message, index) in interviewStore.messages"
	:key="index"
	:class="[
		'flex gap-4',
		message.role === 'candidate' ? 'flex-row-reverse' : 'flex-row'
	]"
>
	<div
		:class="[
			'max-w-[80%] rounded-2xl px-5 py-3.5 shadow-sm text-sm leading-relaxed',
			message.role === 'candidate'
				? 'bg-primary-600 text-white rounded-tr-none'
				: 'bg-white border border-gray-100 text-neutral-800 rounded-tl-none'
		]"
	>
		<div
			class="whitespace-pre-wrap wrap-break-word"
			v-html="marked.parse(message.content)"
		></div>
	</div>
</div>
```

你看，这里完全是根据 `interviewStore.messages` 来渲染。

候选人消息靠右，面试官消息靠左。

内容用：

```js
marked.parse(message.content)
```

转成 HTML。

这就支持 AI 返回 Markdown，比如列表、加粗、分段。

这里我顺手提醒一下：`v-html + marked` 在生产项目里要注意 XSS 风险。如果后端内容不是完全可信，最好增加 HTML 清洗，比如 DOMPurify。

当前项目是 AI 面试场景，内容主要来自服务端生成，但这个安全意识你要有。

继续看“AI 思考中”的提示。

```vue
<div v-if="isStreaming" class="flex gap-4">
	<span class="text-xs text-gray-400 font-medium">AI 思考中...</span>
</div>
```

`isStreaming` 是一个计算属性。

```js
const isStreaming = computed(() => {
	return (
		interviewStore.interviewEventType === 'question' ||
		interviewStore.interviewEventType === 'thinking' ||
		interviewStore.interviewEventType === 'start'
	)
})
```

也就是说，只要当前事件是 `start`、`question` 或 `thinking`，页面就显示“AI 思考中”。

这也是状态驱动 UI。

你不要在请求开始时手动显示 loading，请求结束时手动隐藏 loading。更好的方式是把“当前业务阶段”放到状态里，UI 自己根据状态判断。

再看输入框。

```vue
<UTextarea
	v-model="inputMessage"
	:disabled="!canSendMessage"
/>
```

能不能输入，也不是随便判断的，而是看 `canSendMessage`。

```js
const canSendMessage = computed(() => {
	return (
		interviewStore.interviewStatus === 'in_progress' &&
		(interviewStore.interviewEventType === 'waiting' ||
			interviewStore.interviewEventType === 'error')
	)
})
```

这段非常关键。

候选人只有在“面试进行中”并且“正在等待回答”时，才能发送消息。

如果 AI 正在输出问题，输入框就不能发送。

为什么？

因为如果 AI 还没问完，用户就提交回答，后端上下文可能会乱，体验也会乱。

这就是状态机的价值。

---

## 第十三部分：开始面试时如何接收开场白

现在看 `AIDialogue.vue` 里的 `startInterview`。

先看前置判断。

```js
const startInterview = async () => {
	if (route.query.resultId) {
		return
	}

	resetSpeech()
	lastInterviewerMessage.value = ''
}
```

如果 URL 里已经有 `resultId`，说明这场面试已经开始过了，当前可能是在恢复历史，不应该重新开始。

然后重置语音状态和增量文本记录。

`lastInterviewerMessage` 是做什么的，等会儿讲语音播报时再细讲。

继续看请求参数。

```js
const params = {
	interviewType: props.serviceType,
	resumeId: interviewStore.resumeId,
	resumeContent: interviewStore.resumeText,
	company: interviewStore.selectedPosition.company || '',
	positionName: interviewStore.selectedPosition.positionName || '',
	minSalary: interviewStore.selectedPosition.minSalary || '',
	maxSalary: interviewStore.selectedPosition.maxSalary || '',
	jd: interviewStore.selectedPosition.jd || ''
}
```

和简历押题一样，这里也把岗位、简历、JD 传给后端。

然后调用：

```js
startMockInterviewAPI(params, {
	token: userStore.token,
	baseURL: config.public.apiBase,
	callbacks: {
		onMessage: (data) => {
			const { type, content } = data
		}
	}
})
```

这里的底层还是 `ssePost`。

区别只是业务接口变成了：

```text
/interview/mock/start
```

现在看事件处理。

第一个事件是 `start`。

```js
if (type === 'start') {
	interviewStore.interviewEventType = 'start'

	router.replace({
		query: { ...route.query, resultId: data.resultId }
	})
	interviewStore.resultId = data.resultId
	interviewStore.sessionId = data.sessionId
	interviewStore.interviewerName = data.interviewerName

	interviewStore.updateLastMessage(content, 'interviewer')
	scrollToBottom()
}
```

这里做了几件事。

第一，把事件类型改成 `start`。

页面看到 `start`，就知道现在 AI 正在输出开场白。

第二，把 `resultId` 写进 URL。

```js
router.replace({
	query: { ...route.query, resultId: data.resultId }
})
```

这个设计很好。

为什么要写进 URL？

因为用户刷新页面、复制链接、或者中途回来时，前端可以根据 `resultId` 去加载历史面试数据。

第三，保存 `sessionId`。

```js
interviewStore.sessionId = data.sessionId
```

后续用户回答问题时，要把这个 `sessionId` 传给后端。

第四，更新最后一条面试官消息。

```js
interviewStore.updateLastMessage(content, 'interviewer')
```

这就是开场白气泡逐字更新的核心。

后端每推一次完整的当前内容，前端就覆盖最后一条面试官消息。

你看，它不是追加字符串，而是用后端推来的 `content` 覆盖。

这种方式有个好处：后端可以自己决定内容完整形态，前端只要展示最新版本。

接着看 `waiting`。

```js
else if (type === 'waiting') {
	interviewStore.interviewEventType = 'waiting'
}
```

当后端告诉前端进入 `waiting`，输入框就解锁。

因为刚才的 `canSendMessage` 会变成 true。

这就是“面试官说完了，现在轮到你答”的状态。

再看结束和错误。

```js
else if (type === 'end') {
	interviewStore.interviewEventType = 'end'
	interviewStore.interviewStatus = 'ended'
}

else if (type === 'error') {
	interviewStore.interviewEventType = 'error'
	toast.add({
		title: '面试出错',
		description: content || '请稍后重试',
		color: 'error'
	})
}
```

结束就把整场面试标成 ended。

错误就进入 error 状态，并提示用户。

最后，在 `startMockInterviewAPI` 调用之后，代码会把面试状态改成进行中：

```js
interviewStore.interviewStatus = 'in_progress'
```

这表示整场面试正式进入进行状态。

好，开场白链路讲完了。

接下来是用户发送回答之后，如何接收下一道问题。

---

## 第十四部分：用户回答后如何接收下一道问题

还是在：

```text
app/components/interview/AIDialogue.vue
```

找到 `handleSendMessage`。

先看开头。

```js
const handleSendMessage = async () => {
	if (!inputMessage.value.trim() || !canSendMessage.value) return

	const userMessage = inputMessage.value.trim()
	interviewStore.addMessage('candidate', userMessage)
	inputMessage.value = ''

	scrollToBottom()
}
```

这段很直观。

如果输入为空，或者当前状态不允许发送，就直接 return。

否则把候选人的回答加入消息列表。

注意，这里用的是：

```js
interviewStore.addMessage('candidate', userMessage)
```

候选人消息是一次性添加的，不是流式。

因为用户输入的内容已经完整了。

接着构造请求参数：

```js
const params = {
	sessionId: interviewStore.sessionId,
	answer: userMessage
}
```

这里就用到了刚才保存的 `sessionId`。

然后有一个参考答案下标：

```js
const referenceAnswerIndex = interviewStore.messages.filter(
	(message) => message.role === 'interviewer'
).length
```

这行看起来有点绕，我们解释一下。

当前用户刚刚回答完上一道问题，接下来后端会返回“下一道面试官问题”。

而这道新问题对应的参考答案，也会在 SSE 里通过 `reference_answer` 返回。

所以前端要知道：这条参考答案应该放在 `referenceAnswer` 数组的哪个位置。

这里用“当前已有面试官消息数量”作为下标。

假设已经有 2 条面试官问题，接下来要生成第 3 条，那么数组下标就是 2。

这就是为什么这里不需要减 1。

好，继续看 SSE 调用：

```js
answerInterviewQuestionAPI(params, {
	token: userStore.token,
	baseURL: config.public.apiBase,
	callbacks: {
		onMessage: (data) => {
			const { type, content } = data
		}
	}
})
```

这次请求的是：

```text
/interview/mock/answer
```

也就是“候选人回答之后，请后端生成下一步”。

现在看事件分发。

---

## 第十五部分：`question`、`waiting`、`reference_answer`、`end`

用户回答之后，后端可能推四类关键事件。

第一类，`question`。

```js
if (type === 'question') {
	interviewStore.interviewEventType = 'question'

	interviewStore.updateLastMessage(content, 'interviewer')
	scrollToBottom()
}
```

这个事件表示面试官正在提出下一道问题。

前端把事件类型改成 `question`，页面显示“AI 思考中”，输入框不能发送。

然后继续调用：

```js
updateLastMessage(content, 'interviewer')
```

如果上一条消息是候选人，那么这里会新增一条面试官消息。

如果后面继续收到 `question` 事件，因为最后一条已经是面试官消息了，就会更新同一个气泡。

所以页面效果就是：面试官气泡里的文本不断增长。

第二类，`waiting`。

```js
else if (type === 'waiting') {
	interviewStore.interviewEventType = 'waiting'
	handleSpeechStreamText('', true)
	lastInterviewerMessage.value = ''
}
```

这个事件表示这一轮问题输出结束，轮到候选人回答。

前端把 `interviewEventType` 改成 `waiting`。

输入框解锁。

同时这里会通知语音播报：当前这段流式文本结束了。

不过这里我提醒一下，按当前 `useSpeechSynthesis.js` 的实现，`handleStreamText` 一进来就会判断 `!streamText`，如果传的是空字符串，它会直接 return。

所以这行代码更准确地说，是表达了“这里应该结束本段朗读”的意图。严格做生产优化的话，可以把 `handleStreamText` 的判断改成：只要 `isFinal` 是 true，即使 `streamText` 为空，也允许它把 `currentFragment` 里残留的最后半句刷出来。

第三类，`reference_answer`。

```js
else if (type === 'reference_answer') {
	interviewStore.updateReferenceAnswer(content, referenceAnswerIndex)
}
```

这个事件不会直接显示在对话气泡里。

它会保存到 `referenceAnswer` 数组。

用户点击面试官消息下面的“参考答案”按钮时，会打开 `AnswerAdviceModal`，再根据当前问题找到对应答案。

这就是“主线对话”和“辅助答案”分离。

第四类，`end`。

```js
else if (type === 'end') {
	interviewStore.updateLastMessage(content, 'interviewer')
	scrollToBottom()

	interviewStore.interviewEventType = 'end'
	interviewStore.interviewStatus = 'ended'
	globalModal.showModal({
		title: '恭喜！面试完成～',
		description: '点击查看面试报告（也可以在页面底部，点击「查看报告哦～」）'
	})
}
```

面试结束时，也可能有一段结束语。

所以这里先把结束语更新到最后一条面试官消息里，再把状态改成 ended。

然后弹一个全局弹窗，引导用户查看报告。

好，到这里，模拟面试的核心流式渲染就跑通了。

你看，它和简历押题的本质是一样的：

> 后端推事件，前端按 type 分发，状态变化驱动 UI。

只是简历押题驱动的是进度条和结果页，模拟面试驱动的是消息气泡、输入框和结束弹窗。

---

## 第十六部分：语音播报为什么要计算增量

这个项目还有一个体验细节：AI 输出时可以语音播报。

相关文件是：

```text
app/composables/useSpeechSynthesis.js
```

在 `AIDialogue.vue` 里，有这样一个状态：

```js
const lastInterviewerMessage = ref('')
```

然后每次收到面试官内容时，会计算增量：

```js
const incrementalText = content.substring(
	lastInterviewerMessage.value.length
)
if (incrementalText) {
	handleSpeechStreamText(incrementalText, false)
	lastInterviewerMessage.value = content
}
```

为什么要这么做？

因为后端推过来的 `content` 很可能是“当前完整内容”，不是“新增 token”。

比如第一次：

```text
你好
```

第二次：

```text
你好，我是本次面试官
```

如果语音播报每次都读完整内容，那用户会听到：

```text
你好
你好，我是本次面试官
```

这就重复了。

所以前端要算出新增部分：

```text
，我是本次面试官
```

再交给语音播报。

这就是 `lastInterviewerMessage` 的作用。

再看 `useSpeechSynthesis.js`。

它里面有一个 `handleStreamText`：

```js
const handleStreamText = (streamText, isFinal = false) => {
	if (!isEnabled.value || !streamText) return

	currentFragment.value += streamText
	const sentences = extractSentences(currentFragment.value)
}
```

它不是来一个字就读一个字。

它会先按中文标点提取完整句子。

为什么？

如果来一个字读一个字，那体验非常糟糕。

更合理的是：等一句话相对完整了，再加入语音队列。

所以它会按这些标点分割：

```js
.split(/([。！？；\n]+)/)
```

然后把完整句子放进队列，逐句朗读。

这就是流式文本语音播报的核心：

1. 对 UI，用完整 content 覆盖最后一条消息
2. 对语音，用 substring 算增量
3. 对朗读，用标点切句，避免一个字一个字读

这个细节非常值得学。

---

## 第十七部分：历史恢复、暂停和结束

真实面试产品不能只处理“从头到尾顺利完成”。

还要处理这些情况：

1. 用户刷新页面
2. 用户暂停面试
3. 用户恢复面试
4. 用户主动结束面试
5. 面试已经完成，用户从历史记录进入

这些逻辑也在 `AIDialogue.vue` 里。

先看历史恢复。

```js
const loadHistoryData = async () => {
	const resultId = route.query.resultId
	if (resultId) {
		const { conversationHistory, sessionInfo } =
			await getMockInterviewSessionHistoryAPI($api, resultId)

		interviewStore.messages = conversationHistory
		interviewStore.referenceAnswer = conversationHistory
			.filter((item) => item.role === 'interviewer')
			.map((item) => item.referenceAnswer || '')
		interviewStore.sessionId = sessionInfo.sessionId
		interviewStore.interviewerName = sessionInfo.interviewerName
	}
}
```

只要 URL 上有 `resultId`，前端就会去拉历史会话。

拉回来之后，直接恢复：

```text
messages
referenceAnswer
sessionId
interviewerName
```

这就是为什么前面开始面试时要把 `resultId` 写进 URL。

继续看状态恢复。

```js
if (sessionInfo.status === 'in_progress') {
	interviewStore.interviewStatus = 'in_progress'
	interviewStore.interviewEventType = 'waiting'
}
```

如果后端说这场面试还在进行中，前端就恢复到等待回答状态。

这意味着用户刷新页面之后，还可以继续回答。

再看暂停。

```js
const suspendInterview = async () => {
	await pauseInterviewAPI($api, interviewStore.resultId)
	interviewStore.interviewStatus = 'suspend'
}
```

暂停接口是普通 HTTP，所以用 `$api`。

为什么这里不需要 SSE？

因为暂停只是一次性动作：告诉后端暂停这场面试，后端返回成功即可。

恢复也一样：

```js
const restartInterview = async () => {
	await resumeInterviewAPI($api, interviewStore.resultId)
	interviewStore.interviewStatus = 'in_progress'
}
```

主动结束也是普通 HTTP：

```js
const endInterviewAPI = ($api, resultId) => {
	return $api(`/interview/mock/end/${resultId}`, { method: 'POST' })
}
```

你看，项目里并不是所有接口都强行 SSE。

只有需要持续输出的地方，才用 SSE。

这是一个很重要的工程判断：

> 能一次性返回的接口，继续用普通 HTTP；需要持续推送的接口，才用流式方案。

---

## 第十八部分：增量开发思路，怎么带学生一步步实现

如果我们要把这套功能带着学生从零实现，不建议一上来就写完整版本。

这节课我们可以按五个增量来讲。

### 18.1 第一步：先做最小 SSE 读取器

目标：让学生理解 `fetch + ReadableStream`。

先只写 `ssePost` 的最小版本：

```js
const response = await fetch(url, {
	method: 'POST',
	headers: {
		'Content-Type': 'application/json',
		Accept: 'text/event-stream'
	},
	body: JSON.stringify(params)
})

const reader = response.body.getReader()
const decoder = new TextDecoder()

while (true) {
	const { done, value } = await reader.read()
	if (done) break
	console.log(decoder.decode(value, { stream: true }))
}
```

这一版先不解析 JSON，不接页面。

能在控制台看到后端一段一段推数据，就算成功。

这里要告诉学生：先看见流，再谈渲染。

### 18.2 第二步：加入 buffer 和 `data:` 解析

目标：解决流式数据半包问题。

加入：

```js
let buffer = ''
buffer += decoder.decode(value, { stream: true })
const lines = buffer.split('\n')
buffer = lines.pop() || ''
```

然后只处理 `data:` 行。

这一步学生会明白：网络分片不是按业务消息来的。

### 18.3 第三步：接入简历押题进度条

目标：让页面有可见效果。

先只处理：

```js
if (data.type === 'progress') {
	currentProgressStep.value = {
		progress: data.progress || 0,
		label: data.label || '处理中...',
		stage: data.stage || 'processing'
	}
}
```

这一步完成后，学生能看到进度条动起来。

### 18.4 第四步：接入模拟面试消息气泡

目标：实现 AI 文本流式渲染。

先只处理 `start` 和 `question`：

```js
interviewStore.updateLastMessage(content, 'interviewer')
```

让学生看到一个气泡里的文字不断变化。

然后再解释为什么不能每次 `addMessage`。

### 18.5 第五步：补状态机、错误、历史恢复和语音

目标：从 Demo 走向真实项目。

最后再加入：

```text
waiting 输入解锁
end 结束面试
error 错误提示
resultId 历史恢复
reference_answer 参考答案
SpeechSynthesis 语音播报
```

这样学生不会一开始就被完整代码吓住。

每一步都有可运行结果，也都对应一个真实工程问题。

---

## 第十九部分：本地运行和联调检查

好，讲完实现，我们说一下怎么联调。

首先确认环境。

当前前端项目主要版本是：

| 依赖 | 版本 |
| --- | --- |
| Nuxt | 4.0.3 |
| Vue | 3.5.18 |
| Pinia | 3.0.3 |
| @nuxt/ui | 4.1.0 |
| marked | 17.0.1 |
| axios | 1.11.0 |
| Node.js | 建议 20+ |

然后安装依赖：

```bash
pnpm install
```

启动前端：

```bash
pnpm dev
```

本地代理配置在：

```text
nuxt.config.js
```

你会看到：

```js
nitro: {
	devProxy: {
		'/dev-api/': {
			target: 'http://localhost:8888',
			changeOrigin: true,
			rewrite: (p) => p.replace(/^\/dev-api/, '')
		}
	}
}
```

也就是说，前端请求 `/dev-api/interview/mock/start`，会被代理到：

```text
http://localhost:8888/interview/mock/start
```

如果你本地后端不是 8888 端口，这里要改。

调 SSE 的时候，浏览器 Network 面板要重点看三件事。

第一，看请求头。

应该有：

```text
Accept: text/event-stream
Content-Type: application/json
Authorization: Bearer <token>
```

第二，看响应头。

后端应该返回：

```text
Content-Type: text/event-stream
```

第三，看响应内容是不是持续出现：

```text
data: {"type":"progress","progress":10,"label":"正在准备..."}

data: {"type":"progress","progress":30,"label":"正在分析简历..."}

data: {"type":"yati-complete","data":{...}}

data: [DONE]
```

如果你想用 curl 测试，可以这样写：

```bash
curl -N -X POST 'http://localhost:8888/interview/mock/start' \
  -H 'Accept: text/event-stream' \
  -H 'Content-Type: application/json' \
  -H 'Authorization: Bearer <你的 token>' \
  -d '{"interviewType":"special","company":"字节跳动","positionName":"前端开发工程师","jd":"负责 Web 前端开发"}'
```

这里的 `-N` 很重要。

它会关闭 curl 的缓冲，让你能实时看到服务端推过来的内容。

---

## 第二十部分：常见问题排查

学到这里，有些同学一定会遇到问题。我们提前说一下。

### 问题 1：页面一直显示 AI 思考中，没有内容

先看 Network。

如果请求根本没发出去，检查 `baseURL` 和登录态。

如果请求发出去了，但状态码是 401，检查 token。

因为 SSE 没走 `$api`，所以 token 要在调用时手动传：

```js
token: userStore.token
```

如果忘了传，普通接口可能都正常，只有 SSE 挂掉。

### 问题 2：后端明明在生成，但前端一直等到最后才显示

这个通常不是前端代码问题，而是后端或代理缓冲了。

检查后端是否真的按 SSE 返回：

```text
Content-Type: text/event-stream
Cache-Control: no-cache
Connection: keep-alive
```

如果中间有 Nginx，还要检查有没有开启响应缓冲。否则后端一点一点写，Nginx 可能攒到一大块再发给前端。

### 问题 3：JSON 解析报错

先看后端推的数据是不是标准格式：

```text
data: {"type":"progress","progress":10}
```

注意 `data:` 后面要是完整 JSON。

如果 JSON 被拆包，前端的 `buffer` 会处理。

但如果后端一条消息里面本身就是非法 JSON，比如少了右括号，那前端只能走 catch，把它当纯文本处理。

### 问题 4：页面出现很多重复气泡

看是不是用了 `addMessage` 处理面试官流式输出。

流式输出应该用：

```js
interviewStore.updateLastMessage(content, 'interviewer')
```

因为同一轮面试官输出要更新同一个气泡，而不是新增多个气泡。

### 问题 5：用户能在 AI 没说完时发送回答

检查 `canSendMessage`。

正确条件应该是：

```js
interviewStore.interviewStatus === 'in_progress' &&
(interviewStore.interviewEventType === 'waiting' ||
	interviewStore.interviewEventType === 'error')
```

也就是说，只有 waiting 或 error 状态允许发送。

### 问题 6：刷新页面后面试丢了

检查 URL 上有没有 `resultId`。

开始面试时必须执行：

```js
router.replace({
	query: { ...route.query, resultId: data.resultId }
})
```

然后刷新后通过 `getMockInterviewSessionHistoryAPI` 拉历史。

如果 URL 没有 `resultId`，前端就不知道要恢复哪场面试。

### 问题 7：语音播报重复朗读

检查是否计算了增量。

不要把完整 `content` 每次都丢给语音播报。

应该这样：

```js
const incrementalText = content.substring(
	lastInterviewerMessage.value.length
)
```

只朗读新增部分。

### 问题 8：离开页面后还在请求

理论上可以调用：

```js
sseController.value.close()
```

当前简历押题这里有一个特殊处理：页面卸载时没有主动断开，因为押题被拆成两段，作者希望用户即使跳转也不要轻易断掉后端任务。

这里没有绝对对错，要看业务。

如果你的业务是聊天流，页面离开就应该断。

如果你的业务是后台生成任务，页面离开后可能还希望后端继续跑。

这个要和产品逻辑一起决定。

---

## 第二十一部分：这套方案的优点和可以继续优化的地方

我们客观评价一下当前方案。

它的优点很明显。

第一，接口层封装清楚。

所有 SSE 都走 `ssePost`，业务接口只负责传 path。

第二，状态驱动 UI。

不管是进度条、对话气泡、输入框禁用，还是结束弹窗，都是根据响应式状态变化自动渲染。

第三，能覆盖真实业务。

它不只是一个 Demo。它处理了 token、错误、历史恢复、暂停、恢复、结束、参考答案、语音播报。

第四，POST SSE 比 `EventSource` 更适合当前业务。

因为面试场景要传复杂 body，不适合简单 GET。

当然，也有可以继续优化的地方。

第一个，`ssePost` 目前只处理 `data:` 行。

如果后端以后使用 `event:` 字段区分事件名，前端可以扩展解析器，支持 event name。

第二，`v-html="marked.parse(...)"` 建议增加 HTML 清洗。

尤其是如果 AI 输出里可能带 HTML，最好引入 DOMPurify 这类库。

第三，SSE 断线重连还可以增强。

现在网络断了会进入 error。后续可以设计自动重连，但要小心重复生成和幂等问题。

第四，`onComplete` 的使用可以更统一。

当前主要靠业务事件 `complete`、`end` 控制 UI，`onComplete` 没有在所有调用处使用。这个设计没问题，但团队里要约定清楚：到底以业务事件为准，还是以连接结束为准。

第五，简历押题页面卸载不关闭 SSE 是业务选择，但需要在团队文档里写明。

否则后面接手的人可能会以为这是遗漏。

---

## 总结

好，这节课我们就讲到这里。

我们今天不是泛泛地讲 SSE，而是完整拆了面试汪前端项目里的 SSE 渲染方案。

你要记住几个重点。

第一，SSE 在这个项目里有两条主链路。

一条是简历押题，用来驱动进度条和结果页。

一条是模拟面试，用来驱动对话气泡、输入框状态、参考答案和结束流程。

第二，SSE 不走 `$api`。

因为 `$api` 适合一次性 HTTP 响应，而 SSE 需要用 `fetch + ReadableStream` 逐块读取。

第三，`ssePost` 是底层通用能力。

它负责发 POST 请求、携带 token、读取 reader、用 buffer 处理半包、解析 `data:` 行，然后通过 `onMessage` 把数据交给业务层。

第四，页面层只做事件分发。

`progress` 更新进度条，`yati-complete` 展示押题结果，`question` 更新面试官气泡，`waiting` 解锁输入框，`reference_answer` 保存参考答案，`end` 结束面试。

第五，真正让 UI 稳定的是状态机。

`interviewStatus` 管整场面试生命周期，`interviewEventType` 管当前对话阶段。消息列表和参考答案放在 Pinia 里，组件根据这些状态自动渲染。

最后再强调一句：

流式渲染不是“读字符串”这么简单。

真实项目里，流式渲染一定要和业务状态、错误处理、历史恢复、权限鉴权、用户体验一起设计。

这套项目里的实现，就是一个很适合学习的实战案例。

好，我们下节课再见。
