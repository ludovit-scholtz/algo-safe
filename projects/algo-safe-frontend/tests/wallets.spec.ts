import { expect, test } from '@playwright/test'

// use-wallet v5: the unauthenticated Safe Selection page lists wallets from the
// adapter packages. Biatec is its own adapter (id "biatec"), not a WalletConnect skin.
test.describe('wallet picker (use-wallet v5)', () => {
  test('lists Pera, Defly, WalletConnect and Biatec on a browser chain', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Choose chain and wallet' })).toBeVisible({ timeout: 15000 })
    await page.locator('select:has(option[value="mainnet"])').selectOption('mainnet')

    for (const name of [/Pera/i, /Defly/i, /WalletConnect/i, /Biatec/i]) {
      await expect(page.getByRole('button', { name: new RegExp(`${name.source}.*Connect`, 'i') }).first()).toBeVisible()
    }
    await expect(page.getByText('Connect Biatec Wallet directly')).toBeVisible()
  })

  test('shows only KMD on localnet', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Choose chain and wallet' })).toBeVisible({ timeout: 15000 })
    const select = page.locator('select:has(option[value="mainnet"])')
    test.skip((await select.locator('option[value="localnet"]').count()) === 0, 'KMD wallet unavailable')
    await select.selectOption('localnet')
    await expect(page.getByText('Choose a LocalNet wallet')).toBeVisible()
    await expect(page.getByText('Connect Biatec Wallet directly')).toHaveCount(0)
  })

  test.describe('in the Pera Discover browser', () => {
    test.use({ userAgent: 'Mozilla/5.0 pera' })

    test('auto-connects Pera and holds back the wallet picker meanwhile', async ({ page }) => {
      await page.goto('/')
      // Outside the real app Pera's connect() falls back to its own modal, which shows it was called.
      await expect(page.locator('#pera-wallet-connect-modal-wrapper')).toHaveCount(1, { timeout: 15000 })
      await expect(page.getByRole('heading', { name: 'Choose chain and wallet' })).toHaveCount(0)
    })
  })

  test('keeps a Pera session the previous adapter parked while Defly was active', async ({ page }) => {
    const address = 'ZMFK2OI7ZBD2U27ISERZC4S6LKM6WMFJPZQ4MYNJDZ2VNBNMBA67RA22AA'
    await page.addInitScript((addr) => {
      if (localStorage.getItem('seeded')) return
      const wallet = { accounts: [{ name: 'Account 1', address: addr }], activeAccount: { name: 'Account 1', address: addr } }
      const session = {
        connected: true,
        accounts: [addr],
        chainId: 4160,
        bridge: 'https://bridge.invalid',
        key: '00'.repeat(32),
        clientId: 'client',
        clientMeta: null,
        peerId: 'peer',
        peerMeta: null,
        handshakeId: 1,
        handshakeTopic: 'topic',
      }
      localStorage.setItem('seeded', '1')
      localStorage.setItem(
        '@txnlab/use-wallet:v5',
        JSON.stringify({ wallets: { pera: wallet, defly: wallet }, activeWallet: 'defly', activeNetwork: 'testnet', customNetworkConfigs: {} }),
      )
      localStorage.setItem('PeraWallet.Wallet', JSON.stringify({ type: 'pera-wallet', accounts: [addr], selectedAccount: addr }))
      localStorage.setItem('walletconnect-pera', JSON.stringify(session))
    }, address)
    await page.goto('/')

    await expect.poll(() => page.evaluate(() => localStorage.getItem('PeraWallet.WalletConnect')), { timeout: 15000 }).toContain(address)
    await page.waitForTimeout(2000)
    const state = await page.evaluate(() => JSON.parse(localStorage.getItem('@txnlab/use-wallet:v5') ?? '{}'))
    expect(state.wallets.pera?.accounts[0].address).toBe(address)
  })

  test('does not auto-connect Pera in a normal browser', async ({ page }) => {
    await page.goto('/')
    // The picker only appears once every wallet has finished resuming, including Pera.
    await expect(page.getByRole('heading', { name: 'Choose chain and wallet' })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#pera-wallet-connect-modal-wrapper')).toHaveCount(0)
  })
})
