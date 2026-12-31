import { Config } from "@remotion/cli/config";

// Chrome Headless Shell, which Remotion downloads by default, crashes on launch on this macOS.
// The installed Chrome renders the same frames.
Config.setChromeMode("chrome-for-testing");
Config.setBrowserExecutable("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
