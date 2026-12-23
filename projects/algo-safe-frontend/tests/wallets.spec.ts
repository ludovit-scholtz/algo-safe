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

  for (const { browserName, userAgent, attempts } of [
    { browserName: 'the Pera Discover browser', userAgent: 'Mozilla/5.0 pera', attempts: 1 },
    { browserName: 'a normal browser', userAgent: 'Mozilla/5.0', attempts: 0 },
  ]) {
    test.describe(`in ${browserName}`, () => {
      test.use({ userAgent })

      test(`${attempts ? 'auto-connects' : 'does not auto-connect'} Pera`, async ({ page }) => {
        await page.goto('/')
        await page.locator('select:has(option[value="mainnet"])').selectOption('mainnet')
        await expect(page.getByRole('button', { name: /Pera.*Connect/i }).first()).toBeVisible({ timeout: 15000 })
        // Outside the real app Pera's connect() falls back to its own modal, which shows it was called.
        if (!attempts) await page.waitForTimeout(3000)
        await expect(page.locator('#pera-wallet-connect-modal-wrapper')).toHaveCount(attempts, { timeout: 15000 })
      })
    })
  }
})
