# Endpoint chart of a finished run

Public entrypoint: runEndpointChart in index.ts.
Input: the exact scoped run and attempt.
Output: schema-validated RunEndpointChart; every way it can be missing is its own `state`.
It reads the published metric-windows artifact and hands it to the chart worker; nothing is stored.
