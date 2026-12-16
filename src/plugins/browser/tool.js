const BrowserOpenTool = require("./tools/browserOpen");
const BrowserNavigateTool = require("./tools/browserNavigate");
const BrowserClickTool = require("./tools/browserClick");
const BrowserTypeTool = require("./tools/browserType");
const BrowserExtractTool = require("./tools/browserExtract");
const BrowserScreenshotTool = require("./tools/browserScreenshot");
const BrowserTabsTool = require("./tools/browserTabs");
const BrowserCloseTool = require("./tools/browserClose");

module.exports = [
    new BrowserOpenTool(),
    new BrowserNavigateTool(),
    new BrowserClickTool(),
    new BrowserTypeTool(),
    new BrowserExtractTool(),
    new BrowserScreenshotTool(),
    new BrowserTabsTool(),
    new BrowserCloseTool()
];
