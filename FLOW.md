# How the board works

Seven charts show the whole system. Each chart ends with the places where you can check it: an audit event, a field of the ticket record, or a command. Nothing here needs the code.

Colour key: amber = a step that needs you. Violet = an agent works. Blue = the board runs it with no agent. Grey dashed = planned, not built yet.

## 1. The parts

```mermaid
flowchart LR
  subgraph EXT["Outside systems - the board only reads them"]
    JIRA["Jira, through acli"]
    GH["GitHub, through gh"]
    GIT["Your repository and its worktrees"]
  end

  subgraph CLIENTS["What you use"]
    VSC["VS Code extension"]
    PANE["Claude Code pane"]
    CLI["atb command line"]
  end

  CORE["Shared core library<br/>records, prompts, rules"]
  SVC["Board service<br/>localhost, one process<br/>queue, agent runs, checks"]
  STORE[("~/.agent-ticket-board<br/>agents/KEY.json = the ticket record<br/>tickets/KEY/events.jsonl = audit log<br/>tickets/KEY/runs/ = each agent run<br/>comments.json, config.json, cache/")]
  SDK["Claude Agent SDK sessions<br/>one agent per run"]
  APP["Test app and browser<br/>one per ticket, Testing only"]

  VSC --> CORE
  PANE --> CLI
  CLI --> CORE
  CORE --> JIRA
  CORE --> GH
  CORE --> GIT
  VSC -->|"start, stop, approve"| SVC
  CLI -->|"start, stop, approve"| SVC
  SVC --> SDK
  SVC --> APP
  SVC --> GIT
  SVC --> STORE
  CORE --> STORE
  STORE -.->|"file watch in VS Code,<br/>reload every 3 s in the pane"| CLIENTS
```

Check it: `atb service` prints the service pid and the tickets with an active run. `~/.agent-ticket-board/service.json` holds its port.

## 2. How tickets arrive

```mermaid
sequenceDiagram
  autonumber
  participant You
  participant Client as VS Code or pane
  participant Core as Core library
  participant Jira as Jira (acli)
  participant GH as GitHub (gh)
  participant Git as Local git
  participant Store as Cache and records

  You->>Client: Open the board
  Client->>Store: Read the cached sprint
  Client-->>You: Show the cached list at once
  Client->>Core: Refresh the sprint
  Core->>Jira: Run the configured JQL query
  Jira-->>Core: Ticket list: key, summary, status
  Core-->>Client: Show the list, details still loading
  loop Each ticket
    Core->>Jira: Read points, description, comments
    Core-->>Client: Fill in the row
  end
  Core->>Store: Save the sprint cache
  Core->>GH: Find the pull request of each ticket key
  Core->>Git: Find branches and worktrees that contain the key
  Client->>Core: Combine Jira status, pull request and agent record
  Note over Client,Core: Jira says Done, or the pull request merged:<br/>the ticket closes. A merged pull request with Jira<br/>not Done offers "Move to Done" for you to approve.
  Client-->>You: Rows grouped by status, each with its next step
```

Check it: `atb sprint --cached` prints the cache. A ticket with work in git but no record shows an "adopt" offer. The only Jira write is a status move that you approve (event `move` in `events.jsonl`).

## 3. The stages and who decides

