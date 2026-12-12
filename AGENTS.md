<!-- eidos:instructions:start -->

## Eidos

This repository keeps its blueprints in an Eidos project. Before creating, editing, reviewing, or discussing a blueprint or the framework, run `eidos instructions overview` and follow it; it names the guide to read for each kind of work. Use the `eidos` CLI for structure (`eidos new`, `eidos check`, `eidos index`); never hand-assemble frontmatter or edit the generated index in the framework document. A blueprint's prose is edited in its file, then settled with `eidos save`; no command writes it. A date whose property carries `stamp` in the framework is written by the save (`created` once, as the blueprint is made; `modified` on every save that changes it), so never set one by hand.

When you name a blueprint, a task, a record, an asset, or anything else of the project that has an id, link it to its file, so a click opens it where the person is reading you instead of sending them off to find it: `[T-A56](<path to its file>)`, the path from the folder this file is in. The CLI prints each item's file from the project's folder (the one that holds `.eidos/`), so put that folder in front when it is not this one. A bare id makes the person go looking.

### Online project

The project in `Blueprints` is online: Eidos MD syncs it, and its history and versions are kept by the service (each file's History in the app, `eidos sync version list`). Its folder is left out of git on purpose and `.eidosmodules` points at it, so `git status` showing none of your edits there is expected. Never commit the folder, copy it somewhere as a backup, or tell the person their work is unsaved or has no history.

### Assets

The files that are not markdown (a PDF, a diagram, a screenshot) live in the `assets/` folder and are listed by `eidos assets`, each with the blueprints and tasks it is linked to; `eidos assets show <path>` prints one with the places that reference it. Add a file with `eidos assets add <file>`, link it to a blueprint with `eidos assets link <path> --to @<id>`, and link a blueprint's own diagram or document to it rather than describing the file in prose. Never rename or delete a file in `assets/` by hand: `eidos assets set <path> --name` and `eidos assets remove <path>` carry the links and the references with it. Files that ship together (a prototype with its scripts and styles, a design delivery) go in a bundle, a folder inside an asset folder handled as one asset: `eidos assets bundle <name>`, then `eidos assets add <file> --bundle <name>`, and link the bundle rather than each file.

### Linter

The project lints its markdown on save: every blueprint the CLI or the app saves lands with the rules in `.eidos/plugins/linter/settings.yaml` applied (whitespace, blank lines, headings, list markers, emphasis style, bare URLs, tables), so write plainly and let the save settle the form; after editing a body in the file, run `eidos save <blueprint...>`. `eidos linter` lists the files that drifted and `eidos linter --fix` settles them; `eidos check` reports them as `linter/<rule>`.

### Backlog

The work on the blueprints is tracked as tasks, one markdown file each in the `backlog/` folder. Run `eidos instructions backlog` before touching one. `eidos backlog` lists them by column, `eidos backlog show <task>` prints one, and a task's `blueprints` are the files to read first. Take a task with `eidos backlog set <task> --status "In Progress"`, tick a checklist line as it is met with `eidos backlog check <task> <n>`, write what you learned with `eidos backlog set <task> --append implementation-notes=<text>` (never by editing the file), and set the status to `Done` when it is done. A task's sections are its type's, and differ by type: `eidos backlog sections --type <type>` says what each is for and the option that writes it, so fill them from there rather than assume a name. The tasks that serve a blueprint are listed in its `<!-- backlog:tasks -->` region, which the plugin writes from the tasks; never type into it, the link lives on the task.

### Canvas

The canvases under `.eidos/plugins/canvas/` are the product drawn as pages of nodes (a blueprint by its id, or a sketch) and the flows between them. Run `eidos instructions canvas` before editing one; `eidos canvas list` and `eidos canvas show <canvas>` read them, `eidos canvas schema` prints the schema a canvas must satisfy, and a canvas is edited as YAML against it. A sketch is promoted into a blueprint from the Eidos MD app, never by hand.

### Records

Records are the typed items this project declares: Decisions (`decision`, one file each in `decisions/`) and Tool Failures (`tool-failure`, one file each in `tool-failures/`). Run `eidos instructions records` before writing one. Add one with `eidos records add <blueprint> <type> "<text>"`, which takes the next id (a decision takes `--field type=<development|scope>` and a tool-failure takes `--field command=<value>` and `--field cause=<unknown-option|missing-command|wrong-args|wrong-path|blocked-by-safety|wrote-around-cli|unclear-output|other>`: an add without it is refused and a record missing it fails the check); give `--task <id>` for each task that carries a decision or a tool-failure out. Take one out with `eidos records remove <id>`; the CLI draws every id, so never write one by hand. `eidos records --type <type> --json` lists them across the project, and `eidos check` reports one that breaks its type. A decision record waits on a person's sign-off, so it is the owner's review queue: log one only for a call that carries weight, a trade-off they would want to weigh in on, never a restatement of the task or a step of the work (`eidos instructions records` says where the line is). One you add waits for the person who decides; confirm one (`eidos records confirm <id> --as <their alias>`) only when they settled it in the conversation, never as yourself.

### Metrics

The Metrics plugin measures each blueprint: its reading time and the slop signals (filler phrases, repeated sentences, near-duplicate passages). `eidos metrics <blueprint> --json` prints the figures and findings, `eidos check` reports them as `metrics/<code>` warnings, and `eidos instructions simplify` is the guide for proposing cuts, each one the owner accepts or rejects. Change budgets and declared measures with `eidos metrics configure:budget` and `configure:metric`, never by editing the file.
<!-- eidos:instructions:end -->
