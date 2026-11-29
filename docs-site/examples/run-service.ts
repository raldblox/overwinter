// Embed the service in your own Node process instead of running the CLI.
import { createServer } from "node:http";
import { qorechainTestnet } from "@pq402/scheme-qorechain";
import {
  DEFAULT_PRICES,
  LocalModel,
  OpenAICompatibleProvider,
  createService,
  jsonLogger,
  localBackend,
  type Provider,
} from "@pq-apps/overwinter";

const providers: Provider[] = [new LocalModel()];
if (process.env.UPSTREAM_BASE_URL) {
  providers.push(
    new OpenAICompatibleProvider({
      baseUrl: process.env.UPSTREAM_BASE_URL,
      ...(process.env.UPSTREAM_API_KEY ? { apiKey: process.env.UPSTREAM_API_KEY } : {}),
    }),
  );
}

const backend = localBackend(); // in-memory chain; use testnetBackend(...) on QoreChain
const service = createService({
  network: qorechainTestnet,
  chain: backend.chain,
  settler: backend.settler,
  gateway: backend.gateway,
  vault: backend.vault,
  escrow: backend.escrow,
  prices: DEFAULT_PRICES,
  providers,
  logger: jsonLogger(),
  extraRoutes: backend.routes, // local mode only: /local-chain/* for agents to register
});

createServer(service.listener).listen(4020, "127.0.0.1", () => {
  console.log("Overwinter on http://127.0.0.1:4020, models:", [...service.chatRoutes.keys()].join(" "));
});