```mermaid
flowchart TD
  START["Ticket in the sprint"] --> PLAN

  PLAN["PLANNING<br/>agent, read-only<br/>requirements with checks, steps,<br/>assumptions, backend writes,<br/>at most 3 blocking questions"]:::agent
  PLAN -->|"questions"| ANSWER["You answer, or re-plan"]:::human
  ANSWER --> PLAN
  PLAN --> G1{"You: Approve plan and start"}:::human

  G1 --> DEV["DEVELOPMENT<br/>agent builds step by step<br/>in a new worktree"]:::agent
  DEV --> DEVCHK["The board runs your repository checks"]:::board
  DEVCHK -->|"a check fails"| DEVFIX["Back to Development<br/>with the failing output"]:::agent
  DEVFIX --> DEV
  DEVCHK -->|"all pass"| TEST

  TEST["TESTING<br/>agent checks each requirement<br/>in the live app, with screenshots"]:::agent
  TEST -->|"a requirement fails"| FIXAGAIN["Fix and build again<br/>the build gets the failure"]:::human
  FIXAGAIN --> DEV
  TEST -->|"parts not checked"| CHECKREST["Check the parts that were not checked"]:::human
  CHECKREST --> TEST
  TEST --> G2{"You: Approve for code review"}:::human

  G2 --> REVIEW["CODE REVIEW<br/>reviewers, fixes,<br/>board checks"]:::agent
  REVIEW --> SHIP["SHIP<br/>commits, prepare the push,<br/>preview the push"]:::agent
  SHIP --> G3{"You: approve the push"}:::human
  G3 --> PR["Push, then the draft pull request,<br/>shown first, then opened as a draft<br/>screenshots attached"]:::board
  PR --> FOLLOW["Follow checks, reviews and comments<br/>until the merge"]:::planned
  FOLLOW --> JIRAMOVE{"You: approve the Jira move"}:::human
  JIRAMOVE --> DONE["Closed"]

  RESTART["Start over, any time:<br/>archive, remove worktree,<br/>back to Planning with lessons"]:::human -.-> PLAN

  classDef human fill:#3d2f06,stroke:#f5b82e,color:#fff
  classDef agent fill:#2a1f4d,stroke:#9b7bf0,color:#fff
  classDef board fill:#0f2f4a,stroke:#4aa3e8,color:#fff
  classDef planned fill:#222,stroke:#777,stroke-dasharray:5 4,color:#aaa
```

Check it: the field `stage` of `agents/KEY.json` is `planning`, `development`, `testing`, `code-review` or `ship`. The field `need` is the one line and the buttons you see. Moves and approvals are in the audit log: `testing.approved`, `start-over`.

## 4. The life of one agent run

```mermaid
sequenceDiagram
  autonumber
  participant You
  participant Svc as Board service
  participant Rec as Ticket record
  participant Ag as Agent session (SDK)
  participant Guard as Guard hook

  You->>Svc: Press a button (plan, develop, test, review)
  Svc->>Svc: Refuse if a rule fails, for example no plan or no worktree
  Svc->>Rec: Write run = queued
  Note over Svc: At most 3 agent runs at once.<br/>Testing runs one at a time: one app, one browser.
  Svc->>Ag: Start with the prompt, the ticket comments,<br/>the repository memory, a cost cap, a command allowlist
  Svc->>Rec: Write run = running
  loop Each tool call
    Ag->>Guard: Run this command
    Guard-->>Ag: Allow, or refuse
    Ag-->>Svc: Progress message
    Svc->>Rec: Update the activity line, report steps
  end
  Note over Guard: Refused: git push, GitHub writes, Jira writes,<br/>a dev server, a second heavy command at once
  Ag-->>Svc: Final answer in a fixed JSON shape
  alt The answer is valid
    Svc->>Rec: Apply it: plan, steps, evidence, findings, or commit plan
    Svc->>Rec: Write run = done, cost, and your next step
  else Wrong shape, cost cap hit, or error
    Svc->>Rec: Write run = failed, with the reason and a Try again button
  end
  Svc-->>You: The page updates from the record file
```

Check it: every run has a folder `tickets/KEY/runs/<time>-<stage>/` with `prompt.md`, `messages.jsonl` (everything the agent did), `output.json`, `summary.json` (cost, turns) and `options.json` (the allowlist). The audit log shows `run.queued`, `run.started`, `run.done` or `run.failed`, and `tools.refused` with each refused command.

## 5. Development and Testing

