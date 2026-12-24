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
const VALIDITY_WINDOW = 200;
const DEFAULT_MAX_FEE = 20_000n;
const ZERO_ADDRESS = algosdk.encodeAddress(new Uint8Array(32));

export type AlgoSafePaymentConfig = {
  /**
   * The safe that pays, and the signer group the payment is charged to. The signer must be a
   * member of the group, and the group must need only one approval.
   */
  safe: { appId: bigint; groupId: bigint };
  /** Algod to use; defaults to a public node for the network being paid on. */
  algodUrl?: string;
  algodToken?: string;
  algodPort?: string;
  /** The most the signer pays in network fees for one payment, in microAlgo. Default: 20,000. */
  maxFee?: bigint;
};

/**
 * Pays an x402 quote from an Algo Safe: one call proposes the asset transfer and executes it.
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
    const client = await this.getSafeClient(algod);
    const suggestedParams = await algod.getTransactionParams().do();
    const maxFee = microAlgo(this.config.maxFee ?? DEFAULT_MAX_FEE);

    const assetId = parseAssetId(paymentRequirements.asset);

    const group = client.algorand.newGroup().addAppCallMethodCall(
      await client.params.proposeTransactionGroup({
        args: {
          groupId: this.config.safe.groupId,
          payload: toSafeTxnGroup([
            createAssetSafeTxn({
              sender: ZERO_ADDRESS,
              xferAsset: assetId,
              assetReceiver: paymentRequirements.payTo,
              assetAmount: BigInt(paymentRequirements.amount),
              hasClose: 0n,
              assetCloseTo: ZERO_ADDRESS,
              note: `x402-safe-payment-v${x402Version}-${Date.now()}`,
            }),
          ]),
          expiryRound: suggestedParams.firstValid + BigInt(VALIDITY_WINDOW),
          execute: true,
          ensureBudgetValue: 0n,
        },
        // Together with the validator app and five boxes these use all eight references of one call.
        // Named here because automatic population would also list the safe's own account.
        accountReferences: [paymentRequirements.payTo],
        assetReferences: [assetId],
        signer: algosdk.makeEmptyTransactionSigner(),
        validityWindow: VALIDITY_WINDOW,
        maxFee,
      }),
    );

    // Simulates the call to fill in its resources and the exact fee for its inner transactions.
    // Throws if the payment would fail, or would cost more than maxFee.
    const prepared = await prepareGroupForSending(
      (await group.build()).atc,
      algod,
      { populateAppCallResources: true, coverAppCallInnerTransactionFees: true },
      { maxFees: new Map([[0, maxFee]]), suggestedParams },
    );
    const transactions = prepared.buildGroup().map(({ txn }) => txn.toByte());
    const signed = await this.signer.signTransactions(transactions, [0]);
    if (!signed[0]) {
      throw new Error('The signer did not sign the Algo Safe payment.');
    }

    return {
      x402Version,
      payload: {
        paymentGroup: [Buffer.from(signed[0]).toString('base64')],
        paymentIndex: 0,
      } satisfies ExactAvmPayloadV2,
    };
  }

  private getAlgod(network: string): algosdk.Algodv2 {
    const defaultUrl = isTestnetNetwork(network) ? TESTNET_ALGOD_URL : MAINNET_ALGOD_URL;
    return new algosdk.Algodv2(this.config.algodToken ?? '', this.config.algodUrl ?? defaultUrl, this.config.algodPort);
  }

  private async getSafeClient(algod: algosdk.Algodv2) {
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
    return client;
  }
}

function parseAssetId(asset: string): bigint {
  if (!/^\d+$/.test(asset)) {
    throw new Error(`Expected a numeric Algorand asset id, received "${asset}".`);
  }
  return BigInt(asset);
}
