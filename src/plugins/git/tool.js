const GitStatusTool = require("./tools/gitStatus");
const GitLogTool = require("./tools/gitLog");
const GitDiffTool = require("./tools/gitDiff");
const GitCommitTool = require("./tools/gitCommit");
const GitPushTool = require("./tools/gitPush");

module.exports = [
    new GitStatusTool(),
    new GitLogTool(),
    new GitDiffTool(),
    new GitCommitTool(),
    new GitPushTool()
];
