# Suite YAML

The whole suite as one YAML 1.2 document: the revision's `config`, its `environments` part by environment name, and
`only` beside what it limits ([decision 089](../../../../docs/decisions.md#089-a-suite-as-yaml)). The only place YAML
and the API's JSON are converted; the API never sees YAML. `YamlView` is lazy, so the parser loads with the view.

`write` makes the document and `read` takes it back: `source` reads YAML and names lines, `fields` finds unknown field
names and non-text where text belongs from the engine schemas, without compiling them (the CSP forbids it).
The typed text lives in `useYamlBuffer`, owned by the editor. Valid text updates the draft as it is typed; text with
errors stays out of it, keeps the YAML view open and blocks saving. The text is shown again only while the draft still
reads as it did when the text was taken in; otherwise it is written afresh, without comments.
`server-paths` turns a refused save's fields and problems into pointers into the suite, for the form and the lines.
