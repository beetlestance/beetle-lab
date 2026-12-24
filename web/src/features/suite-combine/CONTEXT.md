# Combining copied suites

Ticking two or more suites in a list (`useSuiteSelection`, `SelectSuite`, `CombineBar`) opens `CombineDialog`: one
environment for each copy, then the differences and problems from `combineSuites`, which stores nothing. Saving uses
`createSuiteRevision` on the first suite at the version the differences were read at, or `createSuite` then
`createSuiteRevision`, and opens the suite. The copies are never changed.
