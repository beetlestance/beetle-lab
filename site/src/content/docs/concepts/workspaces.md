---
title: Organisations and workspaces
description: How organisations, workspaces and folders hold your suites, inputs and runs, and how settings are inherited between them.
sidebar:
  order: 5
---

Everything you create in Beetle Lab sits in a fixed hierarchy:

```text
Installation
└── Organisation
    └── Workspace
        └── Folders (optional, nested)
            └── Suites and inputs
```

These levels organise work. With sign-in they also carry roles: a person has a role on a whole organisation or on
single workspaces, see [People and roles](/guides/sign-in-oidc/#people-and-roles).

## Finding your way in the app

The app follows the same hierarchy. The organization switcher next to the logo
lists your organisations; **Create organization** adds one. **Workspaces** in the
header opens the organisation's page, which lists its workspaces with their suites, runs in the last 24 hours, what is running
right now and the last run, and **Create workspace** adds one.

A workspace has six tabs: **Overview**, **Suites** (with its folders), **Runs**,
**Inputs**, **Exports** and **Settings**. Opening a workspace lands on **Suites**;
**Overview** shows the workspace at a glance: runs in progress, the last 24 hours, recent runs and the
agent's status. **Settings** in the header holds the installation and organisation
levels as tabs; a workspace's own values are in its **Settings** tab.

## Organisations

An **organisation** is the top level you create. It has a name and an **Address** (its slug):
lowercase letters and digits in groups joined by single hyphens, up to 128
characters. An organisation holds workspaces and can override some settings for
all of them.

## Workspaces

A **workspace** is where the work happens. Everything below belongs to exactly
one workspace:

| What               | Notes                                                                            |
| ------------------ | -------------------------------------------------------------------------------- |
| Suites             | With all their revisions                                                         |
| Inputs             | Datasets and request bodies; see [Suites and inputs](/guides/suites-and-inputs/) |
| Runs               | With their results and files                                                     |
| Settings overrides | Run defaults and retention for this workspace                                    |

A run keeps the workspace of the suite it ran. Moving a suite to another folder
never changes its existing runs. Runs can only be compared with other runs in the
same workspace.

An Admin of the organisation also sets, for one workspace, a required agent label that every run on a shared agent must follow, and
whether its runs may go to [personal agents](/guides/run-on/#personal-agents) (off in a new workspace).

## Folders

Each workspace has a **root folder**, created with it. Below it you can nest
folders to group suites and inputs, up to 8 levels deep.

- Folder names are 1 to 128 characters and unique among their siblings,
  ignoring case.
- Suite names are unique within their folder, ignoring case.
- Suites and folders can move between folders, but only within the same
  workspace.

A common layout is one folder per service, with a subfolder per kind of test:

```text
checkout-team            (workspace)
├── checkout-api
│   ├── smoke
│   └── capacity
└── catalog-api
    └── endurance
```

Folders only group. They never grant access or change how runs execute. Inputs
are shared across the whole workspace, so a suite in `checkout-api` can use a
dataset stored under `catalog-api`.

## Settings and inheritance

The installation holds a complete set of settings. The organisation and the
workspace store only the values you override; anything you leave unset is
inherited from the level above.

| Setting                                           | Installation | Organisation          | Workspace |
| ------------------------------------------------- | ------------ | --------------------- | --------- |
| Execution pool and output space                   | Set          | No                    | No        |
| CPU and memory capacity                           | The pool     | Override (lower only) | No        |
| Per-run ceilings: processes, time limit, output   | Set          | No                    | No        |
| Supported engine profiles                         | Set          | No                    | No        |
| Default engine profile                            | Set          | Override              | Override  |
| Default run limits: processes, time limit, output | Set          | Override              | Override  |
| Retention policy                                  | Set          | Override              | Override  |

Nobody sets CPU or memory for a workspace, suite or run. An organisation's runs
share its capacity, which starts equal to the installation's pool. Beetle sizes
each run when it accepts it: an isolated run gets the whole organisation
capacity; a parallel run gets 1.5 times the highest memory and 1.25 times the
highest CPU its suite used in its last three runs, or the whole capacity when
there is no usable history. A size Beetle picks is never more than the largest
agent that may take the run can hold. Two runs against the same target never run at once, except that a target on the
agent's own machine is [counted per agent](/guides/run-on/).

The most specific value wins: a workspace override beats the organisation's,
which beats the installation's. Each limit is overridden on its own, so a
workspace can change the output limit and still inherit the time limit.
Retention is one policy and is replaced as a whole.

Overrides cannot escape the installation's limits:

- Organisation capacity must lie between 1 and the installation's pool. If the pool is later
  lowered below a saved cap, the cap counts as the pool until it is raised again.
- Every run limit must lie between 1 and the installation's per-run ceiling.
- The engine profile must be one the installation supports.
- A value out of range is refused when you set it, and so is a new value above the pool. A capacity
  below the smallest run an engine accepts is refused too.
- Lowering an organisation's capacity or an installation per-run ceiling cancels the queued runs that
  fitted before and no longer fit; running runs finish.
- CPU and memory per run never exceed the installation's pool, even where a ceiling or default
  saved earlier is higher; the settings page shows the value that applies.

The settings page shows each effective value together with the level it comes
from, for example **Inherited from organization** or **Set here**. Choose
**Inherit instead** to remove an override. Each level saves on its own, and a run
keeps the values it started with.

### When settings apply

A suite revision and a single run can also set their own processes, time limit
and output, within the same ceilings. A limit you name is used as asked; CPU and memory stay
within the organisation's cap.

Otherwise Beetle sizes CPU, memory, time and output from the suite's recent runs and the load
plan. The default run time in Settings is not the longest run: a longer plan gets the time it needs,
up to the installation's per-run ceiling. A plan that cannot finish in the allowed time, or keep its chart history within the output
ceiling, is refused before it starts, with what it needs. The run shows where each limit came
from. The final values are fixed when the run is accepted, and changing settings later never
alters a run that is already queued or finished. **Run again** copies them, raising time and
output if the plan now needs more.

## Deleting

| What         | Rule                                                                                                      |
| ------------ | --------------------------------------------------------------------------------------------------------- |
| Organisation | Refused while any workspace is active; retired if all its workspaces are retired                          |
| Folder       | Only when it is empty; the root folder cannot be deleted. Deleting never removes suites or inputs for you |
| Workspace    | Retired: hidden, and everything in it removed                                                             |

Deleting a workspace **retires** it: choose **Retire workspace…** at the bottom of
the workspace's settings and type its name to confirm. Before you confirm, the dialog
shows what will be removed: its runs (with how many are pinned and how many have
notes), suites and saved revisions, inputs, and the storage that will be freed.
Everything goes, pinned runs and runs with notes included. A retired workspace
disappears from lists and can no longer be opened at once; its runs and inputs are
then removed in the background over the next minutes, and their space is freed as
each removal is confirmed. You can create a new workspace with the same name; the
retired one never comes back. A workspace with an active run, export or unfinished upload
cannot be deleted until that work ends.

To retire an organisation, choose **Retire organization…** at the bottom of its
settings and type its name; **Rename…** in the same place changes its name and Address.
An organisation with no workspaces at all is removed. One whose workspaces are all
retired is **retired** the same way: it disappears from lists, its settings and
retired workspaces are kept, and its slug becomes free for a new organisation.

See [Retention and deleting](/concepts/retention/) for deleting single runs.

## One administrator

An installation has one administrator. There are no user accounts, roles,
invitations or single sign-on, and organisations and workspaces do not restrict
who can see what. Anyone who can use the UI can use every organisation. See
[Trust and security](/concepts/security/).
