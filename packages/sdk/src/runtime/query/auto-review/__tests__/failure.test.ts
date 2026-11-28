import { describe, expect, it } from 'vitest'

import { checkFailureDetail } from '../failure.js'

describe('checkFailureDetail scrubs credential shapes with no vendor prefix', () => {
	it.each([
		[
			'a query api_key',
			'https://api.x.com/v1?api_key=abc123SECRETvalue9999&x=1',
			'abc123SECRETvalue9999',
		],
		['URL userinfo', 'https://user:p4ssw0rdsecret@host.example/v1', 'p4ssw0rdsecret'],
		['an x-api-key header', 'header x-api-key: mysecretkeyvalue12345', 'mysecretkeyvalue12345'],
		[
			'key and access_token params',
			'https://host/path?key=AbCdEf1234567890&access_token=zzzz1234567890yy',
			'AbCdEf1234567890',
		],
		[
			'an access_token param',
			'https://host/path?key=AbCdEf1234567890&access_token=zzzz1234567890yy',
			'zzzz1234567890yy',
		],
		['a secret pair', 'secret: hunter2hunter2', 'hunter2hunter2'],
		['a cookie pair', 'session cookie=abcdef1234567890abcdef', 'abcdef1234567890abcdef'],
	])('%s', (_name, input, secret) => {
		expect(checkFailureDetail(new Error(input))).not.toContain(secret)
	})

	it('keeps plain wording', () => {
		expect(checkFailureDetail(new Error('model gpt-x does not support this request'))).toBe(
			'model gpt-x does not support this request',
		)
	})
})
