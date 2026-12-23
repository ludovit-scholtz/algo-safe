import { AlgorandClient } from '@algorandfoundation/algokit-utils'
import { ADM_ADD_REKEYED_ADDR, getClient } from 'algo-safe'
import algosdk from 'algosdk'
import { adminChangeArgs } from './adminChange'

const SENDER = algosdk.getApplicationAddress(1).toString()
const MEMBER = algosdk.getApplicationAddress(2).toString()

// One deployed version per proposeAdminChange shape: [hash, argument count, AdminChange field count].
const VERSIONS: [string, number, number][] = [
  ['ebd1cf101b997b6a914caa195aa7d3eb050d557dc823edab438cc30cbf156b1e', 3, 14], // earliest
  ['0f44ee7b45b2b85adc8bef13d4e66715df3caed1129258e2657ce6a2f038b5d3', 4, 14], // v1.x
  ['5b99b7491bc8448245d5eb83f1f80558c3b20141dcad958f87f2819441af526e', 4, 15], // v3.4.0
  ['latest', 4, 15],
]

it.each(VERSIONS)('encodes an admin change for contract %s', async (version, argCount, fieldCount) => {
  const algorand = AlgorandClient.fromConfig({ algodConfig: { server: 'http://localhost', port: 1, token: '' } })
  const client = algorand.client.getTypedAppClientById(getClient(version), { appId: 1n, defaultSender: SENDER })

  const call = await client.params.proposeAdminChange({
    args: adminChangeArgs(1n, { changeType: ADM_ADD_REKEYED_ADDR, memberAddr: MEMBER, memberLabel: 'ops' }, 1000n),
  })

  const args = call.args as unknown[]
  expect(args).toHaveLength(argCount)
  const change = args[1] as algosdk.ABIValue[]
  expect(change).toHaveLength(fieldCount)
  expect(change).not.toContain(undefined)
  expect(() =>
    call.method.args.forEach((arg, index) => (arg.type as algosdk.ABIType).encode(args[index] as algosdk.ABIValue)),
  ).not.toThrow()
})
