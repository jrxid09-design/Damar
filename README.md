<div align="center">

<img src="docs/assets/readme/damar-official-logo.png" alt="Official DAMAR logo" width="108" />

<br /><br />

<img src="docs/assets/readme/hero-damar-cinematic.svg" alt="DAMAR Cinematic Hero" width="100%" />

<br /><br />

<p>
  <a href="https://wisestechnology.com/">
    <img src="https://img.shields.io/badge/LIVE%20CHAT-WISESTECHNOLOGY-F5D78E?style=for-the-badge&labelColor=0D0D12" alt="Live Chat" />
  </a>
  <a href="https://nodejs.org/">
    <img src="https://img.shields.io/badge/NODE.JS-20%2B-D4AF37?style=for-the-badge&logo=nodedotjs&logoColor=F5D78E&labelColor=0D0D12" alt="Node.js 20 or newer" />
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/github/license/jrxid09-design/Damar?style=for-the-badge&color=D4AF37&labelColor=0D0D12" alt="MIT License" />
  </a>
  <a href="https://github.com/jrxid09-design/Damar/commits/develop">
    <img src="https://img.shields.io/github/last-commit/jrxid09-design/Damar/develop?style=for-the-badge&color=D4AF37&labelColor=0D0D12" alt="Last Commit" />
  </a>
</p>

<p>
  <a href="#live-chat-with-damar"><strong>Live Chat</strong></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#features"><strong>Features</strong></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#live-showcase"><strong>Live Showcase</strong></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#explore-the-system"><strong>Ecosystem</strong></a>
  &nbsp;&nbsp;&nbsp;
  <a href="#getting-started"><strong>Getting Started</strong></a>
</p>

</div>

<br />

<img src="docs/assets/readme/divider-ember.svg" alt="Divider" width="100%" />

## Live Chat with DAMAR

<div align="center">
  <a href="https://wisestechnology.com/">
    <img src="docs/assets/readme/live-chat-console.svg" alt="DAMAR Live Chat Console" width="100%" />
  </a>
</div>

<br />

<img src="docs/assets/readme/divider-ember.svg" alt="Divider" width="100%" />

## About DAMAR

DAMAR is a local AI agent for Windows. One local service (**DAMAR Core**) runs under your account and drives a terminal CLI, a browser Control dashboard, and a desktop Presence with a top-of-screen Notch.

Bring your own model: connect any OpenAI-compatible provider (cloud API or a local OpenAI-compatible server), grant the models Core may use, and choose how the Authority Gate asks before DAMAR acts (see **Authority Gate modes** below).

> [!NOTE]
> Under active development. Source or docs here do not mean a feature is production-ready.

<br />

<img src="docs/assets/readme/divider-ember.svg" alt="Divider" width="100%" />

## Features

- **Terminal agent** — run `damar` in any folder; reads are free, and every write or command goes through the Authority Gate (evaluated and recorded; whether a permission card appears depends on the Gate mode below).
- **Commands** — `workspace_run` runs a fixed allowlist (tests, `node`, `python`) in a network-isolated sandbox with workspace-only writes. `workspace_shell` runs any PowerShell line as an ordinary local process with your Windows user rights and network — it is **not** sandboxed.
- **Undo / redo** — `/undo` and `/redo` revert or re-apply the last turn's file changes.
- **Resumable sessions** — `damar resume` reopens saved sessions with transcript and state intact.
- **Project memory** — `/memory add <note>` saves notes for future turns (a card appears only in Tanya mode).
- **Parallel sub-agents** — delegate to up to 3 Pandawa specialists at once, each in its own live block.
- **Model grants** — Core only calls models you granted in Control; grants expire and can carry token limits.
- **Honest usage** — token counts come from Core's receipts; DAMAR never estimates cost.
- **Local voice (opt-in)** — off by default; local speech (Supertonic voice M2 by default), speaker-verified voice ID can gate approvals.
- **Presence & Notch** — greets you by name, shows activity, carries permission requests and now-playing media.
- **Productivity (MCP)** — servers for Google Workspace, Microsoft 365, Notion, GitHub, Slack, Spotify, Todoist, Blender, filesystem and web are included. The Control page is **read-only for now**: connecting, disconnecting, service toggles, folder grants and the Blender target cannot yet be changed from Control (their write routes are disabled until a gated Core route exists). Generic MCP servers can still be added from Control's Capabilities Hub.
- **Mata Dewa (opt-in)** — public world feeds in Control: earthquakes, weather, air quality, flights, satellites. Nothing loads until you consent. The default air-quality and flight feeds need no key; the alternative measured-air-quality and flight-track sources need your own API key or client credentials (Control tells you where to get them).
- **English & Indonesian UI.**

<br />

<img src="docs/assets/readme/divider-ember.svg" alt="Divider" width="100%" />

## Authority Gate modes