```mermaid
flowchart TD
  OK["Plan approved"] --> WT["Make the worktree<br/>from today's origin/main<br/>with your worktree script"]:::board
  WT --> STEPS["Agent does the plan steps in order<br/>reads CLAUDE.md and the repository skills first<br/>reports each step: current, done"]:::agent
  STEPS --> FINAL["Agent's own final gate<br/>type check, lint, tests"]:::agent
  FINAL --> BOARD["The board runs repo.checks<br/>and ignores the agent's claim"]:::board
  BOARD -->|"fail"| BACK["Stay in Development<br/>button: Fix and build again<br/>next build gets the output"]:::agent
  BACK --> STEPS
  BOARD -->|"pass"| READY["Ready to test"]

  READY --> APPUP["Board starts the app on a free build port<br/>and opens the ticket's browser"]:::board
  APPUP --> LOGIN{"Logged in?"}
  LOGIN -->|"no"| YOU["You log in once<br/>the run waits"]:::human
  YOU --> LOGIN
  LOGIN -->|"yes"| CHECK["Agent checks each requirement:<br/>its test, or the live app<br/>3 sizes, light and dark screenshots"]:::agent
  CHECK --> GUARD["Test browser guard<br/>reads and GraphQL queries pass<br/>a write passes only if you approved it"]:::board
  GUARD --> LOOK["Agent views every screenshot,<br/>fixes what looks wrong, shoots again"]:::agent
  LOOK --> EVID["Evidence for each requirement<br/>passes, or a note why not<br/>tagged: real data, fake data, test only<br/>each approved write: made, or not made"]
  EVID -->|"any fails"| RETRY["You: Fix and build again"]:::human
  EVID -->|"parts not checked"| REST["You: Check the parts that were not checked"]:::human
  EVID -->|"all pass"| APPROVE{"You: Approve for code review"}:::human
  APPROVE --> CLOSE["Browser and app close"]:::board

  classDef human fill:#3d2f06,stroke:#f5b82e,color:#fff
  classDef agent fill:#2a1f4d,stroke:#9b7bf0,color:#fff
  classDef board fill:#0f2f4a,stroke:#4aa3e8,color:#fff
```

Check it: `steps` in the record show each step as todo, current or done. `gate` shows the board's own check result, step by step. `evidence` has one entry for each requirement, with its screenshot paths. Screenshots are in `tickets/KEY/shots/`. Each entry also has `data`: `real`, `fake` or `none`. `writeRuns` lists each approved write with `made` and its result. A pass on fake data still lets you approve. The decision text names the fake data and the writes that were not made.

Results: a requirement passes only when the agent checked every part of its check. A part that a passing test covers counts as checked. A part that the agent did not do makes the requirement fail, and "No requirement failed" never shows. The next test run gets the list of these parts and must do them. Keys, sizes, clicks and hovers are always possible, so they are never "not done". When the app does something that is different from the requirement or the plan, the requirement fails, also when the difference looks harmless. The agent must not write a difference only in a note.

Buttons after a test run: a failure gives "Fix and build again". Only parts that were not checked give "Check the parts that were not checked". "Test again" shows only for requirements with no evidence. A test run that changes nothing in the code or in the prompt cannot change a result, so the board does not offer one.

Old results: the Testing tab shows a result only after a test run ends. After a build, each requirement shows "Not tested since the last build". While a test run runs, it shows "Testing now". When a test run stops before its end, it shows "The last test run did not finish".

Decisions of the plan: the plan writes its decisions as assumptions. The build prompt gives each one under "Decisions of the plan", and the build must agree with them. Testing checks them. Before its final gate, the build compares the change with each requirement and each decision. A question that the plan decided is not a followup.

Env profiles: when Settings has an env profile file and key, each block of that file that sets the key is a profile. The agent can start the app again with a profile: `atb app-profile KEY "<label>"`. The variables of the profile go to the dev command as environment, so they win over the env file. The app keeps its port, and the browser keeps its login. Use this when each organization needs its own credentials. The prompt gives the labels and never the values. It tells the agent that data from another organization is a setup problem, not a defect. Audit event: `app.profile`, with the label only.

Fake answers: a fake answer stands in only for data that the account does not have. When a test run ends, the board reads `.playwright-cli/mock.js` and the route code that the agent ran or wrote in the run. It finds the text that the routes match on (route paths, and the strings that a route compares). If the lines that the branch adds to source files contain one of them, the fake answers the code under test. Then each requirement that was checked in the browser fails, with data fake, whatever the agent reported. The decision names the faked requests. Tests, stories and mocks of the branch do not count. When the board uses the browser of an earlier run again, it first deletes the routes of every page. Thus a fake of an earlier run cannot answer.

## 6. Code review

