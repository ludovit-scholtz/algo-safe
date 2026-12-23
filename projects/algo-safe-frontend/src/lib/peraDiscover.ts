import { pera, PeraAdapter } from '@perawallet/use-wallet-pera'
import type { WalletAdapterConfig } from '@txnlab/use-wallet'

const SHARED_SESSION_KEY = 'walletconnect'
const PARKED_SESSION_KEY = 'walletconnect-pera'
const PERA_SESSION_KEY = 'PeraWallet.WalletConnect'
const PERA_WALLET_KEY = 'PeraWallet.Wallet'

function storedAccounts(key: string): string {
  try {
    const accounts: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')?.accounts
    return Array.isArray(accounts) ? accounts.join() : ''
  } catch {
    return ''
  }
}

/**
 * The previous adapter (@txnlab/use-wallet-pera) parked Pera's session under its own key while
 * another wallet was active. Pera only migrates the shared `walletconnect` key, so without this
 * those users would be logged out of Pera by the upgrade. As in Pera's own migration, a session is
 * Pera's only if its accounts match the saved wallet; a live shared session wins over a parked one,
 * unless the shared session is Defly's, which can hold the same account.
 */
function migrateParkedSession(activeWallet: string | null) {
  const parked = localStorage.getItem(PARKED_SESSION_KEY)
  const accounts = storedAccounts(PERA_WALLET_KEY)
  if (!parked || !accounts || localStorage.getItem(PERA_SESSION_KEY)) return
  // Defly keeps its session in the shared key unless Pera took over, which parks it separately.
  const sharedIsDefly =
    activeWallet === 'defly' ||
    (activeWallet !== 'pera' && !!localStorage.getItem('DeflyWallet.Wallet') && !localStorage.getItem('walletconnect-defly'))
  const sharedIsPera = !sharedIsDefly && storedAccounts(SHARED_SESSION_KEY) === accounts
  if (sharedIsPera || storedAccounts(PARKED_SESSION_KEY) !== accounts) return
  localStorage.setItem(PERA_SESSION_KEY, parked)
  localStorage.removeItem(PARKED_SESSION_KEY)
}

/**
 * Pera adapter that connects on first load inside the Pera app's Discover browser. The published
 * adapter only resumes saved sessions, so a Discover user would otherwise have to pick a wallet.
 * Connecting as part of `resumeSession` keeps the wallet manager "not ready" until it settles, so
 * the wallet picker cannot start a second, conflicting connection meanwhile.
 */
class PeraDiscoverAdapter extends PeraAdapter {
  constructor(params: ConstructorParameters<typeof PeraAdapter>[0]) {
    super(params)
    const resumeSavedSession = this.resumeSession
    this.resumeSession = async () => {
      const isFirstVisit = !this.store.getWalletState() && !this.store.getActiveWallet()
      if (isFirstVisit && window.navigator.userAgent.includes('pera')) {
        try {
          await this.connect()
          return
        } catch (error) {
          this.logger.warn('Pera Discover auto-connect failed:', error)
        }
      }
      if (this.store.getWalletState()) migrateParkedSession(this.store.getActiveWallet())
      await resumeSavedSession()
    }
  }
}

export const peraWithDiscover = (): WalletAdapterConfig => ({
  ...pera(),
  // Pera types its options without the index signature this field expects.
  Adapter: PeraDiscoverAdapter as unknown as WalletAdapterConfig['Adapter'],
})