Every consequential tool call (writes, commands, plugins) is evaluated and recorded by the Authority Gate. The Gate mode, set in Control, only decides when a permission card stops the agent:

- **Mandat** (default, also used for older installs whose setting reads `ask`) — your request is the mandate for its ordinary steps. A permission card appears only for actions classified as touching credentials or deleting something, and for every computer-use target (each window, the screen, or a browser origin is approved on its own). The credential/deletion classification is pattern-based, so treat it as a safeguard, not a guarantee.
- **Tanya** — a permission card appears before every consequential action.
- **Nonaktif** — no permission cards at all, **including for credential and deletion actions**. Calls are still recorded in the approval history, marked with the mode.
- **Read-only** — consequential actions are refused.

<br />

<img src="docs/assets/readme/divider-ember.svg" alt="Divider" width="100%" />

## Live Showcase

<table align="center" width="100%">
  <tr>
    <td width="50%" valign="top">
      <div align="center">
        <img src="docs/assets/readme/showcase-idle-presence.gif" alt="DAMAR Idle Presence" width="100%" />
      </div>
      <br />
      <strong>Idle Presence</strong><br />
      <sub>Ambient desktop console with neural particle orb, voice interaction, and command dock.</sub>
    </td>
    <td width="50%" valign="top">
      <div align="center">
        <img src="docs/assets/readme/showcase-damar-notch.gif" alt="Damar Notch" width="100%" />
      </div>
      <br />
      <strong>Damar Notch</strong><br />
      <sub>The desktop console, collapsed into a compact floating notch companion.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <div align="center">
        <img src="docs/assets/readme/showcase-damar-cli.svg" alt="Damar CLI" width="100%" />
      </div>
      <br />
      <strong>Damar CLI</strong><br />
      <sub>Terminal agent with live task progress, diff overlays, and sub-agent cards.</sub>
    </td>
    <td width="50%" valign="top">
      <div align="center">
        <img src="docs/assets/readme/showcase-damar-hid.svg" alt="Damar HID" width="100%" />
      </div>
      <br />
      <strong>Damar HID</strong><br />
      <sub>Companion hardware research (DMR-01): DAMAR beyond the desktop.</sub>
    </td>
  </tr>
</table>

<br />

<img src="docs/assets/readme/divider-ember.svg" alt="Divider" width="100%" />

## Explore the System

<table align="center" width="100%">
  <tr>
    <td width="50%" valign="top">
      <h4>DAMAR Core</h4>
      <p>Runtime, model routing, memory, CLI, and the MCP productivity suite.</p>
      <p><a href="src/">Source</a> | <a href="docs/cli.md">CLI Guide</a> | <a href="docs/mcp-productivity.md">MCP Productivity</a></p>
    </td>
    <td width="50%" valign="top">
      <h4>Control Center</h4>
      <p>Desktop console, Idle Presence, Damar Notch, and web surfaces.</p>
      <p><a href="apps/desktop/">Console Source</a> | <a href="apps/desktop/release/docs/QUICKSTART.md">Console Guide</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>Pandawa</h4>
      <p>Multi-agent coordination for delegated work.</p>
      <p><a href="src/mesh/">Mesh Runtime</a></p>
    </td>
    <td width="50%" valign="top">
      <h4>Mata Dewa</h4>
      <p>World monitoring: earthquakes, weather, flights, satellites.</p>
      <p><a href="src/mataDewa/">Source</a> | <a href="docs/architecture/MATA-DEWA-CAPABILITY-MAP.md">Capability Map</a></p>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h4>DamarSelf</h4>
      <p>Identity, continuity, and self-model templates.</p>
      <p><a href="DamarSelf/">DamarSelf</a></p>
    </td>
    <td width="50%" valign="top">
      <h4>Voice and Devices</h4>
      <p>Local voice with speaker-verified ID, plus companion device research.</p>
      <p><a href="docs/VOICE-RUNTIME.md">Voice Runtime</a> | <a href="docs/COMPANION-DEVICES.md">Companion Devices</a></p>
    </td>
  </tr>
</table>

<br />

<img src="docs/assets/readme/divider-ember.svg" alt="Divider" width="100%" />

## Getting Started

Windows 10 (1809+) or later, x64, and Git. Installer: run `DAMAR-Setup-<version>.exe` from a published release — see [INSTALL.md](apps/desktop/release/docs/INSTALL.md). The installer is built by a release pipeline whose build driver and bundled runtimes are not in this repository, so it cannot be reproduced from a clone. From source:

```powershell
git clone https://github.com/jrxid09-design/Damar.git
cd Damar
powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
npm run damar
```

The source flow sets up the CLI and the local services; it does **not** install the desktop Presence (its Electron runtime ships only with the installer), so the `Damar` shortcut that setup creates cannot open Presence from a source checkout. Then open a terminal in your project folder and run `damar`. First run walks you through connecting a provider in Control — see [QUICKSTART.md](apps/desktop/release/docs/QUICKSTART.md).