```mermaid
flowchart TD
  A["You approve the tested change"]:::human --> R

  R["REVIEW RUN<br/>reviewers read the diff:<br/>correctness, code style, history,<br/>comments against code,<br/>and the agents of your repository<br/>such as a11y and reuse"]:::agent
  R --> V["A fresh checker gets the claims, not the reasons,<br/>tries to refute each one, and says what the list missed<br/>what the code does not show is dropped"]:::agent
  V --> F["Agent fixes each confirmed blocking finding<br/>style notes stay as they are"]:::agent
  F --> OPEN{"Blocking finding<br/>left open?"}
  OPEN -->|"yes"| RA["Review again"]:::human
  RA --> R
  OPEN -->|"no"| CHK
  V -.-> CHOOSE["You choose on any finding:<br/>Fix, Dismiss, or Fix anyway for a dropped one"]:::human
  CHOOSE --> FIXCH["FIX RUN: agent fixes only the chosen findings<br/>no new review, no commit"]:::agent
  FIXCH --> CHK

  CHK["BOARD CHECKS on the uncommitted change<br/>contracts, type checks, eslint,<br/>changed tests, comment and import checks<br/>only on lines the ticket changed"]:::board
  CHK -->|"fail"| FIXRV["Fix and review again<br/>the failing output goes to the agent"]:::agent
  FIXRV --> R
  CHK -->|"pass"| DONE["Review done<br/>button: Plan the commits<br/>the ticket moves to Ship"]:::human

  classDef human fill:#3d2f06,stroke:#f5b82e,color:#fff
  classDef agent fill:#2a1f4d,stroke:#9b7bf0,color:#fff
  classDef board fill:#0f2f4a,stroke:#4aa3e8,color:#fff
```

Check it: `codeReview.findings` lists each finding as `fixed`, `open` or `dropped`, with the reviewer, file and line. A finding that you chose has `decision`: `fix` or `dismiss`. A dismissed finding never blocks. Audit event: `finding`. `gate` with `verify` set is the last run of the board checks. Audit events: `verify.started`, `gate.done`.

## 7. Ship

```mermaid
flowchart TD
  START["You press Plan the commits<br/>the ticket moves to Ship"]:::human --> PREP

  PREP["Before-commit commands<br/>generators, new-component test rule"]:::board
  PREP -->|"fail"| PREPFIX["Fix it, plan again"]:::human
  PREPFIX --> PREP
  PREP -->|"pass"| CP

  CP["COMMIT PLAN<br/>agent groups the files into atomic commits<br/>type(scope): description (KEY)"]:::agent
  CP --> READ{"You read the plan"}:::human
  READ -->|"plan again"| CP
  READ -->|"make these commits"| COMMIT

  COMMIT["Board makes each commit in order<br/>your git hooks run, never --no-verify"]:::board
  COMMIT -->|"a hook refuses"| HOOKFAIL["Stops there, keeps earlier commits,<br/>shows the hook output"]:::human
  COMMIT --> GATE

  GATE["PREPARE THE PUSH, the pre-push gate<br/>1 worktree is clean<br/>2 fetch origin/main<br/>3 run the checks, unless they passed on this exact content before the commits<br/>4 merge origin/main, never rebase<br/>5 run the checks again if the merge changed anything"]:::board
  GATE -->|"merge conflict"| UNDO["Merge is undone, tree stays clean"]:::human
  GATE -->|"pass"| SHOW

  SHOW["PREVIEW THE PUSH, a dry run<br/>branch, commits, the command,<br/>git push --dry-run, changes nothing"]:::board
  SHOW --> PUSH

  PUSH{"You: approve the push"}:::human
  PUSH --> DOPUSH["git push origin HEAD:branch<br/>only if the branch is still the one you saw<br/>never a bare push, never a force"]:::board
  DOPUSH --> SHOWPR["PREVIEW THE PULL REQUEST<br/>title from the commits, body from the template,<br/>the screenshots. Changes nothing."]:::board
  SHOWPR --> PRAPPROVE{"You: open the draft"}:::human
  PRAPPROVE --> MAKEPR["gh pr create --draft<br/>only if the branch is still the one you saw<br/>never ready for review, never Jira"]:::board
  MAKEPR --> TRACK["Follow checks, reviews, comments to the merge<br/>fixes go through comment and re-plan"]:::planned

  classDef human fill:#3d2f06,stroke:#f5b82e,color:#fff
  classDef agent fill:#2a1f4d,stroke:#9b7bf0,color:#fff
  classDef board fill:#0f2f4a,stroke:#4aa3e8,color:#fff
  classDef planned fill:#222,stroke:#777,stroke-dasharray:5 4,color:#aaa
```

Not built yet (grey): the follow-up of the pull request until the merge, and the fixes that come from review comments.

