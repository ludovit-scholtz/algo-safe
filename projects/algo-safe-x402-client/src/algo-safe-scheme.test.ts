// Needs LocalNet: algokit localnet start
import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { algo, AlgorandClient } from '@algorandfoundation/algokit-utils';
import { ALGORAND_TESTNET_CAIP2, toClientAvmSigner } from '@x402/avm';
import type { PaymentRequirements } from '@x402/core/types';
import algosdk from 'algosdk';
import {
  ACT_AXFER,
  ADM_SET_GUARD,
  AlgoSafeFactory,
  createAdminChange,
  createAssetSafeTxn,
  deployValidator,
  FAR_EXPIRY,
  GT_CUSTODIAN,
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
let treasury: string;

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
  const [deployer, receiver, external] = await Promise.all([newAccount(), newAccount(), newAccount()]);
  agent = algosdk.generateAccount();
  payTo = receiver.addr.toString();
  treasury = external.addr.toString();
  ({ assetId } = await algorand.send.assetCreate({ sender: deployer.addr, total: 1_000_000n }));
  for (const account of [receiver, external]) await algorand.send.assetOptIn({ sender: account.addr, assetId });
  await algorand.send.payment({ sender: deployer.addr, receiver: agent.addr, amount: algo(2) });
  const signer = deployer.signer;
  const validatorAppId = await deployValidator({ algodClient: algod, sender: deployer.addr.toString(), signer });
  const factory = algorand.client.getTypedAppFactory(AlgoSafeFactory, { defaultSender: deployer.addr, defaultSigner: signer });
  const { appClient } = await factory.send.create.createApplication({ args: { name: 'x402', validatorAppId } });
  safeAppId = appClient.appId;
  await algorand.send.payment({ sender: deployer.addr, receiver: appClient.appAddress.toString(), amount: algo(5) });
  const group = (name: string, overrides: { threshold?: bigint; adminPrivileges?: bigint; groupType?: bigint } = {}) =>
    appClient.send.bootstrapGroup({
      args: {
        seed: {
          name,
          threshold: 1n,
          adminPrivileges: PRIV_ALL,
          allowedActions: ACT_AXFER,
          limitAssetId: assetId,
          dailyLimit: 400n,
          monthlyLimit: 500n,
          cooldownRounds: 0n,
          groupType: GT_STANDARD,
          ...overrides,
        },
        members: [
          [agent.addr.toString(), 1n, 'agent'],
          [deployer.addr.toString(), 1n, 'admin'],
        ],
        ensureBudgetValue: 0n,
      },
      populateAppCallResources: true,
    });
  await group('Agent');
  await group('Two approvals', { threshold: 2n });
  await group('Protocol', { adminPrivileges: 0n, groupType: GT_CUSTODIAN });
  await appClient.send.finalizeBootstrap({ args: {} });
  const { return: guardProposal } = await appClient.send.proposeAdminChange({
    args: {
      groupId: 1n,
      change: createAdminChange({ changeType: ADM_SET_GUARD, targetGroupId: 3n, limitAssetId: assetId, guardAmount: 60n }),
      expiryRound: FAR_EXPIRY,
      ensureBudgetValue: 0n,
    },
    populateAppCallResources: true,
  });
  await appClient.send.executeProposal({
    args: { proposalId: guardProposal!, ensureBudgetValue: 0n },
    populateAppCallResources: true,
    staticFee: algo(0.02),
  });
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
  // An account rekeyed to the safe, like the first safe's account after an upgrade.
  await algorand.send.assetTransfer({ sender: deployer.addr, receiver: treasury, assetId, amount: 70n });
  await algorand.send.payment({
    sender: external.addr,
    receiver: external.addr,
    amount: algo(0),
    rekeyTo: appClient.appAddress.toString(),
  });
});

const submit = async ({ payload }: Awaited<ReturnType<typeof pay>>) => {
  const { paymentGroup, paymentIndex } = payload as { paymentGroup: string[]; paymentIndex: number };
  const signed = paymentGroup.map((txn) => Buffer.from(txn, 'base64'));
  const { txid } = await algod.sendRawTransaction(signed).do();
  await algosdk.waitForConfirmation(algod, txid, 4);
  return { txns: signed.map((bytes) => algosdk.decodeSignedTransaction(bytes).txn), sizes: signed.map((bytes) => bytes.length), paymentIndex };
};

test('pays within a spending limit for a small fee', async () => {
  const { txns, paymentIndex } = await submit(await pay('250'));
  assert.equal(await paidOut(), 250n);
  assert.equal(txns[paymentIndex].applicationCall?.appIndex, safeAppId);
  const fees = txns.reduce((sum, txn) => sum + txn.fee, 0n);
  assert.ok(fees <= 10_000n, `fees were ${fees}`);
  // The quote is good for 60 seconds, so the payment must not stay valid much longer.
  for (const txn of txns) assert.ok(txn.lastValid - txn.firstValid <= 25n);

  // One more than the daily limit leaves; exactly what is left still works.
  await assert.rejects(pay('151'), /logic eval error/);
  await pay('150');
});

test('pays from a custodian group and from an account rekeyed to the safe', async () => {
  const before = await paidOut();
  await submit(await pay('60', { safe: { appId: safeAppId, groupId: 3n } }));
  await submit(await pay('70', { safe: { appId: safeAppId, groupId: 1n, sender: treasury } }));
  assert.equal((await paidOut()) - before, 130n);
  assert.equal((await algorand.asset.getAccountInformation(treasury, assetId)).balance, 0n);
});

test('pays while the network charges congestion fees', async () => {
  // LocalNet never charges by size, so claim that it does.
  const { getTransactionParams } = algosdk.Algodv2.prototype;
  algosdk.Algodv2.prototype.getTransactionParams = function () {
    const request = getTransactionParams.call(this);
    const send = request.do.bind(request);
    request.do = async () => ({ ...(await send()), fee: 5n });
    return request;
  };
  try {
    const { txns, sizes } = await submit(await pay('1'));
    // The payment call also covers its two inner transactions.
    const innerFees = [2000n, 0n];
    txns.forEach((txn, index) => {
      const required = 5n * BigInt(sizes[index]) + innerFees[index];
      assert.ok(txn.fee >= required, `fee ${txn.fee} is below ${required}`);
    });
  } finally {
    algosdk.Algodv2.prototype.getTransactionParams = getTransactionParams;
  }
});

test('refuses to build a payment that would fail or cost too much', async () => {
  const before = await paidOut();
  await assert.rejects(pay('1', { safe: { appId: safeAppId, groupId: 1n, sender: treasury } }), /underflow|balance/i);
  await assert.rejects(pay('1', { maxFee: 1999n }), /fee/i);
  await assert.rejects(pay('1', { maxFee: 3500n }), /more than the maxFee/);
  await assert.rejects(pay('1', { safe: { appId: safeAppId, groupId: 2n } }), /threshold 1/);
  await assert.rejects(pay('1', { safe: { appId: safeAppId, groupId: 9n } }), /no signer group 9/);
  await assert.rejects(pay('1', { safe: { appId: BigInt(assetId), groupId: 1n } }));
  assert.equal(await paidOut(), before);
});
