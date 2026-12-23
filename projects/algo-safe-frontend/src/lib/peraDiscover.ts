import { pera, PeraAdapter } from '@perawallet/use-wallet-pera'
import type { State, WalletAdapterConfig } from '@txnlab/use-wallet'
import { isPeraDiscoverUserAgent } from './peraUserAgent'

const SHARED_SESSION_KEY = 'walletconnect'
const PARKED_SESSION_KEY = 'walletconnect-pera'
const PERA_SESSION_KEY = 'PeraWallet.WalletConnect'
const PERA_WALLET_KEY = 'PeraWallet.Wallet'

function readStored(key: string): { type?: string; accounts: string } {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null')
    return { type: value?.type, accounts: Array.isArray(value?.accounts) ? value.accounts.join() : '' }
  } catch {
    return { accounts: '' }
  }
}

/**
 * Moves the session of the previous adapter (@txnlab/use-wallet-pera) to where Pera now keeps it.
 *
 * Pera and Defly used to share the `walletconnect` key, parking Pera's session separately while
 * Defly used it. Pera's own migration claims whatever is in the shared key if the accounts match,
 * so with the same account in both wallets it would take Defly's session and log Defly out.
 *
 * Returns false when Pera has no session left to resume and the shared one is Defly's, or when Pera
 * is not connected at all; its leftover record is then cleared so a later connect cannot claim one.
 */
function preparePeraSession({ wallets, activeWallet }: State): boolean {
  const isConnected = !!wallets.pera
  const { type, accounts } = readStored(PERA_WALLET_KEY)
  if (type !== 'pera-wallet' || !accounts || localStorage.getItem(PERA_SESSION_KEY)) return isConnected
  if (!isConnected) {
    localStorage.removeItem(PERA_WALLET_KEY)
    return false
  }

  // Defly keeps its session in the shared key unless Pera took over, which parks it separately.
  // Its own `DeflyWallet.Wallet` record outlives a remote disconnect, so only the store is reliable.
  const sharedIsDefly =
    activeWallet === 'defly' || (activeWallet !== 'pera' && !!wallets.defly && !localStorage.getItem('walletconnect-defly'))
  const sharedMatches = readStored(SHARED_SESSION_KEY).accounts === accounts
  if (sharedMatches && !sharedIsDefly) return true

  const parked = localStorage.getItem(PARKED_SESSION_KEY)
  if (parked && readStored(PARKED_SESSION_KEY).accounts === accounts) {
    localStorage.setItem(PERA_SESSION_KEY, parked)
    localStorage.removeItem(PARKED_SESSION_KEY)
    return true
  }
  if (!sharedMatches) return true

  // Without its saved wallet Pera cannot claim the shared session, now or on a later connect.
  localStorage.removeItem(PERA_WALLET_KEY)
  return false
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
      const isConnected = !!this.store.getWalletState()
      const canResume = preparePeraSession(this.store.getState())
      if (isConnected && !canResume) {
        this.onDisconnect()
        return
      }
      const isFirstVisit = !isConnected && !this.store.getActiveWallet()
      if (isFirstVisit && isPeraDiscoverUserAgent(window.navigator.userAgent)) {
        try {
          await this.connect()
          return
        } catch (error) {
          this.logger.warn('Pera Discover auto-connect failed:', error)
        }
      }
      await resumeSavedSession()
    }
  }
}

export const peraWithDiscover = (): WalletAdapterConfig => ({
  ...pera(),
  // Pera types its options without the index signature this field expects.
  Adapter: PeraDiscoverAdapter as unknown as WalletAdapterConfig['Adapter'],
})
