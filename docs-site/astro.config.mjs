// @ts-check
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightLinksValidator from "starlight-links-validator";
import { createStarlightTypeDocPlugin } from "starlight-typedoc";

const [serviceApi, serviceApiSidebar] = createStarlightTypeDocPlugin();
const [agentApi, agentApiSidebar] = createStarlightTypeDocPlugin();

const typeDocOptions = { excludePrivate: true, excludeInternal: true, readme: "none", gitRevision: "main" };

export default defineConfig({
  site: "https://overwinter-henna.vercel.app",
  integrations: [
    starlight({
      title: "Overwinter",
      description:
        "Let agents pay for your model, one call at a time: open-source software you run in front of your model, with no accounts, no API keys, and each answer sealed to the agent that paid.",
      logo: { src: "./src/assets/logo.svg", replacesTitle: false },
      favicon: "/favicon.svg",
      head: [
        {
          tag: "meta",
          attrs: { property: "og:image", content: "https://overwinter-henna.vercel.app/social.png" },
        },
        { tag: "meta", attrs: { name: "twitter:card", content: "summary_large_image" } },
      ],
      social: [{ icon: "github", label: "GitHub", href: "https://github.com/raldblox/overwinter" }],
      editLink: { baseUrl: "https://github.com/raldblox/overwinter/edit/main/docs-site/" },
      customCss: ["./src/styles/theme.css"],
      lastUpdated: false,
      plugins: [
        starlightLinksValidator({ errorOnRelativeLinks: false }),
        serviceApi({
          entryPoints: ["../service/src/index.ts"],
          tsconfig: "../service/tsconfig.build.json",
          output: "reference/api/overwinter",
          sidebar: { label: "@pq-apps/overwinter", collapsed: true },
          typeDoc: typeDocOptions,
        }),
        agentApi({
          entryPoints: ["../agent/src/index.ts"],
          tsconfig: "../agent/tsconfig.build.json",
          output: "reference/api/overwinter-agent",
          sidebar: { label: "@pq-apps/overwinter-agent", collapsed: true },
          typeDoc: typeDocOptions,
        }),
      ],
      sidebar: [
        { label: "Home", link: "/" },
        {
          label: "Getting started",
          items: [
            { label: "Prerequisites", slug: "getting-started/prerequisites" },
            { label: "Quickstart: local, no funds", slug: "getting-started/quickstart-local" },
            { label: "Quickstart: QoreChain testnet", slug: "getting-started/quickstart-testnet" },
          ],
        },
        {
          label: "Guides",
          items: [
            { label: "Run the service", slug: "guides/run-the-service" },
            { label: "Call it from the OpenAI SDK", slug: "guides/openai-sdk" },
            { label: "Give an agent its own keys", slug: "guides/agent-keys" },
            { label: "Limit an agent with spending rules", slug: "guides/spending-rules" },
            { label: "Choose how the agent pays", slug: "guides/ways-to-pay" },
            { label: "Observe settlements", slug: "guides/observe" },
          ],
        },
        {
          label: "Concepts",
          items: [
            { label: "How a paid call works", slug: "concepts/how-it-works" },
            { label: "Pricing and settlement", slug: "concepts/pricing-and-settlement" },
            { label: "Keys and what they can do", slug: "concepts/security-model" },
            { label: "What is real on the testnet", slug: "concepts/testnet" },
          ],
        },
        {
          label: "Reference",
          items: [
            { label: "HTTP API", slug: "reference/http-api" },
            { label: "Configuration", slug: "reference/configuration" },
            { label: "Command line", slug: "reference/cli" },
            { label: "Errors", slug: "reference/errors" },
            { label: "Addresses", slug: "reference/addresses" },
            serviceApiSidebar,
            agentApiSidebar,
          ],
        },
        { label: "Proof: recorded testnet runs", slug: "proof/testnet-runs" },
        {
          label: "Project",
          items: [
            { label: "Security", slug: "project/security" },
            { label: "Changelog", slug: "project/changelog" },
            { label: "Works with", slug: "project/works-with" },
          ],
        },
      ],
    }),
  ],
});
