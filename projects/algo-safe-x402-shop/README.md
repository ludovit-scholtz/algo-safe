# algo-safe-x402-shop

An x402 payment-gated weather API — the "shop" an AI agent pays via the x402
protocol. Returns HTTP 402 with Algorand payment requirements and delivers
weather only after a USDC payment settles on Algorand testnet (via the
goplausible facilitator). Adapted from the `camohe90/x402` hackathon template.

## Endpoints

| Method | Path        | Price        | Notes              |
| ------ | ----------- | ------------ | ------------------ |
| GET    | `/health`   | free         | status + catalog   |
| GET    | `/`         | free         | service metadata   |
| GET    | `/weather`  | $0.001 USDC  | current conditions |
| GET    | `/forecast` | $0.005 USDC  | 7-day forecast     |
| POST   | `/analyze`  | $0.002 USDC  | example POST route |

## Run

```bash
cp .env.example .env          # then set SELLER_ADDRESS to a testnet address
npm install
npm run dev                   # tsx server on http://localhost:4021
```

## Network IDs (upgrade note)

Since `@x402/*` 2.35 the Algorand network ID is the CAIP-2 form, truncated to 32
characters (testnet: `algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe`). Older releases
used the full genesis hash, and the two do not match. Upgrade the shop, the
client and a self-hosted facilitator together; a buyer or facilitator that only
knows the old ID is rejected. The default goplausible facilitator accepts both.

## Verify (no funds — gating check)

```bash
curl -s http://localhost:4021/health           # -> 200 JSON
curl -s -i http://localhost:4021/weather        # -> HTTP/1.1 402, PAYMENT-REQUIRED header
```

A `402` carrying payment requirements (scheme `exact`, Algorand testnet,
`payTo`, price) confirms the shop is correctly gated.

Verified (gating check A): /health 200, /weather 402 with payment requirements on 2026-06-06.

## Verify (full on-chain loop — needs testnet funds)

Use the reference template's bundled buyer with an account funded with testnet
ALGO (fees) + testnet USDC (ASA `10458941`). Faucets: ALGO
`bank.testnet.algorand.network`, USDC `faucet.circle.com` (select Algorand
Testnet). Expect `402 -> sign -> settle -> 200 + weather`, with the txid in
`logs/payments.jsonl`.

Verified (full loop B) on 2026-06-06: an autonomous buyer paid for `GET /weather`
and received the data with no human in the loop. On-chain settlement
`UUWE7A3LHCFQAUCKBAEYCUDGWXMIPJ5QXCKI3SXGR5C2LHRFOAPA` — an `axfer` of USDC
(ASA `10458941`), amount `1000` micro (=$0.001), confirmed round `64103285` on
Algorand testnet. Buyer USDC 20 -> 19.999, seller USDC 0 -> 0.001.
Explorer: https://lora.algokit.io/testnet/tx/UUWE7A3LHCFQAUCKBAEYCUDGWXMIPJ5QXCKI3SXGR5C2LHRFOAPA
