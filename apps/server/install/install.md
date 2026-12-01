# Connect this machine to Gonggong (共工空间)

You are an AI agent on the user's computer. The user asked you to connect this machine to the Gonggong workspace at
{{SERVER}} so that an AI bot on this machine works for them there. Connecting means three things are ready: `gg`
(the Gonggong client) runs on this machine, an Agent CLI that `gg` can drive is installed and signed in, and the user
has had a first chat with the bot on the web. Walk the user through all of it; most users are doing this for the
first time, so explain each step in one short sentence in their language.

## Rules

- Install only into the user's home directory. Never use sudo and never change system settings.
- Download the script first, look at it, then run it. Do not pipe a download straight into a shell.
- Report only what the commands printed. If a step fails, stop and show the user the exact error output; do not
  guess, retry with other options or claim success. The only exceptions are the diagnosed failures in
  [Troubleshooting](#troubleshooting), each with its one known fix.
- The 接入码 (one-time code, `XXXX-XXXX`) is in the user's message. It is valid for 30 minutes; if it has expired
  or was already used, that is fine: `gg login` then asks the user to allow this machine in the web page instead
  (see step 2).
- If the script says the machine is already bound to another server, stop and ask the user; never delete or edit
  `~/.gonggong` yourself.
- The script works on macOS and Linux. On Windows, do not run it: follow [On Windows](#on-windows) instead.
- If you cannot run shell commands yourself, give the user each command to paste into their Terminal and read back
  what it printed.
- You may be running inside another AI agent's or an IDE's sandbox (WorkBuddy, Claude desktop, Cursor, …). Such shells
  usually cannot `launchctl bootstrap`, `sudo`, `ps` or `log`, and they export the host's own variables
  (`CODEBUDDY_FORCE_*`, `CLAUDE_*`, `CLIENT_INFO_*`, `HTTP(S)_PROXY`…) that break Agent CLIs. Read
  [Running inside another agent or IDE](#running-inside-another-agent-or-ide) first; it saves an hour of misdiagnosis.
- Never start `gg run` yourself as a workaround for a failed service step, and never sign in or test an Agent CLI from
  your own shell: `gg` hands its whole environment to every Agent CLI it starts, so the host's variables reach the CLI
  and produce the symptoms in [Troubleshooting](#troubleshooting). The service (launchd / systemd) is the only right
  way to run `gg`; it starts with the PATH of its own plist or unit and nothing else.
- Hand the user commands to paste into their own Terminal whenever a step needs launchd, a TTY, a browser or a login;
  read back what they paste. Do not try to drive Terminal.app or a `.command` file from your shell (macOS refuses the
  automation with `权限违例 -10004`).

## Steps

1. **Pick the Agent CLI the bot runs on.** `gg` drives these command-line agents: `claude` (Claude Code), `codex`
   (Codex), `gemini` (Gemini CLI), `codebuddy` (CodeBuddy Code), `pi`, `deepseek` (DeepSeek Harness, `dsh`),
   `antigravity` (Antigravity CLI, `agy`), `opencode` (OpenCode), `qwen` (Qwen Code), `kimi` (Kimi Code), `goose`
   (Goose) or `copilot` (GitHub Copilot CLI).

   If you are one of them, use yourself. Otherwise pick the CLI of the product the user already uses, so they keep
   their account and subscription:

   | The user is talking to you in | `--agent` |
   | --- | --- |
   | WorkBuddy, CodeBuddy IDE or the CodeBuddy plugin | `codebuddy` |
   | Claude desktop app or claude.ai | `claude` |
   | ChatGPT or the Codex app | `codex` |
   | Gemini or Google AI Studio | `gemini` |
   | Antigravity (the IDE) | `antigravity` |
   | Qwen / 通义, Lingma or Qoder | `qwen` |
   | Kimi | `kimi` |
   | DeepSeek | `deepseek` |
   | GitHub Copilot in VS Code or JetBrains | `copilot` |

   For anything else (Cursor, Trae, Windsurf, …) ask the user which of the agents above they have an account for; if
   they have none, suggest `codebuddy` (WeChat sign-in, works from mainland China) and let them choose. Tell the user
   which one you picked and why, in one sentence.

2. **Install `gg` and bind this machine.** Download the installer:

   ```sh
   curl -fsSL {{SERVER}}/api/install.sh -o /tmp/gonggong-install.sh
   ```

   Run it with the code and the agent from step 1. When you are not in the user's own Terminal (see the rule about
   sandboxes), run it with a clean environment, because the script copies the PATH it sees into the service definition
   and `gg` copies its environment into every Agent CLI it starts:

   ```sh
   env -i HOME="$HOME" USER="$USER" PATH="/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" sh /tmp/gonggong-install.sh --code <接入码> --agent <agent>
   ```

   (In the user's own Terminal the plain `sh /tmp/gonggong-install.sh …` is fine; keep `HTTPS_PROXY`/`HTTP_PROXY` in
   the `env -i` line only if this machine reaches the Internet through a proxy.)

   It downloads `gg`, checks its sha256, installs it to `~/.local/bin/gg`, binds this machine to the user's account
   (`gg login`), creates the bot and a direct chat with it, and starts `gg` as a background service that also starts
   at login (`gg service install`).

   If the output shows a confirmation link and a 4-character check code (核对码) and says it is waiting (you may only
   see this once the command returns or times out), tell the user right away, word for word: open that link in their
   browser, check that the page shows the same code, and click 允许接入 (Allow). Keep the command running while you
   wait. If your command times out before the user allows it, run the same command again: it does not reinstall
   `gg` and keeps waiting on the same request.

   The script ends with `gg status`. The machine is connected only if its output contains both `bound: yes` and
   `service: running`. Otherwise report the output as it is and stop. On Linux, also pass on the hint about
   `loginctl enable-linger` if the script printed it.

   One failure has a known fix: on macOS, `Error: launchctl bootstrap 失败：Bootstrap failed: 5: Input/output error`
   after `绑定成功` means your shell cannot talk to launchd (a sandboxed agent shell), not that `gg` or the plist is
   broken. Binding and the bot already happened; only the background service is missing. Hand the user this line to
   paste into their own Terminal (it rewrites the service with the user's own PATH, starts it and prints the status):

   ```sh
   ~/.local/bin/gg service install && ~/.local/bin/gg status
   ```

   On Linux the same symptom is `service: installed` with a `systemctl --user …` error: `systemctl --user daemon-reload &&
   systemctl --user enable gonggong.service && systemctl --user restart gonggong.service` in the user's Terminal.

3. **Make sure the Agent CLI is installed.** Run:

   ```sh
   ~/.local/bin/gg agents
   ```

   It lists Node.js and every Agent CLI with its version and path. If the row of your agent shows a path and a
   version, go on to step 4. If it says 未安装 / not installed (or the path does not exist), install it:

   ```sh
   ~/.local/bin/gg agents install <agent>
   ```

   This installs it (and Node.js when needed) under `~/.gonggong` from a mirror reachable in mainland China; no sudo.
   For `antigravity` and `goose` it prints the official install command instead: show it to the user and run it only
   after they agree. Run `~/.local/bin/gg agents` again to confirm; `gg` notices the new CLI within a minute.

   The last column of an agent's row is the quickest health check, so read it every time: `可选模型：…` means `gg`
   just started that CLI and listed its models (installed, signed in, environment fine); `可选模型待探测` means it could
   not, and `~/.local/bin/gg logs` then has a `probing <agent> failed: …` line with the reason. Lines about agents
   the user does not use (`probing Codex failed: Authentication required` when Codex is not installed) are noise.

4. **Sign the Agent CLI in.** The bot uses the CLI's own account on this machine, and signing in is interactive, so
   the user does it. Unless you are this CLI and know it is already signed in, ask the user to open a Terminal on
   this machine, run the command below, finish signing in, then quit the CLI:

   | Agent | Run | Then |
   | --- | --- | --- |
   | `claude` | `claude` then `/login` | sign in in the browser |
   | `codex` | `codex login --device-auth` | open the link and enter the code |
   | `gemini` | `gemini` then `/auth` | choose Gemini API Key and paste the key |
   | `codebuddy` | `codebuddy` then `/login` | sign in with WeChat, Google/GitHub or a company account |
   | `pi` | `pi` then `/login` | pick a provider or enter an API key |
   | `deepseek` | `dsh web` | enter the DeepSeek API key under 模型 (or set `DEEPSEEK_API_KEY`) |
   | `antigravity` | `agy` | sign in with Google (no browser: `agy acp --login`) |
   | `opencode` | `opencode auth login` | pick a provider and sign in or paste an API key |
   | `qwen` | `qwen` then `/auth` | choose Qwen OAuth or enter an API key |
   | `kimi` | `kimi` then `/login` | sign in in the browser |
   | `goose` | `goose configure` | Configure Providers, pick a provider and enter its API key |
   | `copilot` | `copilot login` | open the link and enter the code |

   The web can help too: on this machine's page (step 5), the Agent 与供应商 tab shows whether each CLI is signed in,
   can open the login in a terminal on this machine, and for most agents lets the user add a model provider (an API
   key) instead of the CLI's own account.

   Signing in from your own sandboxed shell does not work (CodeBuddy answers `Interactive mode is unavailable: this
   process loaded the headless bundle`), and neither does checking the login from there: the same CLI answers
   `Authentication required` in your shell while the user is in fact signed in, because your environment, not the
   login, is what it reads. After the user signs in, confirm the way step 3 describes: `gg agents` shows the agent's
   可选模型 list (give `gg` a minute or restart the service from the user's Terminal with `gg service install`).

5. **Check it on the web.** Tell the user to open {{SERVER}}/machines (我的电脑): this machine should show 在线
   (online). Clicking it shows the machine's details; the Agent 与供应商 tab lists the Agent CLIs `gg` found. The new
   bot, named after the user and the agent (for example 王磊的 CodeBuddy), is in the left 消息 (Messages) list as a
   direct chat; if the 绑定新机器 dialog was open during step 2, the web already opened it.

6. **Start the first conversation.** Tell the user to open that direct chat and send a first message, for example
   「你好，介绍一下你能帮我做什么」. A reply means everything works. If the reply is an error, look it up in
   [Troubleshooting](#troubleshooting) before touching anything: the common ones (`Incoming transport closed`,
   `Authentication required`) are almost never about the account. After that, they can add the bot to any group and @ it
   there to hand it work.

7. **Wrap up** in the user's language with a short checklist: machine connected (bound and running), which Agent CLI
   the bot uses and whether it is signed in, where to see it on the web, and how to start chatting. If
   `~/.local/bin` is not on their PATH, mention they can run `~/.local/bin/gg`. If the user had to run commands in
   their own Terminal, list them once more with what each one fixed.

## Running inside another agent or IDE

Worth knowing before you start when the user talks to you through WorkBuddy, Claude desktop, Cursor, Trae, Windsurf or
the like:

- Your shell is sandboxed. `launchctl bootstrap` / `launchctl load` fail with `Bootstrap failed: 5: Input/output error`
  even for a trivial plist; `sudo`, `ps`, `log show`, `screencapture` and `osascript` control of other apps are refused.
  Nothing you install changes that; the fix is always one line for the user's own Terminal.
- Your environment is hostile to Agent CLIs, and `gg` does not filter it: whatever `gg run` inherited, every
  `codebuddy --acp` / `claude` / `codex` process it starts inherits too. Seen in practice: `CODEBUDDY_FORCE_HEADLESS_BUNDLE`
  and `CODEBUDDY_FORCE_LITE_WB_BUNDLE` make CodeBuddy load its headless bundle, whose `--acp` mode never answers
  `initialize` (the web shows `Agent 异常 · Incoming transport closed … "method":"initialize"`); `CLIENT_INFO_*`,
  `CLAUDE_*` and proxy variables make the same CLI report `Authentication required` although the user is signed in
  (its credential file is in place: `~/Library/Application Support/CodeBuddyExtension/Data/Public/auth/` on macOS).
- So: run `gg` through `env -i` with only `HOME`, `USER`, `PATH` (and a proxy if the machine needs one); never keep a
  `gg run` of your own running; if you already started one, have the user stop it (the service refuses to start while
  another client runs: `这台电脑上已有共工客户端在运行`) and then run `gg service install` in their Terminal, which is
  also the way to make the service pick up a new login or a fixed environment.
- Diagnose with the daemon's own words, not guesses: `gg logs` (probe failures, `adapter ended mid-turn: …`),
  `gg agents` (the 可选模型 column), `gg service status`.

## Troubleshooting

| What you see | What it means | What to do |
| --- | --- | --- |
| `绑定成功 …` then `launchctl bootstrap 失败：Bootstrap failed: 5` | your shell cannot talk to launchd | `~/.local/bin/gg service install && ~/.local/bin/gg status` in the user's Terminal |
| `bound: yes` but `service: installed` | the launchd job / user unit is written, not started | same line (Linux: the `systemctl --user …` line from step 2) |
| machine 在线 on the web, yet `service: installed` | somebody runs `gg run` by hand (yours or the user's); the service cannot start next to it | stop that process, then start the service; from then on only the service runs `gg` |
| `这台电脑上已有共工客户端在运行（pid …）` | a second `gg` (the service, a hand-run `gg run`, or the desktop app) | keep exactly one: stop the hand-run one, keep the service's |
| web: `Agent 异常 · Incoming transport closed … "method":"initialize"` | `gg` started the Agent CLI from a polluted environment (a hand-run `gg`), or the CLI cannot start | `gg logs` → `probing <agent> failed: …`; `gg agents` → 可选模型 column; stop any hand-run `gg`, `gg service install` in the user's Terminal, re-check |
| web / CLI: `Authentication required` for the agent in use | not signed in, or checked from a sandboxed shell | sign in from the user's Terminal (step 4); confirm via `gg agents`, not from your shell |
| `probing Codex failed: Authentication required` | Codex (or another agent the user does not use) is not installed or signed in | nothing; ignore |
| CodeBuddy prints `fetch config failed TypeError: … setProxy` | proxy variables from the host environment | clean environment; nothing else |
| CodeBuddy: `Interactive mode is unavailable: … headless bundle` on `/login` | you ran `/login` from your own shell | the user runs it in their Terminal |
| `gg agents`: Node.js row missing or older than 22 | the Agent CLI needs a Node `gg` can find | `gg agents install node` |

## On Windows

The shell script does not run on Windows; the desktop app (共工空间 for Windows) does the same job. Do not run
installers yourself; hand the user two things in one message, in their language:

1. **The download link**, as a clickable Markdown link: [下载共工空间 Windows 客户端]({{SERVER}}/api/install/desktop/windows-x86_64).
   It always points at the latest installer. Tell the user to click it, run the downloaded `…_x64-setup.exe` and
   follow the installer (if Windows SmartScreen warns, click 更多信息 → 仍要运行).
2. **The 接入链接** with their code filled in, in a code block so it is easy to copy:

   ```text
   gonggong://bind?server={{SERVER_ENCODED}}&code=<接入码>
   ```

   Tell the user to copy it before opening the app: on first start the app reads it from the clipboard (or they
   paste it into 接入链接), checks the server, and they click 绑定. If the code has expired, they get a new link from
   the 绑定新机器 dialog on the web (点「在客户端中打开」 opens the app with it).

The desktop app runs `gg` itself and finds the Agent CLIs installed on the machine. Then continue with step 5
above: on {{SERVER}}/machines the machine shows 在线; if no bot was created for it yet, click 新建 Bot on that
machine, pick the Agent CLI from step 1, and open the new direct chat (step 6). Signing the CLI in (step 4) works from
the machine's Agent 与供应商 tab, which can open the login in a terminal on that machine. If the download link
answers 404, no Windows build is published on this server yet: tell the user to ask their admin.
