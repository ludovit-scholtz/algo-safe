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

  for (const { name, activeWallet, connected = ['pera', 'defly'], liveSession, parkedSession = true, expectedTopic, sharedAfter } of [
    { name: 'a session parked while Defly was active', activeWallet: 'defly', liveSession: false, expectedTopic: 'parked' },
    {
      name: "the parked session apart from Defly's live one for the same account",
      activeWallet: 'defly',
      liveSession: true,
      expectedTopic: 'parked',
      sharedAfter: 'live',
    },
    {
      name: "the parked session apart from Defly's while a third wallet is active",
      activeWallet: 'biatec',
      liveSession: true,
      expectedTopic: 'parked',
      sharedAfter: 'live',
    },
    {
      name: "Defly's live session when Pera has none left",
      activeWallet: 'defly',
      liveSession: true,
      parkedSession: false,
      expectedTopic: null,
      sharedAfter: 'live',
    },
    {
      name: "Defly's live session when only a leftover Pera record remains",
      activeWallet: 'defly',
      connected: ['defly'],
      liveSession: true,
      parkedSession: false,
      expectedTopic: null,
      sharedAfter: 'live',
    },
    {
      name: "Pera's live session when only a leftover Defly record remains",
      activeWallet: 'biatec',
      connected: ['pera'],
      liveSession: true,
      parkedSession: false,
      expectedTopic: 'live',
    },
    {
      name: 'the live session over a stale parked one',
      activeWallet: 'pera',
      connected: ['pera'],
      liveSession: true,
      expectedTopic: 'live',
    },
  ]) {
    test(`after replacing the old Pera adapter, keeps ${name}`, async ({ page }) => {
      const address = 'ZMFK2OI7ZBD2U27ISERZC4S6LKM6WMFJPZQ4MYNJDZ2VNBNMBA67RA22AA'
      await page.addInitScript(
        ({ address, activeWallet, connected, liveSession, parkedSession }) => {
          if (localStorage.getItem('seeded')) return
          const account = { name: 'Account 1', address }
          const wallet = { accounts: [account], activeAccount: account }
          const session = (handshakeTopic: string) =>
            JSON.stringify({
              connected: true,
              accounts: [address],
              chainId: 4160,
              bridge: 'https://bridge.invalid',
              key: '00'.repeat(32),
              clientId: 'client',
              clientMeta: null,
              peerId: 'peer',
              peerMeta: null,
              handshakeId: 1,
              handshakeTopic,
            })
          // A third wallet gets no session of its own: starting WalletConnect v2 in a fresh browser runs its
          // one-time storage move, which real users of that wallet are past and which sweeps these keys.
          const wallets = Object.fromEntries(connected.map((id) => [id, wallet]))
          localStorage.setItem('seeded', '1')
          localStorage.setItem(
            '@txnlab/use-wallet:v5',
            JSON.stringify({ wallets, activeWallet, activeNetwork: 'testnet', customNetworkConfigs: {} }),
          )
          localStorage.setItem('PeraWallet.Wallet', JSON.stringify({ type: 'pera-wallet', accounts: [address], selectedAccount: address }))
          if (activeWallet !== 'pera')
            localStorage.setItem(
              'DeflyWallet.Wallet',
              JSON.stringify({ type: 'defly-wallet', accounts: [address], selectedAccount: address }),
            )
          if (parkedSession) localStorage.setItem('walletconnect-pera', session('parked'))
          if (liveSession) localStorage.setItem('walletconnect', session('live'))
        },
        { address, activeWallet, connected, liveSession, parkedSession },
      )
      await page.goto('/')

      const peraSession = () => page.evaluate(() => localStorage.getItem('PeraWallet.WalletConnect') ?? '')
      if (expectedTopic) {
        await expect.poll(peraSession, { timeout: 15000 }).toContain(`"handshakeTopic":"${expectedTopic}"`)
      } else {
        await expect.poll(() => page.evaluate(() => localStorage.getItem('PeraWallet.Wallet')), { timeout: 15000 }).toBeNull()
      }
      await page.waitForTimeout(2000)
      const state = await page.evaluate(() => JSON.parse(localStorage.getItem('@txnlab/use-wallet:v5') ?? '{}'))
      expect(state.wallets.pera?.accounts[0].address).toBe(expectedTopic ? address : undefined)
      if (!expectedTopic) expect(await peraSession()).toBe('')
      if (sharedAfter) {
        const shared = await page.evaluate(() => localStorage.getItem('walletconnect') ?? '')
        expect(shared).toContain(`"handshakeTopic":"${sharedAfter}"`)
        expect(state.wallets.defly?.accounts[0].address).toBe(address)
      }
    })
  }

  test('does not auto-connect Pera in a normal browser', async ({ page }) => {
    await page.goto('/')
    // The picker only appears once every wallet has finished resuming, including Pera.
    await expect(page.getByRole('heading', { name: 'Choose chain and wallet' })).toBeVisible({ timeout: 15000 })
    await expect(page.locator('#pera-wallet-connect-modal-wrapper')).toHaveCount(0)
  })
})
