---
title: Combine copied suites
description: Turn a suite copied once per environment into one suite with environments.
sidebar:
  order: 7.7
---

If you keep one copy of a suite per environment, turn them into one. In the suite list, tick the copies, choose
**Combine** and give each one its environment. The first one is the base: its names and identifiers are kept.

Lab shows what differs before anything is saved:

- A value such as the address or the rate becomes a variable, with each copy's value under its environment.
- A request or scenario that is only in some copies, or differs in a way a variable cannot express, is limited to its
  environments with `only`.
- What neither can express, such as different pass rules, is listed as a problem. Make the copies agree and combine
  again.

A result is offered only when it resolves, in every environment, to what that copy ran. Save it as a new revision of the
first suite or as a new suite. If the first suite was edited meanwhile, the save is refused: combine again.

The other suites and their run history stay as they are; a copy that has no runs and no script exports
left can be deleted on its own page. Before you combine:

- Each environment needs the secrets its copy uses, under the same names and pointing where the copy's did.
- Input files that differ between copies need to be uploaded under different names.
- A suite that already lists environments cannot be combined yet.
- A required agent label stays with its suite; set it on the saved one.

Access tokens and MCP can ask for the same proposal (`combine_suites`).

See [Run one suite in several environments](/guides/environments/) for what the combined suite can do.