No API key? DAMAR can run fully locally instead. After setup, download the local model once (Qwen2.5-7B, about 4.7 GB):

```powershell
npm run model:pull
```

With no provider configured, DAMAR uses the local model automatically — no key and no further settings needed. You can still connect a cloud provider later in Control.

On a CPU-only machine, keep in mind that the first reply can be slow: the first model round of each request may take up to 10 minutes (loading the model and reading the prompt), and every later round has a 120-second limit, which a 7B model on a busy CPU can exceed. If that happens, pull a smaller GGUF instead (the script accepts a model URL argument, for example a 3B build) or connect a cloud provider in Control.

<div align="center">
  <img src="docs/images/cli-damar-help.png" alt="The damar command" width="100%" />
</div>

<details>
<summary><strong>Additional Commands and Security Notes</strong></summary>

<br />

The fresh-clone gate in CI runs exactly the source flow above on every push (Windows, Node.js 24). Setup needs Node.js 20 or newer; if none is found, it downloads an official portable Node.js automatically, so a fresh Windows machine only needs Git and an internet connection.

```bash
npm start
npm run damar
npm run check
```

Automated tests are not included in the public source tree (runtime-only publishing). CI therefore runs what a clone can honestly run: `npm run check` (`node --check` on every tracked JavaScript file) and the fresh-clone gate above.

> [!WARNING]
> Never publish API keys, session files, or private data. Setup creates a local `DAMAR_TOKEN` in `.env` automatically; treat it like a password, especially before exposing the runtime on a network — see [`.env.example`](.env.example).

</details>

<details>
<summary><strong>Documentation</strong></summary>

<br />

| Document | Contents |
|---|---|
| [INSTALL.md](apps/desktop/release/docs/INSTALL.md) | Install, upgrade, uninstall |
| [QUICKSTART.md](apps/desktop/release/docs/QUICKSTART.md) | First run: provider, model grant, first turn |
| [KEYBINDINGS.md](apps/desktop/docs/KEYBINDINGS.md) | CLI keys |
| [SECURITY.md](apps/desktop/release/docs/SECURITY.md) | Permissions, data locations, revoking access |
| [PRIVACY.md](apps/desktop/release/docs/PRIVACY.md) | What leaves your machine, and when |
| [TROUBLESHOOTING.md](apps/desktop/release/docs/TROUBLESHOOTING.md) | Common problems |
| [CHANGELOG.md](apps/desktop/release/docs/CHANGELOG.md) | Release notes |

</details>

<details>
<summary><strong>Known Limitations (v1)</strong></summary>

<br />

- Windows 10 (1809+) / 11, x64 only. One Core per Windows user.
- Core listens on `127.0.0.1:29623` by default (`DAMAR_CORE_PORT` to change).
- `workspace_run` is limited to its allowlist; `workspace_shell` is not sandboxed and runs with your user rights (see Features).
- Undo covers file changes made by DAMAR's write/edit tools only — not command side effects.
- The CLI starts in Indonesian. Type `language en` once to switch.

</details>

<br />

<img src="docs/assets/readme/divider-ember.svg" alt="Divider" width="100%" />

## Standalone Projects

| Project | Repository | Scope |
| :--- | :--- | :--- |
| **Wises Technology** | [wisestechnology.com](https://wisestechnology.com/) | Public entry point and live web chat. |
| **DAMAR Cognitive Runtime V3** | `medlest/damar-cognitive-runtime` | Separate Python runtime and cognitive research. |
| **DAMAR HID / DMR-01** | Official repository link pending confirmation | Firmware and companion hardware. |

## Project Status and License

* **Status:** Active development — check [GitHub Actions](https://github.com/jrxid09-design/Damar/actions) before relying on a build.
* **License:** [MIT License](LICENSE). The installer ships `THIRD_PARTY_LICENSES.txt`, generated at release build time from the bundled packages. In the source tree, third-party notices are in [`apps/desktop/src/mata-dewa/THIRD_PARTY_NOTICES.md`](apps/desktop/src/mata-dewa/THIRD_PARTY_NOTICES.md), [`apps/desktop/src/presence/THIRD_PARTY_NOTICES.md`](apps/desktop/src/presence/THIRD_PARTY_NOTICES.md) and each vendored package's own license file.
* **Support:** [Discussions](https://github.com/jrxid09-design/Damar/discussions) for questions, [Issues](https://github.com/jrxid09-design/Damar/issues) for bugs. Security issues: report privately per [SECURITY.md](apps/desktop/release/docs/SECURITY.md).

<br />

<div align="center">
  <img src="docs/assets/readme/footer-damar.svg" alt="DAMAR Footer" width="100%" />
</div>
