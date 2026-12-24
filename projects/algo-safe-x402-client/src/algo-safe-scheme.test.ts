// Needs LocalNet: algokit localnet start
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { algo, AlgorandClient } from '@algorandfoundation/algokit-utils';
import { ALGORAND_TESTNET_CAIP2, toClientAvmSigner } from '@x402/avm';
import type { PaymentRequirements } from '@x402/core/types';
import algosdk from 'algosdk';
import {
  ACT_AXFER,
  AlgoSafeFactory,
  createAssetSafeTxn,
  deployValidator,
  FAR_EXPIRY,
  GT_STANDARD,
  PRIV_ALL,
  toSafeTxnGroup,
} from 'algo-safe';
import { AlgoSafeExactAvmScheme, type AlgoSafePaymentConfig } from './algo-safe-scheme.js';

const ZERO_ADDRESS = algosdk.encodeAddress(new Uint8Array(32));
const algorand = AlgorandClient.defaultLocalNet();
const algod = algorand.client.algod;
let safeAppId: bigint;
let assetId: bigint;
let payTo: string;
let agent: algosdk.Account;

const newAccount = async () => {
  const account = algorand.account.random();
  await algorand.account.ensureFundedFromEnvironment(account, algo(20));
  return account;
};
const requirements = (amount: string) =>
  ({ scheme: 'exact', network: ALGORAND_TESTNET_CAIP2, asset: assetId.toString(), amount, payTo, maxTimeoutSeconds: 60, extra: {} }) as PaymentRequirements;
const pay = (amount: string, config: Partial<AlgoSafePaymentConfig> = {}) =>
  new AlgoSafeExactAvmScheme(toClientAvmSigner(Buffer.from(agent.sk).toString('base64')), {
    safe: { appId: safeAppId, groupId: 1n },
    algodUrl: 'http://localhost',
    algodPort: '4001',
    algodToken: 'a'.repeat(64),
    ...config,
  }).createPaymentPayload(2, requirements(amount));
const paidOut = async () => (await algorand.asset.getAccountInformation(payTo, assetId)).balance;

before(async () => {
  const [deployer, receiver] = await Promise.all([newAccount(), newAccount()]);
  agent = algosdk.generateAccount();
  payTo = receiver.addr.toString();
  await algorand.send.payment({ sender: deployer.addr, receiver: agent.addr, amount: algo(2) });
  const signer = deployer.signer;
  const validatorAppId = await deployValidator({ algodClient: algod, sender: deployer.addr.toString(), signer });
  const factory = algorand.client.getTypedAppFactory(AlgoSafeFactory, { defaultSender: deployer.addr, defaultSigner: signer });
  const { appClient } = await factory.send.create.createApplication({ args: { name: 'x402', validatorAppId } });
  safeAppId = appClient.appId;
  await algorand.send.payment({ sender: deployer.addr, receiver: appClient.appAddress.toString(), amount: algo(5) });
  const group = (threshold: bigint, name: string) =>
    appClient.send.bootstrapGroup({
      args: {
        seed: {
          name,
          threshold,
          adminPrivileges: PRIV_ALL,
          allowedActions: ACT_AXFER,
          limitAssetId: 0n,
          dailyLimit: 0n,
          monthlyLimit: 0n,
          cooldownRounds: 0n,
          groupType: GT_STANDARD,
        },
        members: [
          [agent.addr.toString(), 1n, 'agent'],
          [deployer.addr.toString(), 1n, 'admin'],
        ],
        ensureBudgetValue: 0n,
      },
      populateAppCallResources: true,
    });
  await group(1n, 'Agent');
  await group(2n, 'Two approvals');
  await appClient.send.finalizeBootstrap({ args: {} });

  ({ assetId } = await algorand.send.assetCreate({ sender: deployer.addr, total: 1_000_000n }));
  await algorand.send.assetOptIn({ sender: receiver.addr, assetId });
  // Opt the safe in through a proposal of its own.
  await appClient.send.proposeTransactionGroup({
    args: {
      groupId: 1n,
      payload: toSafeTxnGroup([
        createAssetSafeTxn({
          sender: ZERO_ADDRESS,
          xferAsset: assetId,
          assetReceiver: appClient.appAddress.toString(),
          assetAmount: 0n,
          hasClose: 0n,
          assetCloseTo: ZERO_ADDRESS,
          note: '',
        }),
      ]),
      expiryRound: FAR_EXPIRY,
      execute: true,
      ensureBudgetValue: 0n,
    },
    populateAppCallResources: true,
    staticFee: algo(0.02),
  });
  await algorand.send.assetTransfer({ sender: deployer.addr, receiver: appClient.appAddress.toString(), assetId, amount: 1000n });
});

test('pays from a current safe with one signed call and a small fee', async () => {
  const { payload } = await pay('250');
  const { paymentGroup, paymentIndex } = payload as { paymentGroup: string[]; paymentIndex: number };
  assert.equal(paymentGroup.length, 1);
  assert.equal(paymentIndex, 0);

  const bytes = Buffer.from(paymentGroup[0], 'base64');
  const { txn } = algosdk.decodeSignedTransaction(bytes);
  assert.equal(txn.sender.toString(), agent.addr.toString());
  assert.ok(txn.fee >= 3000n && txn.fee <= 10_000n, `fee was ${txn.fee}`);

  const { txid } = await algod.sendRawTransaction(bytes).do();
  await algosdk.waitForConfirmation(algod, txid, 4);
  assert.equal(await paidOut(), 250n);
});

test('refuses to build a payment that would fail or cost too much', async () => {
  const before = await paidOut();
  await assert.rejects(pay('100000'), /underflow|balance/i);
  await assert.rejects(pay('1', { maxFee: 1000n }), /fee/i);
  await assert.rejects(pay('1', { safe: { appId: safeAppId, groupId: 2n } }), /threshold 1/);
  await assert.rejects(pay('1', { safe: { appId: safeAppId, groupId: 9n } }), /no signer group 9/);
  await assert.rejects(pay('1', { safe: { appId: BigInt(assetId), groupId: 1n } }));
  assert.equal(await paidOut(), before);
});