**Nothing is silent, and the previews come by themselves.** The checks, the push preview, the push, the pull request preview and the draft are board jobs. Each shows as a running job on the ticket, with what it does, and stops at a problem with a button to try again. When the checks pass, the board shows the push by itself. When the push is made, the board builds the pull request by itself. Both are previews and change nothing. The Ship page lists the newest step first, so the step that you approve is on top. You press only for the writes: prepare the push, approve the push, open the draft.

**The draft pull request** has two steps, like the push. The board builds the preview after the push, and "Show the pull request" builds it again. Building changes nothing. "Create the draft pull request" makes exactly what you saw.

- **The title** comes from the commits, never from the Jira summary. It is the first commit of the area with the most commits. When areas tie, the last area wins. It follows the commit rule: the description has 72 characters at most.
- **The body** is the template of the repository, `.github/pull_request_template.md`. The board fills four parts. The description has the commit summary and the commit titles. The type of change ticks the boxes that the commit types name. The Jira part links the ticket. The validation part lists each requirement with its result and its screenshots. A requirement that was tested with mocked data says so. Any other heading stays as it is.
- **The screenshots** are few: each view at three sizes (laptop, ultrawide and mobile), each in the light and the dark theme, and six views at most. A view that many requirements show counts once. They sit under the checklist. A requirement has no image of its own. The body names each file by a short name, never by a path on your machine.
- **Only current screenshots.** A screenshot that is older than the newest change of the code is left out. A change counts when it is committed, not only when it waits in the worktree. The preview says what was left out. When any screenshot is old, the banner has "Test again for new screenshots" as its first button. That starts a Testing run, which is an agent run with a browser. This run is a retake, and it changes no code. It has no Edit tool, and it writes only the fake API file of the test browser. Its prompt says that the code is final and that the plan can differ from it on purpose. It leaves out the plan's assumptions, the comments of the first build and the order to fix. It takes only the screenshots that the first test took, with the same names. The ticket stays in Ship: the review and the checks stand, the tested change stays approved, and only the screenshots are new. The earlier results and the review summary stand. The run shows in Ship while it runs. When it ends, the board builds the update again with the new screenshots. If every screenshot is old, the approval button says "Update without screenshots" or "Create without screenshots".
- **The command** is `gh pr create --draft`, with `--attach` for each screenshot. It runs on copies of the screenshots in a temporary folder. The folder is deleted afterwards.
- **What it refuses:** a branch that is not pushed, a branch that changed after the push, a branch that has a pull request already, and a remote that is not on GitHub. If GitHub cannot say whether a pull request exists, nothing is made.
- **If a screenshot fails to upload,** GitHub still makes the pull request and gh exits with an error. The board reads the address from the output, keeps it, and shows a warning.
- **One card.** Once GitHub has the pull request, the card is "Pull request #N". It shows the state, the checks, the reviews and the comments from GitHub. The title and the body fold below, and open while an update waits for approval. Before that, the card is "Draft pull request". A pull request that the board did not make shows the state only.
- **Update, by itself.** The board remembers what GitHub got last: the title, the body and each screenshot file. When you open the ticket, after a push, and after a job that could change them, it builds the title and the body again and compares. If they differ, the banner offers "Update the pull request", with the new title and body below. If they match, nothing shows. The building reads GitHub and changes nothing there. "Update the pull request" in the banner runs `gh pr edit` on that pull request. It changes the title and the body only. The board updates only a pull request that it opened. Any other is left alone. A problem or a question on the ticket stays on top, and the update waits in the card.
- **The board never marks the pull request ready,** never writes to Jira, and never makes a second one.

Check it: `stage` is `ship` from the commit plan on. A record from before this stage moves to Ship by itself once it has commits, a gate, a push or a pull request. `gate.steps` lists each check: `name` is its description in plain words, `command` is what ran, and `note` is its output. An older result, with only the command as its name, gets a description when it is shown. `push` holds the branch, the commits, the command and the dry run that you saw, and `pushedAt` after the push. Audit events: `push.planned`, `push.done`, `push.failed`. The push refuses the base branch, a dirty tree, and a commit that the checks did not pass. `gate.head` is that commit. `prPlan` holds the title, the body, the branches and the screenshots that you saw, and `createdAt` and `url` once GitHub made the draft. Audit events: `pr.planned`, `pr.created`, `pr.updated`, `pr.failed`. `gate.tree` is the fingerprint of the content that the checks passed on. The step "Checks before the merge" says when the gate skipped the repeat pass. `commits.done` lists each commit and its short hash. Audit events: `before-commit`, `commit.made`, `commit.failed`, `gate.done`.

