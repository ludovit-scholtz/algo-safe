import { AlgorandClient, microAlgo, prepareGroupForSending } from '@algorandfoundation/algokit-utils';
import algosdk from 'algosdk';
import {
  createAssetSafeTxn,
  getAlgoSafeContractVersion,
  getClient,
  MODERN_ABI_CONTRACT_HASHES,
  readSignerGroup,
  toSafeTxnGroup,
} from 'algo-safe';
import type { PaymentPayloadResult, PaymentRequirements, SchemeNetworkClient } from '@x402/core/types';
import type { ClientAvmSigner, ExactAvmPayloadV2 } from '@x402/avm';
import { findDefaultAsset, isTestnetNetwork } from '@x402/avm';

const TESTNET_ALGOD_URL = 'https://testnet-api.algonode.cloud';
const MAINNET_ALGOD_URL = 'https://mainnet-api.algonode.cloud';
const SECONDS_PER_ROUND = 2.8;
const MIN_VALIDITY_ROUNDS = 5;
const MAX_VALIDITY_ROUNDS = 200;
const DEFAULT_MAX_FEE = 20_000n;
const VALIDATE_METHOD = algosdk.ABIMethod.fromSignature(
  'validateTxn(uint64,byte[],uint64,uint64,uint64)(uint64,uint64,uint64,address)',
);
const ZERO_ADDRESS = algosdk.encodeAddress(new Uint8Array(32));

export type AlgoSafePaymentConfig = {
  /**
   * The safe that pays, and the signer group the payment is charged to. The signer must be a
   * member of the group, and the group must need only one approval.
   */
  safe: {
    appId: bigint;
    groupId: bigint;
    /**
     * The address holding the funds, when it is not the safe's own account but one rekeyed to it.
     * Set this for a safe that was upgraded: its funds stay at the first safe's address.
     */
    sender?: string;
  };
  /** Algod to use; defaults to a public node for the network being paid on. */
  algodUrl?: string;
  algodToken?: string;
  algodPort?: string;
  /** The most the signer pays in network fees for one payment, in microAlgo. Default: 20,000. */
  maxFee?: bigint;
};

/**
 * Pays an x402 quote from an Algo Safe: one call proposes the asset transfer and executes it.
 * A call to the safe's stateless validator app goes with it. That call only checks the transfer,
 * but one app call can reference just eight resources and the payment may need more.
 *
 * The safe and group come only from the buyer's own config, never from the seller's 402 response.
 */
export class AlgoSafeExactAvmScheme implements SchemeNetworkClient {
  readonly scheme = 'exact';
  // x402Client's default spend controls reject every asset the scheme does not recognise here.
  readonly findDefaultAsset = findDefaultAsset;

  constructor(
    private readonly signer: ClientAvmSigner,
    private readonly config: AlgoSafePaymentConfig,
  ) {}

