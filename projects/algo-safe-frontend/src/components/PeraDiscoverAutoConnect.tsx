import { useWallet } from '@txnlab/use-wallet-react'
import { useEffect, useRef } from 'react'

/**
 * Connects Pera on first load inside the Pera app's Discover browser. The adapter published by
 * Pera only resumes saved sessions, so without this a Discover user would have to pick a wallet.
 * Runs at most once per page load, so logging out does not immediately reconnect.
 */
export function PeraDiscoverAutoConnect() {
  const { availableWallets, activeWallet, isReady } = useWallet()
  const handled = useRef(false)
  const pera = availableWallets.find((wallet) => wallet.id === 'pera')

  useEffect(() => {
    if (!isReady || handled.current || !window.navigator.userAgent.includes('pera')) return
    if (activeWallet || pera?.isConnected) {
      handled.current = true
      return
    }
    if (!pera) return

    handled.current = true
    // A failed or dismissed attempt just leaves the user on the normal wallet picker.
    pera.connect().catch(() => undefined)
  }, [activeWallet, isReady, pera])

  return null
}
