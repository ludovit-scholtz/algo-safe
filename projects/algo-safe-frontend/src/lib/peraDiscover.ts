import { pera, PeraAdapter } from '@perawallet/use-wallet-pera'
import type { WalletAdapterConfig } from '@txnlab/use-wallet'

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
      await resumeSavedSession()
    }
  }
}

export const peraWithDiscover = (): WalletAdapterConfig => ({
  ...pera(),
  // Pera types its options without the index signature this field expects.
  Adapter: PeraDiscoverAdapter as unknown as WalletAdapterConfig['Adapter'],
})
