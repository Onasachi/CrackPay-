import type { Config } from "@docusaurus/types";
import type * as Preset from "@docusaurus/preset-classic";
import { themes } from "prism-react-renderer";

// The docs are built to static files and served by apps/web under /docs/, beside the landing page.
const config: Config = {
  title: "CrackPay",
  tagline: "A shielded pay-per-call rail for AI agents",
  url: "https://crackpay.xyz",
  baseUrl: "/docs/",
  trailingSlash: true,
  favicon: "img/favicon.svg",
  onBrokenLinks: "throw",
  onBrokenAnchors: "throw",
  markdown: { format: "detect" },
  i18n: { defaultLocale: "en", locales: ["en"] },

  presets: [
    [
      "classic",
      {
        docs: {
          routeBasePath: "/",
          sidebarPath: "./sidebars.ts",
          editUrl: "https://github.com/Onasachi/CrackPay-/tree/main/apps/docs/",
        },
        blog: false,
        theme: { customCss: "./src/css/custom.css" },
      } satisfies Preset.Options,
    ],
  ],

  themeConfig: {
    colorMode: { defaultMode: "light", disableSwitch: false, respectPrefersColorScheme: true },
    navbar: {
      title: "CrackPay",
      logo: { alt: "", src: "img/mark-ink.svg", srcDark: "img/mark-paper.svg", width: 27, height: 28 },
      items: [
        { href: "https://crackpay.xyz/", label: "Home", position: "right", target: "_self" },
        { href: "https://github.com/Onasachi/CrackPay-", label: "GitHub", position: "right" },
      ],
    },
    footer: {
      copyright: "CrackPay by Cracked Studios. Built for the BNB Privacy Hackathon, AnomaPay track.",
    },
    prism: { theme: themes.github, darkTheme: themes.vsDark, additionalLanguages: ["bash", "json", "http"] },
  } satisfies Preset.ThemeConfig,
};

export default config;
