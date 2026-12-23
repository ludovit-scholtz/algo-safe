/**
 * True inside the Pera app's Discover browser. Pera's own adapter looks for `pera` anywhere in the
 * user agent, which also matches "Opera", so that one word is excluded.
 */
export function isPeraDiscoverUserAgent(userAgent: string): boolean {
  return /(^|[^Oo])pera/.test(userAgent)
}
