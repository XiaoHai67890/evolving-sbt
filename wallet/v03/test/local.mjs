// Isolated Anvil test runner. Public synthetic accounts, no external RPC option or key files.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import {
  AbiCoder, Contract, ContractFactory, JsonRpcProvider, Wallet, ZeroHash, ZeroAddress,
  id, keccak256, sha256, toQuantity,
} from 'ethers';

export const chainId = 31337n;
export const gasLimit = 16_777_216n;
export const ns = id('community.contributions');
export const abi = AbiCoder.defaultAbiCoder();
export const empty = [ZeroHash, ZeroHash, ZeroAddress, ZeroHash, 0, ZeroHash];
const evidenceType = 'tuple(uint8,tuple(bytes32,bytes32,address,bytes32,uint64,bytes32))';
export function row(who, n, prior, until = 0n) {
  return [id('claim-' + n), prior?.[1] ?? id('experience-' + n), who.address,
    id('content-' + n), until, prior?.[0] ?? ZeroHash];
}

export function artifact(name, unit = name) {
  const url = new URL('../../../out/' + unit + '.sol/' + name + '.json', import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8'));
}

async function endpoint(proc) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Local Anvil did not start')), 15000);
    const fail = () => { clearTimeout(timeout); reject(Error('Local Anvil exited before ready')); };
    proc.once('error', fail);
    proc.once('exit', fail);
    let output = '';
    function onData(data) {
      output += data.toString();
      const port = output.match(/Listening on 127\.0\.0\.1:(\d+)\s/);
      if (port) {
        clearTimeout(timeout);
        proc.off('exit', fail);
        proc.stdout.off('data', onData);
        proc.stdout.resume();
        resolve('http://127.0.0.1:' + port[1]);
      }
    }
    proc.stdout.on('data', onData);
    proc.stderr.resume();
  });
}

export async function withChain(run) {
  const proc = spawn('anvil', ['--host', '127.0.0.1', '--port', '0', '--chain-id', String(chainId),
    '--hardfork', 'cancun', '--timestamp', '1800000000', '--gas-limit', String(gasLimit)],
    { stdio: ['ignore', 'pipe', 'pipe'] });
  let provider;
  try {
    provider = new JsonRpcProvider(await endpoint(proc), Number(chainId),
      { batchStallTime: 0, cacheTimeout: -1, staticNetwork: true });
    const rpc = (method, params = []) => provider.send(method, params);
    assert.equal(await rpc('eth_chainId'), toQuantity(chainId));
    assert.equal(BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).gasLimit), gasLimit);
    await rpc('anvil_setBlockTimestampInterval', [1]);
    const roles = {};
    for (const label of ['admin', 'issuer', 'controller', 'alice', 'bob', 'delegate', 'carol']) {
      const account = new Wallet(id('ERC8498/local-public-test-account/' + label));
      roles[label] = account;
      await rpc('anvil_setBalance', [account.address, toQuantity(10n ** 23n)]);
    }
    const txs = [];
    async function transact(who, to, data, name, limit = gasLimit, success = true) {
      const nonce = Number(await rpc('eth_getTransactionCount', [who.address, 'latest']));
      const raw = await who.signTransaction({ to, data, nonce, chainId, type: 2, gasLimit: limit,
        maxFeePerGas: 5_000_000_000n, maxPriorityFeePerGas: 1_000_000_000n });
      const txHash = await rpc('eth_sendRawTransaction', [raw]);
      let receipt;
      for (let attempt = 0; attempt < 250 && !receipt; ++attempt) {
        receipt = await rpc('eth_getTransactionReceipt', [txHash]);
        if (!receipt) await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert(receipt, 'Anvil must auto-mine each transaction');
      assert.equal(receipt.status, success ? '0x1' : '0x0', name + ' unexpected transaction status');
      const gas = Number(BigInt(receipt.gasUsed));
      txs.push({ name, gas, block: Number(BigInt(receipt.blockNumber)), hash: receipt.blockHash,
        tx: txHash, logs: receipt.logs.length, success });
      if (!success) assert.equal(receipt.logs.length, 0, 'revert cannot retain logs');
      return receipt;
    }
    const at = (name, address, unit = name) => new Contract(address, artifact(name, unit).abi, provider);
    async function deploy(name, args = [], unit = name, prefix = '') {
      const { abi, bytecode } = artifact(name, unit);
      const data = (await new ContractFactory(abi, bytecode.object).getDeployTransaction(...args)).data;
      const receipt = await transact(roles.admin, null, data, prefix + 'deploy.' + name);
      return at(name, receipt.contractAddress, unit);
    }
    async function send(who, contract, method, args, name = method, limit, success) {
      const data = contract.interface.encodeFunctionData(method, args);
      return transact(who, contract.target, data, name, limit, success);
    }
    return await run({ rpc, provider, deploy, at, send, roles, txs, transact });
  } finally {
    provider?.destroy();
    if (proc.exitCode === null && proc.pid) {
      const done = once(proc, 'exit');
      proc.kill('SIGTERM');
      await done;
    }
  }
}

