# Session tree

> [!NOTE]
> This plugin including the readme below is 100% vibeslop.
>
> Human explanation of what this is: It's the /tree feature from Pi, ported to Pi Roam, including a web UI that works on your phone, multiplayer support (untested), and an option to keep your prompt and the agent's final answer, summarizing only the tool calls and thinking in between.
>
> Screenshot:  
> <img width="635" height="737" alt="image" src="https://github.com/user-attachments/assets/37cefc50-4cd5-4b5f-a821-f46179bcf7fc" />

`/tree` lets you go back to a point in a Pi Roam session, try another path, and return to an earlier one. It switches the session’s **main conversation for everyone**. It does not undo file changes, tool effects, or messages on other branches.

For research, you can keep a prompt and its final answer verbatim while replacing the intervening tool calls and results with a [branch summary](#bringing-research-back).

## Installation

In Pi Roam 1.10, open **Plugins → Add plugin** and enter `git:github.com/Alexander01998/pi-roam-tree`, or run:

```sh
pi-roam plugin install git:github.com/Alexander01998/pi-roam-tree
```

Git on the machine running Pi Roam must have read access to this repository. If you already installed the plugin from a local folder, keep that installation rather than adding a second copy.

## Using the tree

In the main conversation, send `/tree` by itself, press the branch button in the composer, or choose **Open session tree…** in the command palette. The command opens a sheet instead of sending a prompt to the model.

- The blue path leads to **Current**. Select a row to preview it. Save a label to find that point later; clear the label to remove it.
- Pick an **assistant answer** to continue after it. A plain jump to an existing tip resumes it. Picking an earlier point forks the conversation, leaving its old continuation available.
- Choose **All entries** to see tool calls. Each step shows the arguments and results together. Jumping there includes the saved results without rerunning anything. Parallel calls from one assistant message share a single jump point after the last result. An **Error** is a recorded result; **Incomplete** means the step isn’t safe to jump to.
- Pick a **prompt**, including the one marked **Current**, and choose **Edit prompt** to branch just before it and open its text and mentions in the composer without sending them. If there’s work to summarize, choosing a summary starts the branch just after the original prompt instead. Select **Session start** for an empty history.
- Search entry snippets, labels, or `#` followed by an entry number. Filter by prompts, labels, branch tips, or all entries (including tools). Use the chevrons to fold branches and **Show current** to reset the view. Refresh to see changes made while the sheet was open.
- Use ↑/↓ and Page Up/Down to move, Enter to preview, Ctrl+O to cycle filters, and ←/→ on a focused fork to collapse/expand it.

New branches and resumed tips use the model and thinking level shown in the composer, not the model that originally answered there. If a prompt failed on an older plugin version with a different model named in the error, choose **Edit prompt** again and resend it.

Reading requires session Read access; changing labels or switching paths requires Configure. Wait for in-progress turns, queued work, and compaction to finish before jumping. Subagent conversations are not part of this tree.

If an older jump left a call marked **Interrupted**, it cut the history between the call and its result. You can keep chatting on that branch. To include the actual result, open **All entries** and jump to the combined step on the original path. This makes no changes to the earlier branch.

## Bringing research back

1. Open `/tree` and select your research **prompt** in the default **Messages** view.
2. Check **Keep this prompt and summarize what follows**. Optionally enter a focus such as “Keep the sources and remaining uncertainties.”
3. Check **Keep last answer verbatim**, confirm the preview is the answer you want, and press **Summarize & jump**.

The new path keeps your prompt, followed by a collapsible **Branch summary** and the original answer. Even the first tool call and its result are left on the old path. The prompt is neither resent nor put in the composer.

To take the findings to a different branch instead, select the destination there and check **Summarize the branch you’re leaving**. The summary and optional answer follow the selected entry on that branch.

With **Keep last answer verbatim**, the answer is an assistant message. Both entries reach subsequent model turns. The answer is copied from the original text blocks, not passed to the summarizer to rewrite. This preserves Markdown, citations, code, and whitespace without copying thinking, tool calls, provider signatures, or usage charges. The option is available only for a complete text answer on the path being left, not one already shared with the destination.

Only the departing history after the paths diverge is summarized. This makes a separate request to the session’s configured model and can incur model usage. Input is bounded for long branches, favoring recent work; snippet, preview, and summary limits do not truncate the copied answer. Cancel or close the sheet during generation to stop it. A failed summary or a changed source does not trigger a plain jump.

## Development

This is a local Pi Roam plugin (`local.session-tree`), targeting the Roam 1.10 plugin API. Use Node 26.15.1 or later and the matching Pi Roam development package. No external runtime service is required. After editing, use **Plugins → Apply** to reload it.

```sh
npm run format
npm run check
npm test
npm run test:page
PI_ROAM_BROWSER_TESTS=1 CHROMIUM_BIN=/usr/bin/chromium npm test
```

The browser test runs a separate Pi Roam server with a scripted model. Set `PI_TREE_SHOTS` to an existing directory to save desktop and phone screenshots. The harness tests exercise native forks, text preservation, long histories, cancellation, and concurrent sends.

`worker.ts` serves session-scoped operations; `navigation.ts` and `summary.ts` use Durable transactions and a cancellable model task. `web.tsx` contributes the command, composer controls, and transcript renderer. Since this Roam version exposes completions but no plugin send hook, the exact command is handled by composer-scoped key and send-button listeners. Re-run the browser test when updating Roam’s composer.
