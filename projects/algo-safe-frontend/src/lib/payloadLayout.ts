import {
  createAssetSafeTxn,
  createPaymentSafeTxn,
  decodeAssetTxn,
  decodePaymentTxn,
  hasFlatPayloads,
  hasSenderlessPayloads,
  toSafeTxnTuple,
  TX_ASSET,
  TX_PAYMENT,
  TX_REKEY,
  ZERO_ADDR,
} from 'algo-safe'
import algosdk from 'algosdk'
import i18n from '../i18n/instance'

// Contracts before v1.5.0 had no `sender` field in payments and asset transfers. Which layout applies depends only
// on the contract version: a crafted note can make a payload valid in both, so never guess from the bytes.
const PAYMENT_CODEC = algosdk.ABIType.from('(address,uint64,uint64,address,string)')
const ASSET_CODEC = algosdk.ABIType.from('(uint64,address,uint64,uint64,address,string)')

type EnvelopeTuple = [txType: bigint, data: Uint8Array]

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((byte, index) => byte === b[index])

/** Turns an entry read from a contract before v1.5.0 into the current layout. */
export function addMissingSender([txType, rawData]: EnvelopeTuple): EnvelopeTuple {
  if (txType !== TX_PAYMENT && txType !== TX_ASSET) return [txType, rawData]
  const data = Uint8Array.from(rawData)
  const codec = txType === TX_PAYMENT ? PAYMENT_CODEC : ASSET_CODEC
  const fields = codec.decode(data) as algosdk.ABIValue[]
  if (!sameBytes(codec.encode(fields), data)) throw new Error('Unexpected payload encoding')
  if (txType === TX_PAYMENT) {
    const [receiver, amount, hasClose, closeRemainderTo, note] = fields as [string, bigint, bigint, string, string]
    return toSafeTxnTuple(createPaymentSafeTxn({ sender: ZERO_ADDR, receiver, amount, hasClose, closeRemainderTo, note }))
  }
  const [xferAsset, assetReceiver, assetAmount, hasClose, assetCloseTo, note] = fields as [bigint, string, bigint, bigint, string, string]
  return toSafeTxnTuple(createAssetSafeTxn({ sender: ZERO_ADDR, xferAsset, assetReceiver, assetAmount, hasClose, assetCloseTo, note }))
}

function removeSender([txType, data]: EnvelopeTuple, safeAddress: string): EnvelopeTuple {
  // The contract accepts the proposal, but can never execute it.
  if (txType === TX_REKEY) throw new Error(i18n.t('proposals:service.errors.versionUnsupported') as string)
  if (txType !== TX_PAYMENT && txType !== TX_ASSET) return [txType, data]
  const txn = txType === TX_PAYMENT ? decodePaymentTxn(data) : decodeAssetTxn(data)
  // The contract would spend from the safe instead.
  if (txn.sender !== ZERO_ADDR && txn.sender !== safeAddress)
    throw new Error(i18n.t('proposals:service.errors.senderUnsupported') as string)
  return 'receiver' in txn
    ? [txType, PAYMENT_CODEC.encode([txn.receiver, txn.amount, txn.hasClose, txn.closeRemainderTo, txn.note])]
    : [txType, ASSET_CODEC.encode([txn.xferAsset, txn.assetReceiver, txn.assetAmount, txn.hasClose, txn.assetCloseTo, txn.note])]
}

/** Our builders always write the current layout; contracts before v1.5.0 would misread it. */
export function payloadForVersion(payload: readonly unknown[], version: string | undefined, safeAddress: string): readonly unknown[] {
  if (hasFlatPayloads(version)) throw new Error(i18n.t('proposals:service.errors.versionUnsupported') as string)
  return hasSenderlessPayloads(version) ? payload.map((entry) => removeSender(entry as EnvelopeTuple, safeAddress)) : payload
}
