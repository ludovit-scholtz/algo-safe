---
description: Measure the compiled approval-program size against the AVM limit
---

Keep the approval program within **8192 bytes** (4 pages × 2048). Consensus v43 allows up to 16,384, but charges a surcharge above 8192.

After `pnpm build`, measure the **compiled bytecode** size (the `.teal` line count is not the limit — bytecode bytes are). LocalNet must be running (`algokit localnet start`).

Run from `projects/algo-safe-contracts/`:

```bash
python -c "
import urllib.request, json, base64
teal = open('smart_contracts/artifacts/algo_safe/AlgoSafe.approval.teal','rb').read()
req = urllib.request.Request('http://localhost:4001/v2/teal/compile', data=teal,
    headers={'X-Algo-API-Token':'a'*64, 'Content-Type':'text/plain'})
sz = len(base64.b64decode(json.load(urllib.request.urlopen(req))['result']))
print(f'compiled approval bytecode: {sz} bytes (limit 8192, margin {8192 - sz})')
"
```

If it's over (or close): the usual culprit is emitting large statically-sized code per case. Prefer **loops over the low-level `op.ITxnCreate` append setters** rather than enumerating tuple lengths for inner-transaction array fields (`appArgs`/`accounts`/`assets`/`apps`). See the "Contract authoring gotchas" section in `CLAUDE.md`.