export async function deployProfile(ctx, version = 3, bindingVerifier) {
  const { rpc, deploy, at, send, roles } = ctx;
  const { admin, issuer, controller } = roles;
  let hashes, verifier, h, sbt;
  if (version === 3) {
    hashes = await deploy('PoseidonBN254');
    const factory = await deploy('NamespaceFactory', [hashes.target]);
    sbt = await deploy('EvolvingSBTV03', [admin.address, factory.target]);
    verifier = bindingVerifier ?? await deploy('BindingFixtureVerifier', [], 'TestBinding');
    const bytecode = await rpc('eth_getCode', [verifier.target, 'latest']);
    h = await deploy('HolderBindingRegistry', [hashes.target, verifier.target, keccak256(bytecode)]);
  } else {
    sbt = await deploy('EvolvingSBT', [admin.address]);
  }
  const spaces = new Map();
  async function register(space, prefix = '') {
    await send(admin, sbt, 'registerNamespace', [space, issuer.address, controller.address,
      'ipfs://community-profile-v1'], prefix + 'register');
    const policy = await sbt.policyIdOf(space);
    const r = version === 3 ? at('ContributionRevocationRegistryV03', await sbt.revocationsOf(space)) :
      await deploy('ContributionRevocationRegistry', [sbt.target, space, policy, issuer.address, controller.address],
        'ContributionRevocationRegistry', prefix);
    const av = version === 3 ? at('ZkNamespaceState', await sbt.treesOf(space)) : undefined;
    await send(issuer, r, 'activate', [], prefix + 'activate');
    const state = { policy, r, av };
    spaces.set(space, state);
    return state;
  }
  const { policy, r, av } = await register(ns);
  let config;
  if (version === 3) {
    const block = await rpc('eth_getBlockByNumber', ['latest', false]);
    const code = await rpc('eth_getCode', [verifier.target, 'latest']);
    config = {
      chain: { chainId: String(chainId), startBlock: String(BigInt(block.number)), startBlockHash: block.hash },
      source: { credential: sbt.target.toLowerCase(), namespace: ns, policyId: policy,
        issuer: issuer.address.toLowerCase(), controller: controller.address.toLowerCase(),
        holderRegistry: h.target.toLowerCase(), namespaceState: av.target.toLowerCase(),
        revocationRegistry: r.target.toLowerCase() },
      holderVerifier: verifier.target.toLowerCase(), holderVerifierSha256: sha256(code),
    };
  }
  function bindArgs(who, commitment) {
    const context = BigInt(keccak256(abi.encode(['uint256', 'address', 'address'],
      [chainId, h.target, who.address]))) >> 8n;
    const fixture = [[commitment, context], [[1, 2], [3, 4]], [5, 6]];
    return [commitment, fixture];
  }
  async function bind(who, commitment, name = 'bind.fixture') {
    return send(who, h, 'bind', bindArgs(who, commitment), name);
  }
  async function transitionArgs(token, op, record = empty, space = ns, expiry) {
    const head = await sbt.stateOf(token, space);
    const [, live] = await sbt.policyOf(space, spaces.get(space).policy);
    const ev = [op, record];
    const data = abi.encode([evidenceType], [ev]);
    const status = [1n, head.status, head.status, 2n, 1n, 3n, head.status][op];
    const next = await sbt.previewTransition(token, space, ev, status, expiry ?? head.validUntil);
    const now = BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);
    const args = [token, space, head.revision, await sbt.hashState(head.toArray()),
      head.revision === 0n ? 0n : live.epoch, live.epoch, next.toArray(), keccak256(data), now + 3600n];
    const signer = op === 1 || op === 2 ? issuer : controller;
    const sig = signer.signingKey.sign(await sbt.transitionDigest(args)).serialized;
    return [args, data, abi.encode(['tuple(bytes,bytes)'], [[sig, '0x']])];
  }
  async function transition(who, token, op, record, name, space = ns, expiry) {
    const args = await transitionArgs(token, op, record, space, expiry);
    return send(who, sbt, 'applyTransition', args, name);
  }
  const mint = (who, name = 'mint') => send(who, sbt, 'mint', [], name);
  return { ...ctx, hashes, sbt, h, av, r, verifier, policy, spaces, config, register, bindArgs, bind, mint, transition, transitionArgs };
}
