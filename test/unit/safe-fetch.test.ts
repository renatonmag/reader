import { describe, expect, it } from 'vitest'
import { checkUrl, isPublicAddress } from '../../server/utils/ingest/safe-fetch'

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1', '127.255.0.1', '10.0.0.1', '172.16.5.4', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    '::ffff:a00:1', '64:ff9b::7f00:1', '2002:7f00:1::', '[::1]', '::127.0.0.1',
  ])('blocks %s', (ip) => expect(isPublicAddress(ip)).toBe(false))

  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('allows %s', (ip) =>
    expect(isPublicAddress(ip)).toBe(true),
  )

  it('rejects things that are not addresses', () => expect(isPublicAddress('example.com')).toBe(false))
})

describe('checkUrl', () => {
  const blocked = (u: string) => expect(() => checkUrl(new URL(u))).toThrow(expect.objectContaining({ code: 'blocked_address' }))
  it.each([
    'http://127.0.0.1:54322/',
    'http://localhost/',
    'http://[::1]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/',
    'http://2130706433/', // decimal 127.0.0.1
    'http://0177.0.0.1/', // octal
    'http://0x7f.1/',
    'http://foo.localhost/',
    'http://intranet/',
    'https://example.com:8443/',
  ])('blocks %s', blocked)

  it('allows public http(s) on 80/443', () => {
    expect(() => checkUrl(new URL('https://example.com/a'))).not.toThrow()
    expect(() => checkUrl(new URL('http://example.com:80/a'))).not.toThrow()
  })

  it('refuses other schemes and credentials', () => {
    for (const u of ['ftp://example.com/', 'file:///etc/passwd', 'https://user:pw@example.com/']) {
      expect(() => checkUrl(new URL(u))).toThrow(expect.objectContaining({ code: 'invalid_url' }))
    }
  })

  it('honours the test allow list only for its exact host:port', () => {
    expect(() => checkUrl(new URL('http://127.0.0.1:4801/x'))).not.toThrow()
    blocked('http://127.0.0.1:4802/x')
  })
})
