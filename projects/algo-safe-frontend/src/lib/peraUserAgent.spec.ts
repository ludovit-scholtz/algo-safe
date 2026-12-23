import { isPeraDiscoverUserAgent } from './peraUserAgent'

describe('isPeraDiscoverUserAgent', () => {
  it.each(['pera', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) pera/6.0', 'Mozilla/5.0 (Linux; Android 15) com.algorand.pera'])(
    'accepts %s',
    (userAgent) => expect(isPeraDiscoverUserAgent(userAgent)).toBe(true),
  )

  it.each([
    '',
    'Opera/9.80 (Windows NT 6.1; WOW64) Presto/2.12.388 Version/12.18',
    'Opera/9.80 (Android; Opera Mini/36.2/119.132; U; id) Presto/2.12.423 Version/12.16',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 OPR/106.0.0.0',
  ])('rejects %s', (userAgent) => expect(isPeraDiscoverUserAgent(userAgent)).toBe(false))
})
