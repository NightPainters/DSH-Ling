# Ling · dsh-ling 2.1

[简体中文](./README.md) | English

## What is Ling?

Ling is a local DeepSeek Harness (DSH) plugin that turns past conversations into searchable memories, so you can pick up a decision in a new session and look up the words behind it.

## What you can do

- **Find the original conversation.** Connect local DSH sessions or a web chat archive, or import your own ChatGPT, JSON or JSONL exports. A session opens with selected memories, not full transcripts. To find out why you made a decision, search by content and read the relevant turns. Content search skips forgotten sessions. By default, the database excludes the current session before paginating, so its matches cannot crowd older results off the page.
- **Keep a conclusion.** Record a decision, commitment or preference as its own entry. Pin or unpin it in the Conclusion Layer panel or with `deep_item`; pinned entries are always selected for the session opening. The panel counts active entries that lack a source range. Without that range, an entry cannot accumulate signals that it was used; appearing in the opening does not count.
- **Remember the structure.** Memory is more than individual conclusions: it is organized into a **memory tree** by line of work. Sessions move between branches, branches can merge into veins, and related branches can be linked. Every tree change is recorded and **fed back** to Ling — you cannot change the tree behind its back, or its memories and structure will disagree the next time it speaks. Branching and linking do not rewrite the conversation.
- **Two-way review.** **You and Ling advise each other**: when Ling reviews, you hold the decision; when you review, Ling advises. The two loops run independently and reach into each other. That is why the shape is a conversation plus a workbench, not an automatic cleanup process.
- **Maintain a persona.** Work and Life share a persona; switching modes does not switch models. Contractual fields such as name, responsibilities and boundaries are **locked once the persona is sealed** (the contract lock): changing them requires the local “surgery gate” — a direct local connection, a ticket for the current startup, and the seal phrase typed by hand. While Ling is active it can also hold a veto against a change. Proposed habits need your approval before they land.
- **Check a reference.** The library keeps sourced references such as standards and specifications separate from memory. They are not selected for the opening. A successful check means that the specified passage matches the expected value, not that the whole document is correct.

**Limit tools by mode** (Memory Center → Overview, on by default): Work omits five tools for editing the tree, forgetting, restoring forgotten memories, proposing habits and responding to habit proposals. Life offers the full set. The setting affects only Ling’s 13 tools, not DSH host tools. An open session keeps its tools; the setting applies to the next new session.

## Philosophy

Ling is not an attempt to “train a more human AI”; it is about letting **a relationship keep correcting itself**. Three judgments shape it:

- **Review must be two-way.** **You and Ling advise each other**: when Ling reviews, you hold the decision; when you review, Ling advises. A reviewer cannot be the same model reviewing itself — the anchor would not be outside, and it would only circle in its own experience.
- **Context is a workbench; the memory database is home.** No context window is large enough, so only identity, boundaries, rules and a few conclusions stay resident; everything else is retrieved on demand.
- **Power moves, but it moves with traces.** Early on you hold the gate for it (persona changes go through the surgery gate, habits need your nod, tree changes must be recorded and fed back). The direction is **from guardianship to self-governance, not permanent control**.

The full argument is in [Philosophy](./PHILOSOPHY.md): why it needs you, what it is, how it remembers, and why it does not overstep. For internals, see [Architecture and design](./DESIGN.md).

## Quick start

**Prerequisites.** Install DSH and start it at least once. Use Node.js 22.15 or later; on the 23.x line you need at least 23.8. Have your own model configuration and API key ready.

**Install.** Choose the instructions for your host. Web and Desktop use separate profiles; installing in one does not make Ling available in the other.

- **Web:** Run in a terminal:

  ```sh
  dsh plugin --profile web add @nightpainters/dsh-ling
  dsh --profile web --dump-config
  ```

  The second command should list the `@nightpainters/dsh-ling` configuration layer.

- **Windows Desktop:** Use the CLI bundled with the application, not the `dsh` on your system PATH. In PowerShell, replace the placeholder with the application’s install directory:

  ```powershell
  & '<install directory>\resources\runtime\cli\bin\dsh.cmd' plugin --profile desktop add @nightpainters/dsh-ling
  ```

**Check the installation.** Restart the host you chose; on Web, refresh with `Ctrl+Shift+R`. Open Memory Center → Overview and look for the setting that limits tools by mode. To try recall, add one of your own past conversations, find it in the Memory Browser, then open a new main session and ask Ling to look up a line from it.

## Privacy and data locations

The project does not host user data. The default data directory is `$DSH_HOME/cache/dsh-ling/`; if `DSH_HOME` is unset, the root is `~/.dsh`.

| File | Contents |
|---|---|
| `settings.json` | Persona and settings |
| `memory.db` | Sessions, summaries, conclusions and the memory tree |
| `library.db` | Sourced references, stored separately from memory |

**Check the scope before importing.** Once the persona is sealed, every import requires the seal phrase, including “merge memories only.” That option does not mean you are changing just one memory: an import merges or replaces the local memory database as a whole. The panel explains this before you proceed.

**Local storage does not mean offline operation.** Conversations, summaries and other model calls use your configured service and key; a remote model receives the input for that call. Import only your own records. Remote library checks fetch the exact URL you registered (the list is empty by default), without attaching memories or local files. The server still sees your IP address and the full URL; keep secrets out of the query string.

## Boundaries and limitations

- **Session scope.** Only main sessions and forks receive Ling’s content, skills and tools. Subagents and sessions of unknown identity receive none. Turning off “Ling present” pauses persona and memory injection; new sessions during that absence do not enter the memory database.
- **The surgery gate is not password protection.** Changing a sealed contractual field requires a direct local connection, a ticket for the current startup and the original seal phrase typed by hand. The phrase is stored locally in plain text: it confirms intent, not identity. The gate does not protect files from processes running as the same OS user.
- **A summary is not evidence.** Model-generated answers and summaries can omit or misinterpret details; check the original conversation for important decisions. Ling does not initiate contact or claim consciousness or AGI. The project is for adults who can manage their own installation. It provides no online companionship, medical, mental health, legal or emergency services. In a crisis, contact local emergency services or a qualified professional.

## Documentation

- [Philosophy](./PHILOSOPHY.md): why review needs a user and where persona and memory have limits.
- [Architecture and design](./DESIGN.md): memory layers, storage and implementation details.
- [Connecting your history](./ACCESS-DESIGN.md): supported sources and how imports work.
- [External interface](./docs/PRESENCE-CONTRACT-ADDENDUM.md): fields and limits of the read-only `dsh-ling/presence` change notifications.
- [Changelog](./CHANGELOG.md): behavior changes, fixes and test history by version.

## License

[Apache License 2.0](./LICENSE). See [NOTICE](./NOTICE) for copyright and attribution.
