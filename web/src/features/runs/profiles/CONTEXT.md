# Run profiles
`RunProfiles({run})` renders nothing unless the run chose recordings. It reads getRunProfiles
for the active attempt and polls only while a summary is `pending`. Function names and URLs
come from the tested service and are rendered as text. Downloads are native artifact links.
The summary is built by the chart worker; see app/src/domain/profiles/CONTEXT.md.
