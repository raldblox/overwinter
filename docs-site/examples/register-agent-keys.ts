// Register an agent's own keys on the QoreChain testnet: its ML-DSA-87 key (signs payments)
// and its ML-KEM-1024 key (answers are sealed to it). The account needs about 0.2 QOR in fees.
//   AGENT_MNEMONIC="..." npx tsx register-agent-keys.ts
import { agentIdentity } from "@pq-apps/overwinter-agent";
import {
  buildRegisterPqcKeyMsg,
  deriveUnifiedAccount,
  fetchPqcStatus,
  msg,
  signProofOfPossession,
} from "@qorechain/sdk";
import { REST, broadcast, net, requireEnv } from "./chain.js";

const mnemonic = requireEnv("AGENT_MNEMONIC");
const account = await deriveUnifiedAccount(mnemonic, 0);
const agent = await agentIdentity(mnemonic);
console.log(`agent ${agent.address} (${agent.qor})`);

if (!(await fetchPqcStatus({ rest: REST, address: account.cosmos })).registered) {
  // Proof of possession: the key signs over the chain id and the account, so nobody can claim it.
  const proofOfPossession = signProofOfPossession({
    chainId: net.chainId,
    account: account.cosmos,
    keypair: account.pqc,
  });
  const register = buildRegisterPqcKeyMsg(account.cosmos, { pqcKeypair: account.pqc, proofOfPossession });
  console.log("ML-DSA-87 key registered:", await broadcast(mnemonic, [register], "classical"));
}

const kem = msg.pqc.registerKemKey({
  sender: agent.qor,
  algorithmId: 2,
  publicKey: agent.seal.mlkemPublicKey,
});
console.log("ML-KEM-1024 key registered:", await broadcast(mnemonic, [kem]));
