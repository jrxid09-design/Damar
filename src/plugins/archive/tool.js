const ArchiveListTool = require("./tools/archiveList");
const ArchiveExtractTool = require("./tools/archiveExtract");
const ArchiveCreateTool = require("./tools/archiveCreate");

module.exports = [
    new ArchiveListTool(),
    new ArchiveExtractTool(),
    new ArchiveCreateTool()
];