  async createPaymentPayload(
    x402Version: number,
    paymentRequirements: PaymentRequirements,
  ): Promise<PaymentPayloadResult> {
    const algod = this.getAlgod(paymentRequirements.network);
    const { client, group, validatorAppId } = await this.openSafe(algod);
    const suggestedParams = await algod.getTransactionParams().do();
    // The validator call always costs the minimum fee; the payment call may use the rest.
    const validatorFee = microAlgo(suggestedParams.minFee);
    const maxFee = this.config.maxFee ?? DEFAULT_MAX_FEE;
    if (maxFee < 2n * validatorFee.microAlgo) {
      throw new Error(`maxFee ${maxFee} is below the network fee for two transactions.`);
    }
    const paymentMaxFee = microAlgo(maxFee - validatorFee.microAlgo);
    // A signed payment can be submitted until it expires, so it should not outlive the quote.
    const validityWindow = Math.min(
      Math.max(Math.ceil(paymentRequirements.maxTimeoutSeconds / SECONDS_PER_ROUND), MIN_VALIDITY_ROUNDS),
      MAX_VALIDITY_ROUNDS,
    );
    const transfer = createAssetSafeTxn({
      sender: this.config.safe.sender ?? ZERO_ADDRESS,
      xferAsset: parseAssetId(paymentRequirements.asset),
      assetReceiver: paymentRequirements.payTo,
      assetAmount: BigInt(paymentRequirements.amount),
      hasClose: 0n,
      assetCloseTo: ZERO_ADDRESS,
      note: `x402-safe-payment-v${x402Version}-${Date.now()}`,
    });

    const composer = client.algorand
      .newGroup()
      .addAppCallMethodCall(
        await client.params.proposeTransactionGroup({
          args: {
            groupId: this.config.safe.groupId,
            payload: toSafeTxnGroup([transfer]),
            expiryRound: suggestedParams.firstValid + BigInt(validityWindow),
            execute: true,
            ensureBudgetValue: 0n,
          },
          signer: algosdk.makeEmptyTransactionSigner(),
          validityWindow,
          maxFee: paymentMaxFee,
        }),
      )
      .addAppCallMethodCall({
        sender: algosdk.Address.fromString(this.signer.address),
        signer: algosdk.makeEmptyTransactionSigner(),
        appId: validatorAppId,
        method: VALIDATE_METHOD,
        args: [transfer.txType, transfer.data, group.allowedActions, group.adminPrivileges, group.groupType],
        validityWindow,
        maxFee: validatorFee,
      });

    // Simulates the group to fill in its resources and the exact fee for its inner transactions.
    // Throws if the payment would fail, or would cost more than maxFee.
    const prepared = await prepareGroupForSending(
      (await composer.build()).atc,
      algod,
      { populateAppCallResources: true, coverAppCallInnerTransactionFees: true },
      { maxFees: new Map([paymentMaxFee, validatorFee].entries()), suggestedParams },
    );
    const transactions = prepared.buildGroup().map(({ txn }) => txn.toByte());
    const signed = await this.signer.signTransactions(transactions);

    return {
      x402Version,
      payload: {
        paymentGroup: signed.map((txn) => {
          if (!txn) throw new Error('The signer did not sign the Algo Safe payment.');
          return Buffer.from(txn).toString('base64');
        }),
        paymentIndex: 0,
      } satisfies ExactAvmPayloadV2,
    };
  }

  private getAlgod(network: string): algosdk.Algodv2 {
    const defaultUrl = isTestnetNetwork(network) ? TESTNET_ALGOD_URL : MAINNET_ALGOD_URL;
    return new algosdk.Algodv2(this.config.algodToken ?? '', this.config.algodUrl ?? defaultUrl, this.config.algodPort);
  }

  private async openSafe(algod: algosdk.Algodv2) {
    const { appId, groupId } = this.config.safe;
    const version = await getAlgoSafeContractVersion(algod, appId);
    if (!MODERN_ABI_CONTRACT_HASHES.includes(version)) {
      throw new Error(`App ${appId} is not an Algo Safe this client can pay from. It needs contract v3.0.0 or later.`);
    }

    const algorand = AlgorandClient.fromClients({ algod });
    const client = algorand.client.getTypedAppClientById(getClient(version), {
      appId,
      // An Address object, not a string: algo-safe may load its own copy of algosdk, whose
      // addresses this copy would reject.
      defaultSender: algosdk.Address.fromString(this.signer.address),
    });
    const group = await readSignerGroup(client, groupId);
    if (!group) {
      throw new Error(`Safe ${appId} has no signer group ${groupId}.`);
    }
    if (group.threshold !== 1n) {
      throw new Error(`Group ${groupId} of safe ${appId} needs ${group.threshold} approvals; x402 payments need a group with threshold 1.`);
    }
    const validatorAppId = await client.state.global.validatorApp();
    if (!validatorAppId) {
      throw new Error(`Safe ${appId} has no validator app.`);
    }
    return { client, group, validatorAppId };
  }
}

function parseAssetId(asset: string): bigint {
  if (!/^\d+$/.test(asset)) {
    throw new Error(`Expected a numeric Algorand asset id, received "${asset}".`);
  }
  return BigInt(asset);
}