### Work done outside the board

You can change the worktree yourself, with a terminal or a chat. The board does not hide this. Each time a ticket opens, the board reads git and shows what it did not do.

- **What counts.** A file is outside work when it differs from the worktree as the last board run left it. A commit is outside work when the board did not make it and it came after that run.
- **The baseline.** `seen` holds the commit and a hash for each changed file. A run that writes code takes it when the run ends: Development and "Fix the chosen findings". The board's own jobs take it too. A run that only reads takes it when the run starts, so an edit made during that run still shows.
- **The section.** "Changes outside the board" lists one line for each commit and file. It is on every stage from Development on, and it is empty when there is nothing to show.
- **Results that came before.** In Testing and Code review, the banner says that the result does not include the changes. It offers "Test again" or "Review again". The ticket does not move back to an earlier stage.
- **The push.** A push preview is saved with its commit count. The banner is built from the branch as it is now, so it shows the real count. "Approve the push" is hidden while the preview is out of date. "Prepare the push again" runs the checks on the branch as it is now.
- **Uncommitted files.** The push sends commits only. The banner says to commit or discard the files first.

Check it: `outside` is in the ticket detail from `atb ticket <KEY>`. It has `files`, `commits`, `head` and `ahead`. The record is not changed: `withOutside` edits only the copy that is shown.

### Design in Claude

The board runs no design agent. **Design** on the ticket (in the pane: "Design in Claude") writes a design brief and opens a Claude Code chat with `/design` and a pointer to it. Claude Design makes the design there, with your team's design system. You iterate on its canvas, then build from it in the same chat. The code that the chat changes shows as work done outside the board.

- **The brief** is `tickets/<KEY>/design-brief.md`: the ticket, the plan's requirements, the files that the branch changed so far, and your comments. With `repo.designSystem` set (Settings, Repository: "Design system"), it tells `/design` to use that design system by name. It is written again each time you press Design.
- **References.** Put a mockup (an HTML export, screenshots) in `tickets/<KEY>/design/reference/`. The brief lists its files and says that a reference wins over the ticket text. A mockup's runtime scripts are left out.
- **Where it opens.** In the ticket's worktree, or in the repository when the ticket has none. Any stage, and before the board has a record.
- **Claude Design's login.** `/design` needs a Claude Code session on your machine, signed in with claude.ai. If it asks, run `/design-login` once.

Check it: `atb design <KEY>` prints `file`, `prompt`, `folder` and `reference`. Audit event: `design.brief`.

## 8. What the board may write

```mermaid
flowchart LR
  subgraph AGENT["Agents"]
    AG1["Planning: reads only"]
    AG2["Development, Testing, Review:<br/>edit files in the ticket worktree"]
    AG3["Commit plan: reads only"]
  end

  subgraph BOARD["The board itself"]
    B1["Runs your checks"]
    B2["Makes commits<br/>after you read the plan"]
    B3["Merges origin/main<br/>in the worktree"]
  end

  subgraph YOU["Only you"]
    Y1["Approve the plan"]
    Y2["Approve for code review"]
    Y3["Approve a Jira status move"]
    Y4["Start over: removes the worktree"]
  end

  subgraph NEVER["Refused for every agent"]
    N1["git push"]
    N2["GitHub writes"]
    N3["Jira writes"]
    N4["Starting a dev server<br/>or a second heavy command"]
  end

  AGENT -.- NEVER
```

Check it: a refused command is in the audit log as `tools.refused`. The guard rules are in `apps/claude-plugin/hooks/guards.ts`.

## Where to look when something seems wrong

| You see | Look at |
|---|---|
| A button does nothing | `atb service` for an active run. Then the last lines of `tickets/KEY/events.jsonl`. |
| A run failed | `tickets/KEY/runs/<latest>/summary.json`, then `messages.jsonl` for the last tool results. |
| The wrong next step | `need` in `agents/KEY.json`. |
| A check failed | `gate.steps` in the record. The note holds the last lines of the output. |
| An agent was blocked | `tools.refused` in the audit log. |
| Cost | `spent` in the record. Each run's `summary.json` has its own cost. |
