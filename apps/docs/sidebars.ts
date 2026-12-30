import type { SidebarsConfig } from "@docusaurus/plugin-content-docs";

const sidebars: SidebarsConfig = {
  docs: [
    "intro",
    { type: "category", label: "Sell", collapsed: false, items: ["sell", "listing", "gateway", "revenue"] },
    { type: "category", label: "Buy", collapsed: false, items: ["connector", "agent", "client"] },
    { type: "category", label: "Reference", collapsed: false, items: ["protocol", "numbers", "keys", "limits"] },
  ],
};

export default sidebars;
