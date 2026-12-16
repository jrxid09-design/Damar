const CryptoPriceTool = require("./tools/cryptoPrice");
const CryptoSnapshotTool = require("./tools/cryptoSnapshot");

module.exports = [
    new CryptoPriceTool(),
    new CryptoSnapshotTool()
];
