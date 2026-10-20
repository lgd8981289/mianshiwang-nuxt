/**
 * 生成微信扫码登录二维码
 * @returns {Promise}
 */
export const generateWechatQRCodeAPI = ($api) => {
	return $api('/wechat/qrcode', {
		method: 'post'
	})
}

/** 生成公众号登录口令，与简历汪使用同一套微信身份。 */
export const generateWechatLoginCodeAPI = ($api) => {
	return $api('/wechat/login-code', {
		method: 'POST',
		body: {}
	})
}

/**
 * 检查微信扫码状态
 * @param {string} qrCodeId 二维码ID
 * @returns {Promise}
 */
export const checkWechatQRCodeStatusAPI = ($api, qrCodeId) => {
	return $api(`/wechat/check-qr-status?id=${encodeURIComponent(qrCodeId)}`, {
		method: 'GET'
	})
}

/**
 * 本地测试登录接口
 */
export const testLogin = ($api) => {
	return $api('/wechat/test-login')
}
